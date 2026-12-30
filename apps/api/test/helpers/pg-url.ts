/** `pg` takes every parameter of the URL as an option, `user` and `host` too. Only these are kept. */
const KEPT_PARAMS = ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslnegotiation'];

/**
 * The address of a server, as another account or for another database. Every address that the tests
 * get from the environment goes through here: the error of `new URL` keeps its whole input, with the
 * password, and Vitest prints it.
 */
export function pgUrlOf(
  address: string,
  changes: { user?: string; password?: string; database?: string } = {},
): string {
  let url: URL | null = null;
  try {
    url = new URL(address);
  } catch {
    // Reported below, without the error.
  }
  // Without a host, `URL` ignores a new user, and `pg` would fall back to the account of the system.
  if (url === null || !/^postgres(ql)?:$/.test(url.protocol) || url.hostname === '') {
    throw new Error('The address of the test server is not a PostgreSQL URL');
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
  return url.toString();
}
