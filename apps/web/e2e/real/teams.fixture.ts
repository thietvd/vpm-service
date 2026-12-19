import type { APIResponse } from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import type { CreateStationInput, StationDto } from '@vpm/shared';
import { expect, type ApiCallOptions, type RealSession } from './fixture';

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
  return (await res.json()) as StationDto;
}

export async function listStationsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<StationDto[]> {
  const res = await apiCall(session, 'GET', '/stations');
  expect(res.status(), 'GET /stations should return 200').toBe(200);
  return (await res.json()) as StationDto[];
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

// Task 7B (AD-06 teams fixture helpers) will be appended below.
