import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { AppLogger } from '../../../common/mask-pii.js';
import { EmailIngestService } from './email-ingest.service.js';
import { postgresSqlState } from './email-template.service.js';
import { MailSourceStateService } from './mail-source-state.service.js';
import {
  MAIL_SOURCE,
  MailSourceError,
  type MailOutcome,
  type MailSourceErrorCode,
  type NamedMailSource,
  type SourceMail,
} from './mail-source.js';

const HEARTBEAT_MS = 60_000;
/**
 * Without these three limits, a connection that hangs would stop the scan for good while the
 * heartbeat still reports that all is well.
 */
const NEXT_TIMEOUT_MS = 120_000;
const INGEST_TIMEOUT_MS = 600_000;
const SETTLE_TIMEOUT_MS = 120_000;
/** The worker is killed 40 seconds after pg-boss starts to stop, which needs up to 30 of them. */
const SWEEP_STOP_TIMEOUT_MS = 8_000;
/** The database is down then, and the other mails would fail as well. */
const MAX_FAILURES_IN_A_ROW = 3;

export interface SweepResult {
  seen: number;
  saved: number;
  failed: number;
  error: MailSourceErrorCode | null;
}

type NextStep =
  | { kind: 'mail'; mail: SourceMail }
  | { kind: 'done' }
  | { kind: 'stop' }
  | { kind: 'error'; code: MailSourceErrorCode };

/** The pause after a scan. `failureCount` is the number of scans that failed in a row. */
export function nextDelayMs(failureCount: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, failureCount - 1), 300_000);
}

function listErrorCode(err: unknown): MailSourceErrorCode {
  return err instanceof MailSourceError ? err.code : 'MAILBOX_LIST_FAILED';
}

/** Rejects when `work` takes too long. `work` goes on, and its late result or error is ignored. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT')), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Scans the mailbox again and again, in the worker only. A mail that was cut off, or that two workers
 * scan at once, is not a problem: `ingest` can be repeated.
 */
@Injectable()
export class MailSweepService implements OnModuleDestroy {
  private readonly logger = new AppLogger('MailSweepService');
  private readonly stopController = new AbortController();
  private loop: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;

  constructor(
    @Inject(MAIL_SOURCE) private readonly mailbox: NamedMailSource | null,
    private readonly emails: EmailIngestService,
    private readonly state: MailSourceStateService,
  ) {}

  /** Does nothing without a mailbox, when the loop is already running, or after `stop`. */
  start(): void {
    if (this.mailbox === null || this.loop !== null || this.stopSignal.aborted) {
      return;
    }
    this.loop = this.run(this.mailbox.name);
  }

  /** Lets the current mail finish, for at most `SWEEP_STOP_TIMEOUT_MS`, and takes no other one. */
  stop(): Promise<void> {
    this.stopController.abort();
    this.stopPromise ??= this.waitForLoop();
    return this.stopPromise;
  }

  /**
   * This hook and no later one: `ingest` still sends jobs, and Nest calls it for every module before
   * `beforeApplicationShutdown` stops pg-boss and `onApplicationShutdown` closes the database.
   */
  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  async sweepOnce(): Promise<SweepResult> {
    const result: SweepResult = { seen: 0, saved: 0, failed: 0, error: null };
    if (this.mailbox === null) {
      return result;
    }
    const { name } = this.mailbox;
    await this.state.markStarted(name, new Date());
    const stopHeartbeat = this.startHeartbeat(name);
    let isComplete: boolean;
    try {
      isComplete = await this.scan(this.mailbox, result);
    } finally {
      stopHeartbeat();
    }
    if (result.seen > 0 || result.error !== null) {
      const { seen, saved, failed, error } = result;
      this.logger.log(
        `Mail sweep done (source=${name}, seen=${seen}, saved=${saved}, failed=${failed}, error=${error ?? 'NONE'})`,
      );
    }
    if (result.error !== null) {
      await this.state.markFailure(name, result.error, new Date());
    } else if (isComplete) {
      await this.state.markSuccess(name, new Date());
    }
    return result;
  }

  private get stopSignal(): AbortSignal {
    return this.stopController.signal;
  }

