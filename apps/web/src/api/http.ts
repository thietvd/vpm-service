import { createHttp } from '@vpm/api-client';
import { isUserActive } from './user-activity';

function resolveBaseUrl(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    window.location.origin !== 'null'
  ) {
    return `${window.location.origin}/api/v1`;
  }
  return 'http://localhost/api/v1';
}

export const http = createHttp({
  baseUrl: resolveBaseUrl(),
  isUserActive,
});
