import { randomBytes } from 'node:crypto';
import type { APIResponse, Browser, BrowserContext } from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import type {
  CreateStationInput,
  CreateTeamInput,
  CreateUserInput,
  CreateUserResponse,
  LoginInput,
  MeDto,
  StationDto,
  TeamDto,
  UpdateTeamInput,
  UserDto,
} from '@vpm/shared';
import { expect, readJson, WEB_ORIGIN, type ApiCallOptions, type RealSession } from './fixture';

export type ApiCallFn = (
  session: RealSession,
  method: HttpMethod,
  path: string,
  options?: ApiCallOptions,
) => Promise<APIResponse>;

export async function createStationViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  input: CreateStationInput,
): Promise<StationDto> {
  const res = await apiCall(session, 'POST', '/stations', { data: input });
  expect(res.status(), 'POST /stations should return 201').toBe(201);
  return readJson<StationDto>(res, 'POST /stations');
}

export async function listStationsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<StationDto[]> {
  const res = await apiCall(session, 'GET', '/stations');
  expect(res.status(), 'GET /stations should return 200').toBe(200);
  return readJson<StationDto[]>(res, 'GET /stations');
}

export interface FourLevelStationTree {
  level1: StationDto;
  level2: StationDto;
  level3: StationDto;
  level4: StationDto;
  otherRoot: StationDto;
  otherChild: StationDto;
}

export async function createFourLevelStationTree(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  suffix: string,
): Promise<FourLevelStationTree> {
  const level1 = await createStationViaApi(apiCall, adminSession, {
    parent_id: null,
    name: `Tầng 1 Tổng ${suffix}`,
    type: 'OPT',
    province: 'Hà Nội',
    city: 'Hà Nội',
    active: true,
  });
  const level2 = await createStationViaApi(apiCall, adminSession, {
    parent_id: level1.id,
    name: `Tầng 2 Miền Bắc ${suffix}`,
    type: 'OPT',
    province: 'Hà Nội',
    city: 'Cầu Giấy',
    active: true,
  });
  const level3 = await createStationViaApi(apiCall, adminSession, {
    parent_id: level2.id,
    name: `Tầng 3 Hà Nội ${suffix}`,
    type: 'BRANCH',
    province: 'Hà Nội',
    city: 'Đống Đa',
    active: true,
  });
  const level4 = await createStationViaApi(apiCall, adminSession, {
    parent_id: level3.id,
    name: `Tầng 4 Điểm Phục Vụ ${suffix}`,
    type: 'BRANCH',
    province: 'Hà Nội',
    city: 'Hoàn Kiếm',
    active: true,
  });
  const otherRoot = await createStationViaApi(apiCall, adminSession, {
    parent_id: null,
    name: `Nhánh Ngoài Miền Nam ${suffix}`,
    type: 'OPT',
    province: 'TP.HCM',
    city: 'Quận 1',
    active: true,
  });
  const otherChild = await createStationViaApi(apiCall, adminSession, {
    parent_id: otherRoot.id,
    name: `Nhánh Ngoài Con ${suffix}`,
    type: 'BRANCH',
    province: 'TP.HCM',
    city: 'Quận 3',
    active: true,
  });

  return { level1, level2, level3, level4, otherRoot, otherChild };
}

export type LoginSessionFn = (
  context: BrowserContext,
  input: LoginInput,
  clientType?: 'WEB' | 'APP',
) => Promise<RealSession>;

export type CreateTestUserInput = Pick<
  CreateUserInput,
  'username' | 'full_name' | 'role_codes' | 'station_ids' | 'all_stations'
> &
  Partial<
    Omit<CreateUserInput, 'username' | 'full_name' | 'role_codes' | 'station_ids' | 'all_stations'>
  >;

export async function createUserViaApi(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  input: CreateTestUserInput,
): Promise<CreateUserResponse> {
  const payload: CreateUserInput = {
    email: null,
    phone: null,
    locale: 'vi',
    customer_id: null,
    ...input,
  };
  const res = await apiCall(adminSession, 'POST', '/users', { data: payload });
  expect(res.status(), 'POST /users should return 201').toBe(201);
  return readJson<CreateUserResponse>(res, 'POST /users');
}

export async function createAndLoginRoleUser(
  browser: Browser,
  apiCall: ApiCallFn,
  loginSession: LoginSessionFn,
  adminSession: RealSession,
  input: CreateTestUserInput,
): Promise<{ session: RealSession; user: UserDto; close: () => Promise<void> }> {
  const created = await createUserViaApi(apiCall, adminSession, input);
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const initial = await loginSession(context, {
      username: created.user.username,
      password: created.temp_password,
    });
    const nextPassword = `VpmUser!${randomBytes(10).toString('hex')}`;
    const changeRes = await apiCall(initial, 'POST', '/auth/password', {
      data: {
        current_password: created.temp_password,
        new_password: nextPassword,
      },
    });
    expect(changeRes.status(), 'POST /auth/password should return 204').toBe(204);

    const meRes = await apiCall(initial, 'GET', '/me');
    expect(meRes.status(), 'GET /me should return 200 after password change').toBe(200);
    const me = await readJson<MeDto>(meRes, 'GET /me');
    expect(me.must_change_password).toBe(false);

    return {
      session: { context, me },
      user: created.user,
      close: () => context.close(),
    };
  } catch (err) {
    await context.close();
    throw err;
  }
}

export async function listTeamsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  stationId?: number,
): Promise<TeamDto[]> {
  const path = stationId !== undefined ? `/teams?station_id=${stationId}` : '/teams';
  const res = await apiCall(session, 'GET', path);
  expect(res.status(), 'GET /teams should return 200').toBe(200);
  return readJson<TeamDto[]>(res, 'GET /teams');
}

export async function createTeamViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  input: CreateTeamInput,
): Promise<TeamDto> {
  const res = await apiCall(session, 'POST', '/teams', { data: input });
  expect(res.status(), 'POST /teams should return 201').toBe(201);
  return readJson<TeamDto>(res, 'POST /teams');
}

export async function updateTeamViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
  input: UpdateTeamInput,
): Promise<TeamDto> {
  const res = await apiCall(session, 'PUT', `/teams/${id}`, { data: input });
  expect(res.status(), 'PUT /teams/:id should return 200').toBe(200);
  return readJson<TeamDto>(res, 'PUT /teams/:id');
}
