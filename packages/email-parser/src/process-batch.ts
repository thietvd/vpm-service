import { documentLines } from './html.js';
import { parseIntro, resolveFaultName } from './intro.js';
import { checkRepeat, decideLifecycle, incSnapshot, queueReasonOf } from './lifecycle.js';
import { readEml } from './read-eml.js';
import { matchesReviewRules } from './review-rules.js';
import { filterSource } from './source-filter.js';
import { parseTableFields } from './table-fields.js';
import { parseTower } from './tower.js';
import type { EmailOutcome, IncSnapshot, InputMail, ParserConfig, PriorTicket } from './types.js';

interface IndexedOutcome {
  outcome: EmailOutcome;
  index: number;
}

function compareChronological(a: IndexedOutcome, b: IndexedOutcome): number {
  const dateA = a.outcome.headerDate;
  const dateB = b.outcome.headerDate;

  if (dateA !== null && dateB !== null) {
    const diff = dateA.getTime() - dateB.getTime();
    if (diff !== 0) {
      return diff;
    }
  } else if (dateA !== null) {
    return -1;
  } else if (dateB !== null) {
    return 1;
  }

  if (a.outcome.file !== b.outcome.file) {
    return a.outcome.file < b.outcome.file ? -1 : 1;
  }

  return a.index - b.index;
}

export async function processBatch(mails: InputMail[], cfg: ParserConfig): Promise<EmailOutcome[]> {
  const outcomes: EmailOutcome[] = [];
  const datLocItems: IndexedOutcome[] = [];

  for (let index = 0; index < mails.length; index += 1) {
    const mail = mails[index];
    if (mail === undefined) {
      continue;
    }

    const rawMail = await readEml(mail.raw);
    const filter = filterSource(rawMail.headers, cfg);
    const table =
      filter.action === 'BO_QUA'
        ? parseTableFields('', cfg.fields)
        : parseTableFields(rawMail.html, cfg.fields);
    const tower = parseTower(table.towerCell, table.problemLines);
    const intro =
      filter.action === 'BO_QUA' ? parseIntro([]) : parseIntro(documentLines(rawMail.html));
    const faultName = resolveFaultName(table.problemFirstLine, intro);
    const isReviewFault = matchesReviewRules(table.problemFirstLine, cfg.reviewRules);

    const outcome: EmailOutcome = {
      file: mail.file,
      headerDate: rawMail.headers.date,
      filter,
      table,
      tower,
      intro,
      faultName,
      isReviewFault,
      lifecycle: null,
      queueReason: queueReasonOf(filter, null),
      repeat: { repeat: false, sameProblem: null },
    };

    outcomes.push(outcome);
    if (filter.action === 'DAT_LOC') {
      datLocItems.push({ outcome, index });
    }
  }

  datLocItems.sort(compareChronological);

  const incSnapshots = new Map<string, IncSnapshot>();
  const priorByTerminal = new Map<string, PriorTicket[]>();

  for (const { outcome } of datLocItems) {
    const ref = outcome.table.referenceNo;
    const last = ref !== null ? incSnapshots.get(ref) : undefined;
    const current = incSnapshot(outcome.table, outcome.tower, false);
    const lifecycle = decideLifecycle(outcome.table, outcome.isReviewFault, last, current);

    outcome.lifecycle = lifecycle;
    outcome.queueReason = queueReasonOf(outcome.filter, lifecycle);

    if (ref !== null) {
      if (lifecycle === 'TAO_MOI' || lifecycle === 'CAP_NHAT_GUI_LAI' || lifecycle === 'BO_TRUNG') {
        incSnapshots.set(ref, current);
      } else if (lifecycle === 'DONG_TMS' && last !== undefined) {
        incSnapshots.set(ref, { ...last, closedSeen: true });
      }
    }

    if (
      lifecycle === 'TAO_MOI' &&
      outcome.table.terminalNo !== null &&
      ref !== null &&
      outcome.table.faultStartTime !== null
    ) {
      const priorList = priorByTerminal.get(outcome.table.terminalNo) ?? [];
      const ticket: PriorTicket = {
        referenceNo: ref,
        faultStartTime: outcome.table.faultStartTime,
        problemFirstLine: outcome.table.problemFirstLine,
      };
      outcome.repeat = checkRepeat(ticket, priorList, cfg.repeatWindowHours);
      priorList.push(ticket);
      priorByTerminal.set(outcome.table.terminalNo, priorList);
    }
  }

  return outcomes;
}
