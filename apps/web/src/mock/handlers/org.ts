import {
  isCatalogGroup,
  listCatalogQuerySchema,
  listUsersQuerySchema,
  teamCandidatesQuerySchema,
  type TeamCandidateDto,
} from '@vpm/shared';
import { http, HttpResponse } from 'msw';
import { errorResponse, parseQueryObject, requireSession, withMockErrorHandling } from './request';
import { hasPermission, hasRole, inStationScope, isInternalAccount } from './scope';

export const orgHandlers = [
  http.get(
    '*/api/v1/stations',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!isInternalAccount(account)) {
        return errorResponse(403, 'FORBIDDEN', 'Only internal users can list stations');
      }

      const items = db.stations
        .filter((s) => inStationScope(account, s.id))
        .sort((a, b) => a.id - b.id);
      return HttpResponse.json(items, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/teams/candidates',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasPermission(account, 'team.manage')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        teamCandidatesQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const station = db.stations.find((s) => s.id === parsed.data.station_id);
      if (!station || !inStationScope(account, station.id)) {
        return errorResponse(404, 'NOT_FOUND', 'Station not found');
      }

      const candidates: TeamCandidateDto[] = db.users
        .filter((u) => {
          if (u.customer_id !== null || u.roles.includes('CUSTOMER_SIGNER')) {
            return false;
          }
          return u.all_stations || u.station_ids.includes(station.id);
        })
        .sort((a, b) => a.id - b.id)
        .map((u) => ({
          id: u.id,
          username: u.username,
          full_name: u.full_name,
          roles: [...u.roles],
          team_id: u.team_id,
        }));

      return HttpResponse.json(candidates, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/users',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasPermission(account, 'user.manage')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        listUsersQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const q = parsed.data;
      if (q.station_id !== undefined) {
        const station = db.stations.find((s) => s.id === q.station_id);
        if (!station || !inStationScope(account, station.id)) {
          return errorResponse(404, 'NOT_FOUND', 'Station not found');
        }
      }

      const callerIsAdmin = hasRole(account, 'ADMIN');
      let list = db.users.filter((u) => {
        if (account.user.all_stations) {
          return true;
        }
        if (u.all_stations || u.customer_id !== null || u.roles.includes('CUSTOMER_SIGNER')) {
          return false;
        }
        if (u.station_ids.length === 0) {
          return false;
        }
        if (!u.station_ids.every((sid) => inStationScope(account, sid))) {
          return false;
        }
        if (!callerIsAdmin && u.roles.includes('ADMIN')) {
          return false;
        }
        return true;
      });

      if (q.q !== undefined) {
        const needle = q.q.toLowerCase();
        list = list.filter(
          (u) =>
            u.username.toLowerCase().includes(needle) || u.full_name.toLowerCase().includes(needle),
        );
      }
      if (q.role !== undefined) {
        list = list.filter((u) => u.roles.includes(q.role!));
      }
      if (q.station_id !== undefined) {
        list = list.filter((u) => u.station_ids.includes(q.station_id!));
      }
      if (q.locked !== undefined) {
        list = list.filter((u) => u.locked === q.locked);
      }

      list.sort((a, b) => a.id - b.id);
      const total = list.length;
      const offset = (q.page - 1) * q.page_size;
      const items = list.slice(offset, offset + q.page_size);

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/catalog/:group',
    withMockErrorHandling(({ request, params }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }

      const group = typeof params['group'] === 'string' ? params['group'] : '';
      if (!isCatalogGroup(group)) {
        return errorResponse(404, 'NOT_FOUND', 'Catalog group not found');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        listCatalogQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const items = auth.ctx.db.catalogs
        .filter((c) => c.group === group && (parsed.data.include_inactive || c.active))
        .sort((a, b) => (a.sort !== b.sort ? a.sort - b.sort : a.id - b.id));

      return HttpResponse.json(items, { status: 200 });
    }),
  ),
];
