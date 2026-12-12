import { documentLines } from './html.js';
import { parseIntro, resolveFaultName } from './intro.js';
import { readEml } from './read-eml.js';
import { matchesReviewRules } from './review-rules.js';
import { filterSource } from './source-filter.js';
import { parseTableFields } from './table-fields.js';
import { parseTower } from './tower.js';
import type { EmailOutcome, InputMail, ParserConfig } from './types.js';

export async function processBatch(mails: InputMail[], cfg: ParserConfig): Promise<EmailOutcome[]> {
  const outcomes: EmailOutcome[] = [];

  for (const mail of mails) {
    const rawMail = await readEml(mail.raw);
    const filter = filterSource(rawMail.headers, cfg);
    const table =
      filter.action === 'BO_QUA' ? parseTableFields('') : parseTableFields(rawMail.html);
    const tower = parseTower(table.towerCell, table.problemLines);
    const intro =
      filter.action === 'BO_QUA' ? parseIntro([]) : parseIntro(documentLines(rawMail.html));
    const faultName = resolveFaultName(table.problemFirstLine, intro);
    const isReviewFault = matchesReviewRules(table.problemFirstLine, cfg.reviewRules);
    outcomes.push({
      file: mail.file,
      headerDate: rawMail.headers.date,
      filter,
      table,
      tower,
      intro,
      faultName,
      isReviewFault,
    });
  }

  return outcomes;
}
