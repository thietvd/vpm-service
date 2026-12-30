import { Inject, Injectable } from '@nestjs/common';
import { mailBlocks, readEmlBody, textBlocks, TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import {
  EMAIL_ACTIONS,
  EMAIL_TEMPLATE_COLUMN_KEYS,
  toVnIso,
  vnDayRange,
  type EmailAction,
  type EmailDetailDto,
  type EmailEquipmentDto,
  type EmailListItemDto,
  type EmailManualEditDto,
  type EmailSourceDto,
  type ListEmailMessagesQuery,
  type ListEmailQueueQuery,
  type Page,
  type ParsedEmailV1,
} from '@vpm/shared';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ApiError } from '../../../common/errors.js';
import { AppLogger } from '../../../common/mask-pii.js';
import type { WriteCaller } from '../../../common/request-context.js';
import { Slots, SlotsBusyError, type SlotLimits } from '../../../common/slots.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { escapeLikePattern } from '../../../db/pg-utils.js';
import { EML_STORE, isEmlKeyOf, type EmlStore } from '../../../storage/eml-store.js';
import { PermissionService } from '../../m1-platform/core/permission.service.js';
import { inScope, ScopeService, type UserScope } from '../../m1-platform/core/scope.service.js';
import { SessionService } from '../../m1-platform/core/session.service.js';
import { UsersService } from '../../m1-platform/users.service.js';
import { CustomersService } from '../../m2-customers/customers.service.js';
import { EquipmentScopeService } from '../../m3-equipment/equipment-scope.service.js';
import { EmailTemplateService } from './email-template.service.js';
import { EmailVisibilityService } from './email-visibility.service.js';
import { MAX_STORED_EML_BYTES } from './mail-source.js';
import { emailMessages, type EmailMessageRow, type EmailTemplateRow } from './schema.js';

const m = emailMessages;
/** The first assignment of the incident. Every query joins it, because it can decide the device. */
const h = alias(emailMessages, 'h');

/** A file is held in memory several times over while it is read, decrypted and parsed. */
const SOURCE_LIMITS: SlotLimits = { running: 2, waiting: 20, perKey: 3, waitMs: 15_000 };

const REPROCESSABLE_STATES: ReadonlySet<EmailMessageRow['state']> = new Set<
  EmailMessageRow['state']
>(['MOI', 'DA_PHAN_TICH', 'HANG_DOI_TAY']);

const isSet = (id: number | null): id is number => id !== null;
const toVnIsoOrNull = (date: Date | null) => (date === null ? null : toVnIso(date));

function searchCondition(q: string | undefined): SQL | undefined {
  if (q === undefined) {
    return undefined;
  }
  const pattern = `%${escapeLikePattern(q)}%`;
  return or(
    ...[m.subject, m.sender, m.reference_no, sql`${m.parsed} ->> 'terminal_no'`].map(
      (value) => sql`${value} ILIKE ${pattern} ESCAPE '\\'`,
    ),
  );
}

export function allowedActions(
  mail: EmailMessageRow,
  template: EmailTemplateRow | null,
): EmailAction[] {
  const waitsForPerson = mail.state === 'HANG_DOI_TAY';
  const allowed: Record<EmailAction, boolean> = {
    // A device can only be chosen among those of the customer.
    EDIT: waitsForPerson && mail.customer_id !== null,
    IGNORE: waitsForPerson,
    // `process` does nothing for a mail without one of these.
    REPROCESS:
      mail.eml_path !== null &&
      mail.customer_id !== null &&
      template !== null &&
      template.mode !== 'OFF' &&
      REPROCESSABLE_STATES.has(mail.state),
  };
  return EMAIL_ACTIONS.filter((action) => allowed[action]);
}

/** The same error for a mail that does not exist and for one outside the scope. */
export const notFound = () => new ApiError(404, 'NOT_FOUND', 'Email not found');

/**
 * What was looked up about the device (whether it is in use, its station, a contact from the directory)
 * is only for someone who may see both the station of the device now and the one it had at that time.
 * A device of another customer is in no `enrich`, so its station is not known here: only someone who
 * sees all stations learns whether it is in use.
 */
