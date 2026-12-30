import pg from 'pg';
import { HelperError } from './helper-error.js';

/** `pg` takes every parameter of the URL as an option, `user` and `host` too. Only these are kept. */
const KEPT_PARAMS = ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslnegotiation'];
const NOT_A_URL = 'The address of the test server is not a PostgreSQL URL';

/**
 * The address of a server, as another account or for another database. Every address that the tests
 * get from the environment goes through here: the error of `new URL` keeps its whole input, with the
 * password, and Vitest prints it. The driver has errors of its own, which repeat a parameter. It reads
 * the address when a client is made, so this makes one that never connects.
 */
export function pgUrlOf(
  address: string,
  changes: {
    user?: string;
    password?: string;
    database?: string;
    /** Set after the others are taken out. They replace one with the same name. */
    params?: Record<string, string>;
  } = {},
): string {
  let url: URL | null = null;
  try {
    url = new URL(address);
  } catch {
    // Reported below, without the error.
  }
  // Without a host, `URL` ignores a new user, and `pg` would fall back to the account of the system.
  if (url === null || !/^postgres(ql)?:$/.test(url.protocol) || url.hostname === '') {
    throw new HelperError(NOT_A_URL);
  }
  for (const name of [...url.searchParams.keys()]) {
    if (!KEPT_PARAMS.includes(name)) {
      url.searchParams.delete(name);
    }
  }
  if (changes.user !== undefined) {
    url.username = changes.user;
  }
  if (changes.password !== undefined) {
    url.password = changes.password;
  }
  if (changes.database !== undefined) {
    url.pathname = `/${changes.database}`;
  }
  for (const [name, value] of Object.entries(changes.params ?? {})) {
    url.searchParams.set(name, value);
  }
  const result = url.toString();
  try {
    new pg.Client({ connectionString: result });
  } catch {
    throw new HelperError(NOT_A_URL);
  }
  return result;
}
