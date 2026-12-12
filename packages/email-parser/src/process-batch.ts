import { readEml } from './read-eml.js';
import { filterSource } from './source-filter.js';
import type { EmailOutcome, InputMail, ParserConfig } from './types.js';

export async function processBatch(mails: InputMail[], cfg: ParserConfig): Promise<EmailOutcome[]> {
  const outcomes: EmailOutcome[] = [];

  for (const mail of mails) {
    const rawMail = await readEml(mail.raw);
    const filter = filterSource(rawMail.headers, cfg);
    outcomes.push({
      file: mail.file,
      headerDate: rawMail.headers.date,
      filter,
    });
  }

  return outcomes;
}