function visibleParsed(
  parsed: ParsedEmailV1 | null,
  devices: ReadonlyMap<number, EmailEquipmentDto>,
  scope: UserScope,
): ParsedEmailV1 | null {
  if (parsed?.match?.reason === 'KHAC_KHACH_HANG' && !scope.allStations) {
    return { ...parsed, match: null };
  }
  if (!parsed?.enrich) {
    return parsed;
  }
  const { equipment_id: equipmentId, station_id: stationId } = parsed.enrich;
  const device = devices.get(equipmentId);
  return device && inScope(scope, device.station.id) && inScope(scope, stationId)
    ? parsed
    : { ...parsed, match: null, enrich: null, warning_flags: [] };
}

function manualOf(
  mail: EmailMessageRow,
  editedBy: EmailManualEditDto['edited_by'],
  devices: ReadonlyMap<number, EmailEquipmentDto>,
  scope: UserScope,
): EmailManualEditDto | null {
  if (mail.manual_edit === null || mail.manual_edited_at === null) {
    return null;
  }
  const chosen =
    mail.manual_equipment_id === null ? undefined : devices.get(mail.manual_equipment_id);
  // Once the mail matched another device, the chosen one no longer decides who sees the mail.
  const isHidden = chosen !== undefined && !inScope(scope, chosen.station.id);
  const edit = mail.manual_edit;
  return {
    equipment: isHidden ? null : (chosen ?? null),
    equipment_hidden: isHidden,
    reference_no: edit.reference_no,
    fault_start_time: edit.fault_start_time && toVnIso(new Date(edit.fault_start_time)),
    fault_description: edit.fault_description,
    tower: edit.tower,
    // The contact is a person at the station of the device.
    contact_name: isHidden ? null : edit.contact_name,
    contact_phone: isHidden ? null : edit.contact_phone,
    edited_by: editedBy,
    edited_at: toVnIso(mail.manual_edited_at),
  };
}

