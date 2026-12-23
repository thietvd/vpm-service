import { Inject, Injectable } from '@nestjs/common';
import {
  digitsOnly,
  toVnIso,
  type CatalogItemDto,
  type ContactDto,
  type ContactGender,
  type CreateContactInput,
  type ListContactsQuery,
  type Page,
  type UpdateContactInput,
} from '@vpm/shared';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { escapeLikePattern } from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { CatalogService } from '../m1-platform/core/catalog.service.js';
import { CustomersService } from './customers.service.js';
import { contacts } from './schema.js';

type ContactRow = typeof contacts.$inferSelect;

function toContactDto(row: ContactRow): ContactDto {
  return {
    id: row.id,
    customer_id: row.customer_id,
    name: row.name,
    gender: row.gender as ContactGender,
    title: row.title,
    duty: row.duty,
    office_phone: row.office_phone,
    mobile_phone: row.mobile_phone,
    home_phone: row.home_phone,
    email: row.email,
    version: row.version,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

@Injectable()
export class ContactsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async belongTo(contactIds: number[], customerId: number, tx: Db = this.db): Promise<boolean> {
    const unique = Array.from(new Set(contactIds));
    if (unique.length === 0) {
      return true;
    }
    const found = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.customer_id, customerId), inArray(contacts.id, unique)));
    return found.length === unique.length;
  }

  async findByIds(ids: readonly number[], tx: Db = this.db): Promise<ContactDto[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    const rows = await tx
      .select()
      .from(contacts)
      .where(inArray(contacts.id, uniqueIds))
      .orderBy(asc(contacts.id));
    return rows.map(toContactDto);
  }

  async findAllByCustomerIds(
    customerIds: readonly number[],
    tx: Db = this.db,
  ): Promise<Array<{ id: number; customer_id: number; name: string; mobile_phone: string }>> {
    const uniqueIds = Array.from(new Set(customerIds));
    if (uniqueIds.length === 0) {
      return [];
    }
    return tx
      .select({
        id: contacts.id,
        customer_id: contacts.customer_id,
        name: contacts.name,
        mobile_phone: contacts.mobile_phone,
      })
      .from(contacts)
      .where(inArray(contacts.customer_id, uniqueIds))
      .orderBy(asc(contacts.id));
  }

  async listByCustomer(customerId: number, query: ListContactsQuery): Promise<Page<ContactDto>> {
    return this.db.transaction(
      async (tx) => {
        if (!(await this.customersService.exists(customerId, tx))) {
          throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
        }

        const conditions: SQL[] = [eq(contacts.customer_id, customerId)];

        if (query.q !== undefined) {
          const escaped = escapeLikePattern(query.q.normalize('NFC'));
          const namePattern = `%${escaped}%`;
          const digits = digitsOnly(query.q);

          if (digits.length >= 3) {
            const digitsPattern = `%${digits}%`;
            conditions.push(
              sql`(
                ${contacts.name} ILIKE ${namePattern} ESCAPE '\\'
                OR regexp_replace(COALESCE(${contacts.mobile_phone}, ''), '[^0-9]', '', 'g') LIKE ${digitsPattern}
                OR regexp_replace(COALESCE(${contacts.office_phone}, ''), '[^0-9]', '', 'g') LIKE ${digitsPattern}
                OR regexp_replace(COALESCE(${contacts.home_phone}, ''), '[^0-9]', '', 'g') LIKE ${digitsPattern}
              )`,
            );
          } else {
            conditions.push(sql`${contacts.name} ILIKE ${namePattern} ESCAPE '\\'`);
          }
        }

        const whereClause = and(...conditions);

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(contacts)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total === 0) {
          return { total: 0, items: [] };
        }

        const offset = (query.page - 1) * query.page_size;
        const rows = await tx
          .select()
          .from(contacts)
          .where(whereClause)
          .orderBy(asc(contacts.id))
          .limit(query.page_size)
          .offset(offset);

        return {
          total,
          items: rows.map(toContactDto),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async createInTx(
    tx: Db,
    customerId: number,
    input: CreateContactInput,
    caller: WriteCaller,
    opts?: { customerVerified?: boolean; genderItems?: readonly CatalogItemDto[] },
  ): Promise<ContactDto> {
    if (!opts?.customerVerified && !(await this.customersService.exists(customerId, tx))) {
      throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
    }

    const canonicalGender = opts?.genderItems
      ? this.catalogService.assertCodeFromItems(opts.genderItems, 'GENDER', input.gender, {
          field: 'gender',
        })
      : await this.catalogService.assertCode('GENDER', input.gender, {
          field: 'gender',
          tx,
        });

    const now = new Date();
    const [created] = await tx
      .insert(contacts)
      .values({
        customer_id: customerId,
        name: input.name,
        gender: canonicalGender,
        title: input.title,
        duty: input.duty,
        office_phone: input.office_phone,
        mobile_phone: input.mobile_phone,
        home_phone: input.home_phone,
        email: input.email,
        created_at: now,
        created_by: caller.userId,
        updated_at: now,
        updated_by: caller.userId,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to insert contact');
    }

    const diff = auditDiff('contact', created.id, null, { ...created });
    await this.auditService.write(tx, caller.actor, diff);

    return toContactDto(created);
  }

  async create(
    customerId: number,
    input: CreateContactInput,
    caller: WriteCaller,
  ): Promise<ContactDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'contact.manage');
      return this.createInTx(tx, customerId, input, caller);
    });
  }

  async update(
    customerId: number,
    contactId: number,
    input: UpdateContactInput,
    caller: WriteCaller,
  ): Promise<ContactDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'contact.manage');

      const [existing] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.customer_id, customerId)))
        .limit(1)
        .for('update');

      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Contact not found');
      }
      assertBaseVersion('Contact', input.base_version, existing.version);

      const canonicalGender = await this.catalogService.assertCode('GENDER', input.gender, {
        current: existing.gender,
        field: 'gender',
        tx,
      });

      const unchanged =
        existing.name === input.name &&
        existing.gender === canonicalGender &&
        existing.title === input.title &&
        existing.duty === input.duty &&
        existing.office_phone === input.office_phone &&
        existing.mobile_phone === input.mobile_phone &&
        existing.home_phone === input.home_phone &&
        existing.email === input.email;

      if (unchanged) {
        return toContactDto(existing);
      }

      const now = new Date();
      const [updated] = await tx
        .update(contacts)
        .set({
          name: input.name,
          gender: canonicalGender,
          title: input.title,
          duty: input.duty,
          office_phone: input.office_phone,
          mobile_phone: input.mobile_phone,
          home_phone: input.home_phone,
          email: input.email,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(contacts.id, contactId))
        .returning();

      if (!updated) {
        throw new Error('Failed to update contact');
      }

      const diff = auditDiff('contact', contactId, { ...existing }, { ...updated });
      await this.auditService.write(tx, caller.actor, diff);

      return toContactDto(updated);
    });
  }
}
