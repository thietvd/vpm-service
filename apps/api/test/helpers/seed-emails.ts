import path from 'node:path';
import type { TestingModule } from '@nestjs/testing';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { eq } from 'drizzle-orm';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, type Env } from '../../src/config/env.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { FileMailSource } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';
import { EML_STORE, type EmlStore } from '../../src/storage/eml-store.js';
import { createEmailModule, MemoryQueue } from './email-module.js';
import type { TestApp } from './test-app.js';

// The real-server build compiles this file, so it must not import `vitest`, `supertest` or anything
// outside `apps/api`.

export interface SeedEmailsInput {
  /** Names of files in `docs/test-emails/emails`. */
  files: string[];
  equipment: { terminal_no: string; station_id: number }[];
}

export interface SeedEmailsResult {
  customer_id: number;
  /** In the order of `files`. */
  emails: { file: string; id: number }[];
}

export interface EmailSeeder {
  seed(input: SeedEmailsInput): Promise<SeedEmailsResult>;
  close(): Promise<void>;
}

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
/** From the working directory `apps/api`: the compiled server runs from `dist/web-test`. */
const EMAILS_DIR = path.resolve('../../docs/test-emails/emails');

async function readSamples(files: readonly string[]): Promise<Map<string, SourceMail>> {
  const wanted = new Set(files.map((file) => `file:${file}`));
  const found = new Map<string, SourceMail>();
  for await (const mail of new FileMailSource(EMAILS_DIR).list()) {
    if (wanted.has(mail.sourceId)) {
      found.set(mail.sourceId, mail);
    }
  }
  if (found.size !== wanted.size) {
    throw new Error('SAMPLE_MAIL_NOT_FOUND');
  }
  return found;
}

/** One for each `TestApp`: it adds a table, a customer and a template to the database of the app. */
export async function createEmailSeeder({ app, db, owner }: TestApp): Promise<EmailSeeder> {
  const queue = new MemoryQueue(db);
  const moduleRef: TestingModule = await createEmailModule(
    db,
    app.get<Env>(ENV),
    {
      // The store the API reads, or `GET /emails/{id}/source` would not find the file.
      store: () => app.get<EmlStore>(EML_STORE),
      queue: () => queue,
    },
    owner,
  );

  const [customer] = await db
    .insert(customers)
    .values({ name: 'Mail Bank', register_address: '1 Test Street' })
    .returning({ id: customers.id });
  const customerId = customer!.id;
  const templates = moduleRef.get(EmailTemplateService);
  const template = await templates.create(SYSTEM, {
    customerId,
    code: 'tpbank-tms',
    name: 'TPBank TMS',
    definition: TPBANK_TMS_TEMPLATE,
  });
  await templates.setMode(SYSTEM, template.id, 'CHAY_THU');

  return {
    async seed({ files, equipment: devices }) {
      const samples = await readSamples(files);
      for (const { terminal_no, station_id } of devices) {
        const [known] = await db
          .select({ id: equipment.id })
          .from(equipment)
          .where(eq(equipment.terminal_no, terminal_no))
          .limit(1);
        if (!known) {
          await db.insert(equipment).values({
            serial_no: `SN-${terminal_no}`,
            terminal_no,
            equipment_type: 'I60XL',
            customer_id: customerId,
            station_id,
          });
        }
      }

      const emails: SeedEmailsResult['emails'] = [];
      for (const file of files) {
        const { outcome, emailId } = await moduleRef
          .get(EmailIngestService)
          .ingest(samples.get(`file:${file}`)!);
        if (outcome === 'LOI') {
          throw new Error('SAMPLE_MAIL_NOT_STORED');
        }
        await moduleRef.get(EmailProcessService).process(emailId);
        emails.push({ file, id: emailId });
      }
      return { customer_id: customerId, emails };
    },
    close: () => moduleRef.close(),
  };
}