/** Reads mails for people. Every method checks the permission and the scope in its transaction. */
@Injectable()
export class EmailQueryService {
  private readonly logger = new AppLogger('EmailQueryService');
  /** By the id of the user. */
  private readonly sourceSlots = new Slots<number>(SOURCE_LIMITS);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
    private readonly scopeService: ScopeService,
    private readonly visibility: EmailVisibilityService,
    private readonly equipmentScope: EquipmentScopeService,
    private readonly customersService: CustomersService,
    private readonly usersService: UsersService,
    private readonly templates: EmailTemplateService,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
  ) {}

  /** Newest first. */
  async list(query: ListEmailMessagesQuery, caller: WriteCaller): Promise<Page<EmailListItemDto>> {
    const received = vnDayRange({ from: query.received_from, to: query.received_to });
    const filter = and(
      query.state && eq(m.state, query.state),
      query.reason && eq(m.reason, query.reason),
      query.lifecycle ? eq(m.lifecycle, query.lifecycle) : undefined,
      query.customer_id ? eq(m.customer_id, query.customer_id) : undefined,
      searchCondition(query.q),
      received.from && gte(m.received_at, received.from),
      received.to && lt(m.received_at, received.to),
    );
    return this.readPage(caller, query, filter, [desc(m.received_at), desc(m.id)]);
  }

  /** The longest waiting first. */
  async listQueue(
    query: ListEmailQueueQuery,
    caller: WriteCaller,
  ): Promise<Page<EmailListItemDto>> {
    const filter = and(
      eq(m.state, 'HANG_DOI_TAY'),
      query.handled ? isNotNull(m.manual_edit) : isNull(m.manual_edit),
      query.reason && eq(m.reason, query.reason),
      searchCondition(query.q),
    );
    return this.readPage(caller, query, filter, [asc(m.received_at), asc(m.id)]);
  }

  async getById(id: number, caller: WriteCaller): Promise<EmailDetailDto> {
    return this.inReadTx(caller, (tx, scope) => this.detailInTx(id, scope, tx));
  }

  async getSource(id: number, caller: WriteCaller): Promise<EmailSourceDto> {
    try {
      // Waits first: the rights are checked as they are when the file is read.
      return await this.sourceSlots.run(caller.userId, () => this.readSource(id, caller));
    } catch (err) {
      throw err instanceof SlotsBusyError ? this.sourceUnavailable(id) : err;
    }
  }

  private async readSource(id: number, caller: WriteCaller): Promise<EmailSourceDto> {
    const { gmailMessageId, emlPath, template } = await this.inReadTx(caller, async (tx, scope) => {
      const mail = await this.requireVisible(id, scope, tx);
      return {
        gmailMessageId: mail.gmail_message_id,
        emlPath: mail.eml_path,
        template: await this.templateOf(mail, tx),
      };
    });
    if (emlPath === null) {
      throw new ApiError(404, 'NOT_FOUND', 'Email source not found');
    }
    if (!isEmlKeyOf(emlPath, gmailMessageId)) {
      throw this.sourceUnavailable(id);
    }

    // Outside the transaction: a connection must not wait for the file store.
    let body: Awaited<ReturnType<typeof readEmlBody>>;
    try {
      body = await readEmlBody(
        await this.emlStore.get(emlPath, { maxBytes: MAX_STORED_EML_BYTES }),
      );
    } catch {
      // The original error may hold the path or the mail.
      throw this.sourceUnavailable(id);
    }

    const fields = template?.fields ?? TPBANK_TMS_TEMPLATE.fields;
    const { blocks, truncated } =
      body.html.trim() === ''
        ? textBlocks(body.text)
        : mailBlocks(
            body.html,
            EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => fields[key].column),
            undefined,
            body.truncated,
          );
    return { blocks, truncated: truncated || body.truncated };
  }

  /** The one answer and the one line in the log for every reason why a source cannot be read. */
  private sourceUnavailable(id: number): ApiError {
    this.logger.warn(
      `Email source not available (email_message.id=${id}, code=EMAIL_SOURCE_UNAVAILABLE)`,
    );
    return new ApiError(503, 'EMAIL_SOURCE_UNAVAILABLE', 'Email source is not available');
  }

  async requireVisible(id: number, scope: UserScope, tx: Db): Promise<EmailMessageRow> {
    const [row] = await tx
      .select({ mail: m })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .where(and(eq(m.id, id), this.visibility.visibleCondition(scope, m, h)))
      .limit(1);
    if (!row) {
      throw notFound();
    }
    return row.mail;
  }

  /** What a person with this scope may see of the mail. */
  async detailInTx(id: number, scope: UserScope, tx: Db): Promise<EmailDetailDto> {
    const mail = await this.requireVisible(id, scope, tx);
    const [item] = await this.readItems(tx, eq(m.id, id), [], { limit: 1, offset: 0 });
    if (!item) {
      throw new Error('EMAIL_MESSAGE_GONE');
    }
    // A caller that writes uses the default isolation, where each statement sees the newest rows: the
    // device may have left the scope since `requireVisible`.
    if (item.equipment && !inScope(scope, item.equipment.station.id)) {
      throw notFound();
    }
    const devices = await this.equipmentScope.findSummariesByIds(
      [mail.manual_equipment_id, mail.parsed?.enrich?.equipment_id ?? null].filter(isSet),
      tx,
    );
    const deviceById = new Map(devices.map((device) => [device.id, device]));
    const template = await this.templateOf(mail, tx);
    const people = await this.usersService.findNamesByIds(
      [mail.manual_edited_by, mail.ignored_by].filter(isSet),
      tx,
    );
    const personOf = (userId: number | null) => people.find(({ id }) => id === userId) ?? null;

    return {
      ...item,
      header_date: toVnIsoOrNull(mail.header_date),
      auth_result: mail.auth_result && {
        spf: mail.auth_result.spf,
        dkim: mail.auth_result.dkim,
        dmarc: mail.auth_result.dmarc,
      },
      has_attachment: mail.has_attachment,
      has_source: mail.eml_path !== null,
      source_deleted_at: toVnIsoOrNull(mail.eml_deleted_at),
      template: template && {
        id: template.id,
        name: template.name,
        version: mail.template_version,
      },
      parsed: visibleParsed(mail.parsed, deviceById, scope),
      manual: manualOf(mail, personOf(mail.manual_edited_by), deviceById, scope),
      ignored:
        mail.ignored_at === null || mail.ignored_note === null
          ? null
          : {
              note: mail.ignored_note,
              by: personOf(mail.ignored_by),
              at: toVnIso(mail.ignored_at),
            },
      retry_count: mail.retry_count,
      last_error: mail.last_error,
      processed_at: toVnIsoOrNull(mail.processed_at),
      version: mail.version,
      allowed_actions: allowedActions(mail, template),
    };
  }

  private async templateOf(mail: EmailMessageRow, tx: Db): Promise<EmailTemplateRow | null> {
    return mail.template_id === null ? null : this.templates.getById(mail.template_id, tx);
  }

  /** Runs with the live session, rights and scope as they are now; 401 -> 403. */
  async inReadTx<T>(
    caller: WriteCaller,
    run: (tx: Db, scope: UserScope) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(
      async (tx) => {
        if (!(await this.sessionService.isLiveById(caller.sessionId, caller.userId, tx))) {
          throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
        }
        const permissions = await this.permissionService.permissionsOf(caller.userId, tx);
        if (!permissions.includes('email.handle')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }
        return run(tx, await this.scopeService.forUser(caller.userId, tx));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  private async readPage(
    caller: WriteCaller,
    page: { page: number; page_size: number },
    filter: SQL | undefined,
    order: SQL[],
  ): Promise<Page<EmailListItemDto>> {
    return this.inReadTx(caller, async (tx, scope) => {
      const where = and(filter, this.visibility.visibleCondition(scope, m, h));
      const [count] = await tx
        .select({ total: sql<number>`COUNT(*)::int` })
        .from(m)
        .leftJoin(h, eq(h.id, m.head_email_id))
        .where(where);
      const total = count?.total ?? 0;
      const items =
        total === 0
          ? []
          : await this.readItems(tx, where, order, {
              limit: page.page_size,
              offset: (page.page - 1) * page.page_size,
            });
      return { total, items };
    });
  }

  /** In the order of `ids`. The caller must already know that the reader may see these mails. */
  async findItemsByIds(ids: readonly number[], tx: Db): Promise<EmailListItemDto[]> {
    if (ids.length === 0) {
      return [];
    }
    const items = await this.readItems(tx, inArray(m.id, [...ids]), [], {
      limit: ids.length,
      offset: 0,
    });
    const itemById = new Map(items.map((item) => [item.id, item]));
    return ids.flatMap((id) => itemById.get(id) ?? []);
  }

  /** `where` must already limit the mails to the ones the reader may see. */
  private async readItems(
    tx: Db,
    where: SQL | undefined,
    order: SQL[],
    { limit, offset }: { limit: number; offset: number },
  ): Promise<EmailListItemDto[]> {
    const rows = await tx
      .select({
        id: m.id,
        received_at: m.received_at,
        sender: m.sender,
        subject: m.subject,
        state: m.state,
        reason: m.reason,
        lifecycle: m.lifecycle,
        customer_id: m.customer_id,
        reference_no: m.reference_no,
        step: m.step,
        terminal_no: sql<string | null>`${m.parsed} ->> 'terminal_no'`,
        equipment_id: this.visibility.effectiveEquipmentId(m, h),
        equipment_from: this.visibility.effectiveEquipmentFrom(m, h),
        has_manual_edit: sql<boolean>`${m.manual_edit} IS NOT NULL`,
      })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .where(where)
      .orderBy(...order)
      .limit(limit)
      .offset(offset);

    // Names are read once for the whole page.
    const customers = await this.customersService.findSummariesByIds(
      rows.map((row) => row.customer_id).filter(isSet),
      tx,
    );
    const devices = await this.equipmentScope.findSummariesByIds(
      rows.map((row) => row.equipment_id).filter(isSet),
      tx,
    );
    const customerById = new Map(customers.map((customer) => [customer.id, customer]));
    const deviceById = new Map<number | null, EmailEquipmentDto>(
      devices.map((device) => [device.id, device]),
    );
    return rows.map(({ customer_id: customerId, equipment_id: equipmentId, ...row }) => ({
      ...row,
      received_at: toVnIso(row.received_at),
      customer: customerId === null ? null : (customerById.get(customerId) ?? null),
      equipment: deviceById.get(equipmentId) ?? null,
    }));
  }
}
