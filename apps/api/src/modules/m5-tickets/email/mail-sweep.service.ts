import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { AppLogger } from '../../../common/mask-pii.js';
import { EmailIngestService } from './email-ingest.service.js';
import { postgresSqlState } from './email-template.service.js';
import { MailSourceStateService } from './mail-source-state.service.js';
import {
  MAIL_SOURCE,
  MAIL_SOURCE_ERRORS,
  MailSourceError,
  type MailOutcome,
  type MailSource,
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
export const SWEEP_STOP_TIMEOUT_MS = 8_000;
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

/** Why a wait ended although its work has not: the service stops, or gives up. */
const SWEEP_ENDED = new Error('SWEEP_ENDED');

const never = () => new Promise<never>(() => undefined);

const emptyResult = (): SweepResult => ({ seen: 0, saved: 0, failed: 0, error: null });

/** The pause after a scan. `failureCount` is the number of scans that failed in a row. */
export function nextDelayMs(failureCount: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, failureCount - 1), 300_000);
}

function listErrorCode(err: unknown): MailSourceErrorCode {
  const code: unknown = err instanceof MailSourceError ? err.code : null;
  // The code is logged and stored, and the types do not check what an adapter puts there.
  return MAIL_SOURCE_ERRORS.find((known) => known === code) ?? 'MAILBOX_LIST_FAILED';
}

/**
 * Waits for `work` until `signal` aborts or `ms` has passed, and leaves no timer behind. The work
 * itself goes on then, and its late result or error is ignored. After the abort it is not begun.
 */
function within<T>(work: () => Promise<T>, signal: AbortSignal, ms?: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(SWEEP_ENDED);
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error) => {
      finish();
      reject(err);
    };
    const onAbort = () => fail(SWEEP_ENDED);
    const timer = ms === undefined ? undefined : setTimeout(() => fail(new Error('TIMEOUT')), ms);
    signal.addEventListener('abort', onAbort);
    // Also catches what `work` throws before it returns a promise.
    const run = async () => work();
    run().then((value) => {
      finish();
      resolve(value);
    }, fail);
  });
}

/**
 * Scans the mailbox again and again, in the worker only. A mail that was cut off, or that two workers
 * scan at once, is not a problem: `ingest` can be repeated.
 */
@Injectable()
export class MailSweepService implements OnModuleDestroy {
  private readonly logger = new AppLogger('MailSweepService');
  /** Takes no new mail. */
  private readonly stopController = new AbortController();
  /** Ends every wait, `SWEEP_STOP_TIMEOUT_MS` later: the database closes after that. */
  private readonly abandonController = new AbortController();
  private loop: Promise<void> | null = null;
  private sweep: Promise<SweepResult> | null = null;
  private stopPromise: Promise<void> | null = null;
  private isRenewing = false;

