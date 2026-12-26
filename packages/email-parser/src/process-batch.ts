import { documentLines } from './html.js';
import { parseIntro, resolveFaultName } from './intro.js';
import { replayIncident, type IncidentMail } from './incident.js';
import { checkRepeat, incidentMailOf, ownQueueReason, queueReasonOf } from './lifecycle.js';
import { readEml } from './read-eml.js';
import { matchesReviewRules } from './review-rules.js';
import { filterSource } from './source-filter.js';
import { parseTableFields } from './table-fields.js';
import { parseTower } from './tower.js';
import type { EmailOutcome, InputMail, ParserConfig, PriorTicket } from './types.js';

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

  const incidents = new Map<string, IncidentMail[]>();
  const outcomeByKey = new Map<string, EmailOutcome>();

  for (const [position, { outcome }] of datLocItems.entries()) {
    const key = String(position);
    outcomeByKey.set(key, outcome);
    outcome.lifecycle = ownQueueReason(outcome.table);

    const { referenceNo } = outcome.table;
    const incidentMail = incidentMailOf(outcome.table, outcome.tower.towerKey, {
      key,
      receivedAt: position,
      headerDate: outcome.headerDate?.getTime() ?? Number.POSITIVE_INFINITY,
      isReviewFault: outcome.isReviewFault,
      blocked: false,
    });
    if (incidentMail !== null && referenceNo !== null) {
      const chain = incidents.get(referenceNo) ?? [];
      chain.push(incidentMail);
      incidents.set(referenceNo, chain);
    }
  }

  for (const chain of incidents.values()) {
    for (const step of replayIncident(chain)) {
      const outcome = outcomeByKey.get(step.key);
      if (outcome !== undefined) {
        outcome.lifecycle = step.lifecycle;
      }
    }
  }

  const priorByTerminal = new Map<string, PriorTicket[]>();
  for (const { outcome } of datLocItems) {
    outcome.queueReason = queueReasonOf(outcome.filter, outcome.lifecycle);
    const { terminalNo, referenceNo, faultStartTime, problemFirstLine } = outcome.table;
    if (
      outcome.lifecycle !== 'TAO_MOI' ||
      terminalNo === null ||
      referenceNo === null ||
      faultStartTime === null
    ) {
      continue;
    }
    const priorList = priorByTerminal.get(terminalNo) ?? [];
    const ticket: PriorTicket = { referenceNo, faultStartTime, problemFirstLine };
    outcome.repeat = checkRepeat(ticket, priorList, cfg.repeatWindowHours);
    priorList.push(ticket);
    priorByTerminal.set(terminalNo, priorList);
  }

  return outcomes;
}
