import {
  toVnIso,
  type BranchDto,
  type CatalogItemDto,
  type EquipmentListItemDto,
  type SlaLevelDto,
  type StationDto,
  type UserDto,
} from '@vpm/shared';
import { seedData } from './seed';
import type { IdempotencyRecord, StoredCustomer, StoredEmail, StoredTicket } from './selectors';

export const MOCK_DB_KEY = 'vpm-mock-db';
export const MOCK_DB_VERSION = 4;
const MAX_STORAGE_BYTES = 4 * 1024 * 1024;

export interface MockSession {
  user_id: number;
  csrf_token: string;
}

export interface MockCounters {
  ticket: number;
  email: number;
  part: number;
  file: number;
  sign: number;
}

export interface MockData {
  session: MockSession | null;
  counters: MockCounters;
  users: UserDto[];
  userBranches: Record<number, number[]>;
  stations: StationDto[];
  catalogs: CatalogItemDto[];
  customers: StoredCustomer[];
  branches: BranchDto[];
  equipment: EquipmentListItemDto[];
  slaLevels: SlaLevelDto[];
  tickets: StoredTicket[];
  emails: StoredEmail[];
  idempotency: IdempotencyRecord[];
}

interface StoredEnvelope {
  version: number;
  seeded_at: string;
  data: MockData;
}

interface RawStoredEnvelope {
  version: number;
  seeded_at: string;
  data: Omit<MockData, 'counters'> & { counters?: MockCounters };
}

export class MockStorageFullError extends Error {
  readonly code = 'MOCK_STORAGE_FULL';

  constructor() {
    super('MOCK_STORAGE_FULL');
    this.name = 'MockStorageFullError';
  }
}

const textEncoder = new TextEncoder();

function createInitialData(seededAt: string): MockData {
  return seedData(seededAt);
}

function cloneData(data: MockData): MockData {
  return structuredClone(data);
}

function maxId(items: readonly { id: number }[]): number {
  let max = 0;
  for (const item of items) {
    if (typeof item.id === 'number' && Number.isInteger(item.id) && item.id > max) {
      max = item.id;
    }
  }
  return max;
}

function deriveCounters(data: Pick<MockData, 'tickets' | 'emails'>): MockCounters {
  let part = 0;
  let file = 0;
  let sign = 0;
  for (const ticket of data.tickets) {
    part = Math.max(part, maxId(ticket.parts));
    file = Math.max(file, maxId(ticket.files));
    sign = Math.max(sign, maxId(ticket.signs));
  }
  return {
    ticket: maxId(data.tickets),
    email: maxId(data.emails),
    part,
    file,
    sign,
  };
}

function isValidCounters(value: unknown): value is MockCounters {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const c = value as Record<string, unknown>;
  for (const key of ['ticket', 'email', 'part', 'file', 'sign']) {
    const val = c[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
      return false;
    }
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidEnvelope(value: unknown): value is RawStoredEnvelope {
  if (!isRecord(value)) {
    return false;
  }
  if (value['version'] !== MOCK_DB_VERSION || typeof value['seeded_at'] !== 'string') {
    return false;
  }
  const d = value['data'];
  if (!isRecord(d)) {
    return false;
  }
  const requiredArrays = [
    'users',
    'stations',
    'catalogs',
    'customers',
    'branches',
    'equipment',
    'slaLevels',
    'tickets',
    'emails',
    'idempotency',
  ];
  for (const key of requiredArrays) {
    if (!Array.isArray(d[key])) {
      return false;
    }
  }
  const customers = d['customers'];
  if (Array.isArray(customers) && customers.length > 0) {
    const firstCust: unknown = customers[0];
    if (
      !isRecord(firstCust) ||
      typeof firstCust['register_address'] !== 'string' ||
      typeof firstCust['created_at'] !== 'string'
    ) {
      return false;
    }
  }
  const branches = d['branches'];
  if (Array.isArray(branches) && branches.length > 0) {
    const firstBranch: unknown = branches[0];
    if (!isRecord(firstBranch) || typeof firstBranch['created_at'] !== 'string') {
      return false;
    }
  }
  const equipment = d['equipment'];
  if (Array.isArray(equipment) && equipment.length > 0) {
    const firstEq: unknown = equipment[0];
    if (
      !isRecord(firstEq) ||
      !isRecord(firstEq['customer']) ||
      !isRecord(firstEq['station']) ||
      typeof firstEq['created_at'] !== 'string'
    ) {
      return false;
    }
  }
  const slaLevels = d['slaLevels'];
  if (Array.isArray(slaLevels) && slaLevels.length > 0) {
    const firstSla: unknown = slaLevels[0];
    if (
      !isRecord(firstSla) ||
      !isRecord(firstSla['commitments']) ||
      typeof firstSla['created_at'] !== 'string'
    ) {
      return false;
    }
  }
  if (!isRecord(d['userBranches'])) {
    return false;
  }
  const counters = d['counters'];
  if (counters !== undefined && !isValidCounters(counters)) {
    return false;
  }
  const session = d['session'];
  if (session === null) {
    return true;
  }
  if (!isRecord(session)) {
    return false;
  }
  return typeof session['user_id'] === 'number' && typeof session['csrf_token'] === 'string';
}

function writeEnvelope(envelope: StoredEnvelope): void {
  const serialized = JSON.stringify(envelope);
  const byteLength = textEncoder.encode(serialized).byteLength;
  if (byteLength > MAX_STORAGE_BYTES) {
    throw new MockStorageFullError();
  }
  try {
    localStorage.setItem(MOCK_DB_KEY, serialized);
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'name' in err &&
      (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    ) {
      throw new MockStorageFullError();
    }
    throw err;
  }
}

function readEnvelope(): StoredEnvelope | null {
  const raw = localStorage.getItem(MOCK_DB_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isValidEnvelope(parsed)) {
      const counters = parsed.data.counters ?? deriveCounters(parsed.data);
      return {
        version: parsed.version,
        seeded_at: parsed.seeded_at,
        data: {
          ...parsed.data,
          counters,
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

export const mockDb = {
  load(): MockData {
    const envelope = readEnvelope();
    if (envelope) {
      return cloneData(envelope.data);
    }
    const seededAt = toVnIso(new Date());
    const fresh: StoredEnvelope = {
      version: MOCK_DB_VERSION,
      seeded_at: seededAt,
      data: createInitialData(seededAt),
    };
    writeEnvelope(fresh);
    return cloneData(fresh.data);
  },

  save(data: MockData): void {
    const existing = readEnvelope();
    const envelope: StoredEnvelope = {
      version: MOCK_DB_VERSION,
      seeded_at: existing?.seeded_at ?? toVnIso(new Date()),
      data: cloneData(data),
    };
    writeEnvelope(envelope);
  },

  reset(): void {
    const current = this.load();
    const seededAt = toVnIso(new Date());
    const fresh: StoredEnvelope = {
      version: MOCK_DB_VERSION,
      seeded_at: seededAt,
      data: {
        ...createInitialData(seededAt),
        session: current.session,
      },
    };
    writeEnvelope(fresh);
  },
};