  /** Never rejects: an error here would end the loop for good. */
  private async run(name: string): Promise<void> {
    let failures = 0;
    while (!this.stopSignal.aborted) {
      let isFailed = true;
      try {
        isFailed = (await this.sweepOnce()).error !== null;
      } catch (err) {
        // Only a write of the state can end up here.
        this.logger.warn(
          `Mail sweep state not saved (source=${name}, code=SWEEP_STATE_FAILED, sqlstate=${postgresSqlState(err)})`,
        );
      }
      failures = isFailed ? failures + 1 : 0;
      await this.pause(nextDelayMs(failures));
    }
  }

  /** Ends early when the service stops. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopSignal.aborted) {
        resolve();
        return;
      }
      const end = () => {
        clearTimeout(timer);
        this.stopSignal.removeEventListener('abort', end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      this.stopSignal.addEventListener('abort', end);
    });
  }

  /**
   * By time and not by mail, so that one large mail does not look like a worker that has stopped. A
   * renewal that fails is left out, and one that hangs is not repeated: each would hold a connection.
   */
  private startHeartbeat(name: string): () => void {
    let isPending = false;
    const timer = setInterval(() => {
      if (isPending) {
        return;
      }
      isPending = true;
      this.state
        .markStarted(name, new Date())
        .catch(() => undefined)
        .finally(() => {
          isPending = false;
        });
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }

  /** Adds to `result` as it goes. Returns true when the source has given all its mails. */
  private async scan({ source }: NamedMailSource, result: SweepResult): Promise<boolean> {
    if (this.stopSignal.aborted) {
      return false;
    }
    let mails: AsyncIterator<SourceMail>;
    try {
      mails = source.list()[Symbol.asyncIterator]();
    } catch (err) {
      result.error = listErrorCode(err);
      return false;
    }
    let failuresInARow = 0;
    while (!this.stopSignal.aborted && failuresInARow < MAX_FAILURES_IN_A_ROW) {
      const step = await this.nextMail(mails);
      if (step.kind === 'done') {
        return true;
      }
      if (step.kind === 'error') {
        result.error ??= step.code;
        break;
      }
      // The mail may have arrived just before the stop.
      if (step.kind === 'stop' || this.stopSignal.aborted) {
        break;
      }
      result.seen += 1;
      let outcome: MailOutcome;
      try {
        ({ outcome } = await withTimeout(this.emails.ingest(step.mail), INGEST_TIMEOUT_MS));
        failuresInARow = 0;
      } catch {
        outcome = 'THAT_BAI';
        failuresInARow += 1;
        result.error ??= 'MAIL_INGEST_FAILED';
      }
      if (outcome === 'DA_LUU') {
        result.saved += 1;
      } else if (outcome === 'LOI' || outcome === 'THAT_BAI') {
        result.failed += 1;
      }
      try {
        await withTimeout(Promise.resolve(source.settle?.(step.mail, outcome)), SETTLE_TIMEOUT_MS);
      } catch {
        result.error ??= 'MAILBOX_SETTLE_FAILED';
      }
    }
    this.close(mails);
    return false;
  }

  /** The next mail, or why there is none. An error that comes after that is ignored. */
  private nextMail(mails: AsyncIterator<SourceMail>): Promise<NextStep> {
    return new Promise((resolve) => {
      const end = (step: NextStep) => {
        clearTimeout(timer);
        this.stopSignal.removeEventListener('abort', onStop);
        resolve(step);
      };
      const onStop = () => end({ kind: 'stop' });
      const timer = setTimeout(
        () => end({ kind: 'error', code: 'MAILBOX_LIST_FAILED' }),
        NEXT_TIMEOUT_MS,
      );
      this.stopSignal.addEventListener('abort', onStop);
      const next = async () => mails.next();
      next().then(
        (item) => end(item.done ? { kind: 'done' } : { kind: 'mail', mail: item.value }),
        (err: unknown) => end({ kind: 'error', code: listErrorCode(err) }),
      );
    });
  }

  /** Does not wait: an async generator answers `return()` only after its pending `next()`. */
  private close(mails: AsyncIterator<SourceMail>): void {
    const close = async () => mails.return?.();
    close().catch(() => undefined);
  }

  private async waitForLoop(): Promise<void> {
    if (this.mailbox === null || this.loop === null) {
      return;
    }
    try {
      await withTimeout(this.loop, SWEEP_STOP_TIMEOUT_MS);
    } catch {
      this.logger.warn(
        `Mail sweep still busy at shutdown (source=${this.mailbox.name}, code=SWEEP_STOP_TIMEOUT)`,
      );
    }
  }
}
