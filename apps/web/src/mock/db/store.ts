import { toVnIso } from '@vpm/shared';

export const MOCK_DB_KEY = 'vpm-mock-db';
export const MOCK_DB_VERSION = 1;
const MAX_STORAGE_BYTES = 4 * 1024 * 1024;

export interface MockSession {
  user_id: number;
  csrf_token: string;
}

export interface MockData {
  session: MockSession | null;
}

interface StoredEnvelope {
  version: number;
  seeded_at: string;
  data: MockData;
}

export class MockStorageFullError extends Error {
  readonly code = 'MOCK_STORAGE_FULL';

  constructor() {
    super('MOCK_STORAGE_FULL');
    this.name = 'MockStorageFullError';
  }
}

const textEncoder = new TextEncoder();

function createInitialData(): MockData {
  return { session: null };
}

function cloneData(data: MockData): MockData {
  return structuredClone(data);
}

function isValidEnvelope(value: unknown): value is StoredEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (obj['version'] !== MOCK_DB_VERSION || typeof obj['seeded_at'] !== 'string') {
    return false;
  }
  const data = obj['data'];
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const session = (data as Record<string, unknown>)['session'];
  if (session === null) {
    return true;
  }
  if (typeof session !== 'object') {
    return false;
  }
  const s = session as Record<string, unknown>;
  return typeof s['user_id'] === 'number' && typeof s['csrf_token'] === 'string';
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
      return parsed;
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
    const fresh: StoredEnvelope = {
      version: MOCK_DB_VERSION,
      seeded_at: toVnIso(new Date()),
      data: createInitialData(),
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
    const fresh: StoredEnvelope = {
      version: MOCK_DB_VERSION,
      seeded_at: toVnIso(new Date()),
      data: {
        ...createInitialData(),
        session: current.session,
      },
    };
    writeEnvelope(fresh);
  },
};
