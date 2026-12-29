import { z } from 'zod';

/**
 * The Content-Security-Policy of `deploy/Caddyfile` forbids `new Function`, which zod tries in order to
 * parse faster. Zod works without it, but the browser reports each try as a violation.
 */
z.config({ jitless: true });