  constructor(
    @Inject(MAIL_SOURCE) private readonly mailbox: NamedMailSource | null,
    private readonly emails: EmailIngestService,
    private readonly state: MailSourceStateService,
  ) {
    // The name is logged and stored, so it must not be an address or a server.
    if (mailbox !== null && !/^[a-z0-9][a-z0-9-]{0,30}$/.test(mailbox.name)) {
      throw new Error('MAIL_SOURCE_NAME_INVALID');
    }
  }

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
    this.stopPromise ??= this.finish();
    return this.stopPromise;
  }

  /**
   * This hook and no later one: `ingest` still sends jobs, and Nest calls it for every module before
   * `beforeApplicationShutdown` stops pg-boss and `onApplicationShutdown` closes the database.
   */
  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /** One scan at a time: a call during a scan gets the promise of that scan. Empty after `stop`. */
  sweepOnce(): Promise<SweepResult> {
    if (this.mailbox === null || this.stopSignal.aborted) {
      return Promise.resolve(emptyResult());
    }
    this.sweep ??= this.runSweep(this.mailbox).finally(() => {
      this.sweep = null;
    });
    return this.sweep;
  }

  private get stopSignal(): AbortSignal {
    return this.stopController.signal;
  }

  private get abandonSignal(): AbortSignal {
    return this.abandonController.signal;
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
      await within(never, this.stopSignal, nextDelayMs(failures)).catch(() => undefined);
    }
  }

  /** Rejects when the state cannot be written. A scan that was given up only returns early. */
  private async runSweep(mailbox: NamedMailSource): Promise<SweepResult> {
    const { name } = mailbox;
    const result = emptyResult();
    const write = (work: () => Promise<void>) => within(work, this.abandonSignal);
    try {
      await write(() => this.state.markStarted(name, new Date()));
      const stopHeartbeat = this.startHeartbeat(name);
      let isComplete: boolean;
      try {
        isComplete = await this.scan(mailbox, result);
      } finally {
        stopHeartbeat();
      }
      const { seen, saved, failed, error } = result;
      if (seen > 0 || error !== null) {
        this.logger.log(
          `Mail sweep done (source=${name}, seen=${seen}, saved=${saved}, failed=${failed}, error=${error ?? 'NONE'})`,
        );
      }
      if (error !== null) {
        await write(() => this.state.markFailure(name, error, new Date()));
      } else if (isComplete) {
        await write(() => this.state.markSuccess(name, new Date()));
      }
    } catch (err) {
      if (err !== SWEEP_ENDED) {
        throw err;
      }
    }
    return result;
  }

  /**
   * By time and not by mail, so that one large mail does not look like a worker that has stopped. A
   * renewal that fails is left out. One that hangs is not repeated, not even by the next scan: each
   * would hold a connection.
   */
  private startHeartbeat(name: string): () => void {
    const timer = setInterval(() => {
      if (this.isRenewing) {
        return;
      }
      this.isRenewing = true;
      this.state
        .markStarted(name, new Date())
        .catch(() => undefined)
        .finally(() => {
          this.isRenewing = false;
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
    let isComplete = false;
    try {
      let failuresInARow = 0;
      while (!this.stopSignal.aborted && failuresInARow < MAX_FAILURES_IN_A_ROW) {
        const step = await this.nextMail(mails);
        if (step.kind === 'done') {
          isComplete = true;
          break;
        }
        if (step.kind === 'error') {
          result.error ??= step.code;
          break;
        }
        // The mail may have arrived just before the stop.
        if (step.kind === 'stop' || this.stopSignal.aborted) {
          break;
        }
        const outcome = await this.handle(source, step.mail, result);
        failuresInARow = outcome === 'THAT_BAI' ? failuresInARow + 1 : 0;
      }
    } finally {
      if (!isComplete) {
        this.close(mails);
      }
    }
    return isComplete;
  }

  /** Stores one mail and tells the source. Rejects only with `SWEEP_ENDED`. */
  private async handle(
    source: MailSource,
    mail: SourceMail,
    result: SweepResult,
  ): Promise<MailOutcome> {
    result.seen += 1;
    let outcome: MailOutcome;
    try {
      const ingest = () => this.emails.ingest(mail);
      ({ outcome } = await within(ingest, this.abandonSignal, INGEST_TIMEOUT_MS));
    } catch {
      // Given up: nobody knows how the mail ends, so it is not counted as a failure.
      this.abandonSignal.throwIfAborted();
      outcome = 'THAT_BAI';
      result.error ??= 'MAIL_INGEST_FAILED';
    }
    if (outcome === 'DA_LUU') {
      result.saved += 1;
    } else if (outcome === 'LOI' || outcome === 'THAT_BAI') {
      result.failed += 1;
    }
    try {
      const settle = async () => source.settle?.(mail, outcome);
      await within(settle, this.abandonSignal, SETTLE_TIMEOUT_MS);
    } catch {
      this.abandonSignal.throwIfAborted();
      result.error ??= 'MAILBOX_SETTLE_FAILED';
    }
    return outcome;
  }

  /** The next mail, or why there is none. */
  private async nextMail(mails: AsyncIterator<SourceMail>): Promise<NextStep> {
    // Reads the whole answer in here, because an adapter can also fail in `done` or in `value`.
    const next = async (): Promise<NextStep> => {
      const item = await mails.next();
      return item.done ? { kind: 'done' } : { kind: 'mail', mail: item.value };
    };
    try {
      return await within(next, this.stopSignal, NEXT_TIMEOUT_MS);
    } catch (err) {
      return err === SWEEP_ENDED ? { kind: 'stop' } : { kind: 'error', code: listErrorCode(err) };
    }
  }

  /** Does not wait: an async generator answers `return()` only after its pending `next()`. */
  private close(mails: AsyncIterator<SourceMail>): void {
    const close = async () => mails.return?.();
    close().catch(() => undefined);
  }

  /** Also waits for a scan that `sweepOnce` opened without the loop. */
  private async finish(): Promise<void> {
    if (this.mailbox === null) {
      return;
    }
    const { name } = this.mailbox;
    const timer = setTimeout(() => {
      this.logger.warn(
        `Mail sweep still busy at shutdown (source=${name}, code=SWEEP_STOP_TIMEOUT)`,
      );
      this.abandonController.abort(SWEEP_ENDED);
    }, SWEEP_STOP_TIMEOUT_MS);
    // Ends right after the abort at the latest, because every wait of the scan ends with it.
    await Promise.allSettled([this.loop, this.sweep]);
    clearTimeout(timer);
  }
}
