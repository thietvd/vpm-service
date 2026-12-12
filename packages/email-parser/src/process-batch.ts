import { readEml } from './read-eml.js';
import { filterSource } from './source-filter.js';
import { parseTableFields } from './table-fields.js';
import type { EmailOutcome, InputMail, ParserConfig } from './types.js';

export async function processBatch(mails: InputMail[], cfg: ParserConfig): Promise<EmailOutcome[]> {
  const outcomes: EmailOutcome[] = [];

  for (const mail of mails) {
    const rawMail = await readEml(mail.raw);
    const filter = filterSource(rawMail.headers, cfg);
    const table =
      filter.action === 'BO_QUA' ? parseTableFields('') : parseTableFields(rawMail.html);
    outcomes.push({
      file: mail.file,
      headerDate: rawMail.headers.date,
      filter,
      table,
    });
  }

  return outcomes;
}
