import type { TeamCandidateDto, TeamDto } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { ScopeService } from '../../src/modules/m1-platform/core/scope.service.js';
import { auditLog, teams, users } from '../../src/modules/m1-platform/schema.js';
import {
  raceBlockerThenWaiterOnAdvisoryLock,
  raceWithAdvisoryLockBarrier,
} from '../helpers/advisory-race.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

// Every 422 TEAM_MEMBER_OUT_OF_SCOPE branch (teams and users) must use this exact message.
const MEMBER_OUT_OF_SCOPE_MESSAGE =
  'One or more members do not exist or are outside team station scope';

describe(
  'M1 Teams, Candidates, Scope ledTeamIds & User Team Rules (e2e)',
  { timeout: 20_000 },
  () => {
    let testApp: TestApp;
    let scopeService: ScopeService;

    let hnId: number;
    let hn1Id: number;
    let hn1aId: number;
    let hcmId: number;

    let adminUser: LoggedInTestUser;
    let coordHn: LoggedInTestUser;
    let coordHcm: LoggedInTestUser;
    let leadHn1: LoggedInTestUser;
    let leadHn2: LoggedInTestUser;
    let leadHcm: LoggedInTestUser;
    let engHn1: LoggedInTestUser;
    let engHn2: LoggedInTestUser;
    let engHcm: LoggedInTestUser;
    let signerUser: LoggedInTestUser;

    beforeAll(async () => {
      testApp = await createTestApp();
      scopeService = testApp.app.get(ScopeService);
      const server = testApp.app.getHttpServer();

      const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
      const hn1 = await insertTestStation(testApp.db, {
        name: 'HN-1',
        type: 'BRANCH',
        parent_id: hn.id,
      });
      const hn1a = await insertTestStation(testApp.db, {
        name: 'HN-1a',
        type: 'BRANCH',
        parent_id: hn1.id,
      });
      const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });

      hnId = hn.id;
      hn1Id = hn1.id;
      hn1aId = hn1a.id;
      hcmId = hcm.id;

      adminUser = await createAndLoginUser(testApp.db, server, {
        username: 'teams.admin',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
      coordHn = await createAndLoginUser(testApp.db, server, {
        username: 'teams.coord.hn',
        roleCodes: ['COORD'],
        stationIds: [hnId],
      });
      coordHcm = await createAndLoginUser(testApp.db, server, {
        username: 'teams.coord.hcm',
        roleCodes: ['COORD'],
        stationIds: [hcmId],
      });
      leadHn1 = await createAndLoginUser(testApp.db, server, {
        username: 'teams.lead.hn1',
        full_name: 'Lead HN One',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hnId],
      });
      leadHn2 = await createAndLoginUser(testApp.db, server, {
        username: 'teams.lead.hn2',
        full_name: 'Lead HN Two',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hnId],
      });
      leadHcm = await createAndLoginUser(testApp.db, server, {
        username: 'teams.lead.hcm',
        full_name: 'Lead HCM',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hcmId],
      });
      engHn1 = await createAndLoginUser(testApp.db, server, {
        username: 'teams.eng.hn1',
        full_name: 'Engineer HN One',
        roleCodes: ['ENG'],
        stationIds: [hnId],
      });
      engHn2 = await createAndLoginUser(testApp.db, server, {
        username: 'teams.eng.hn2',
        full_name: 'Engineer HN Two',
        roleCodes: ['ENG'],
        stationIds: [hn1Id],
      });
      engHcm = await createAndLoginUser(testApp.db, server, {
        username: 'teams.eng.hcm',
        full_name: 'Engineer HCM',
        roleCodes: ['ENG'],
        stationIds: [hcmId],
      });
      const cust = await insertTestCustomer(testApp.db);
      signerUser = await createAndLoginUser(testApp.db, server, {
        username: 'teams.signer',
        customer_id: cust.id,
        roleCodes: ['CUSTOMER_SIGNER'],
      });
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('enforces D37 lead station inheritance, TEAM_LEAD role check, COORD Q6 lead change, and ScopeService ledTeamIds (including inactive teams)', async () => {
      const server = testApp.app.getHttpServer();

      // Lead with HN creates team at child station HN-1a -> 201 (D37 inheritance)
      const createRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hn1aId,
          name: 'Đội HN-1a A',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(createRes.status).toBe(201);
      const teamA = createRes.body as TeamDto;
      expect(teamA).toMatchObject({
        station_id: hn1aId,
        name: 'Đội HN-1a A',
        lead_user_id: leadHn1.id,
        lead_full_name: 'Lead HN One',
        active: true,
        members: [],
      });
      expect(teamA.created_at).toMatch(/\+07:00$/);

      // Lead with HN creating team at HCM -> 422 TEAM_LEAD_OUT_OF_SCOPE
      const leadOutOfScope = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'Đội HCM sai trưởng nhóm',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(leadOutOfScope.status).toBe(422);
      expect(leadOutOfScope.body).toMatchObject({ code: 'TEAM_LEAD_OUT_OF_SCOPE' });

      // Nonexistent lead -> same 422 TEAM_LEAD_OUT_OF_SCOPE (no user enumeration)
      const nonexistentLead = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'Đội lead không tồn tại',
          lead_user_id: 999_999,
          active: true,
        });
      expect(nonexistentLead.status).toBe(422);
      expect(nonexistentLead.body).toMatchObject({ code: 'TEAM_LEAD_OUT_OF_SCOPE' });

      // Lead without TEAM_LEAD role -> 422 TEAM_LEAD_NOT_ELIGIBLE
      const leadNoRole = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'Đội ENG làm trưởng nhóm',
          lead_user_id: engHn1.id,
          active: true,
        });
      expect(leadNoRole.status).toBe(422);
      expect(leadNoRole.body).toMatchObject({ code: 'TEAM_LEAD_NOT_ELIGIBLE' });

      // Second team (inactive) led by the SAME leadHn1 -> ScopeService.forUser returns both in ledTeamIds (spec 3.2)
      const createInactiveRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Đội HN Ngừng',
          lead_user_id: leadHn1.id,
          active: false,
        });
      expect(createInactiveRes.status).toBe(201);
      const teamInactive = createInactiveRes.body as TeamDto;

      const leadScope = await scopeService.forUser(leadHn1.id);
      expect(leadScope.ledTeamIds).toEqual([teamA.id, teamInactive.id].sort((a, b) => a - b));

      // Also verify ScopeService.forUser populates ledTeamIds when all_stations=true
      const allStationLead = await createAndLoginUser(testApp.db, server, {
        username: 'teams.lead.allstations',
        full_name: 'All Station Lead',
        all_stations: true,
        roleCodes: ['TEAM_LEAD'],
      });
      const allStTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'Đội All-Station Lead',
          lead_user_id: allStationLead.id,
          active: false,
        });
      expect(allStTeamRes.status).toBe(201);
      const allStTeam = allStTeamRes.body as TeamDto;
      const allStScope = await scopeService.forUser(allStationLead.id);
      expect(allStScope).toEqual({
        allStations: true,
        stationIds: [],
        ledTeamIds: [allStTeam.id],
      });

      // Q6: COORD can change lead_user_id of a team in their station scope -> 200
      const changeLeadRes = await request(server)
        .put(`/api/v1/teams/${teamA.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: 'Đội HN-1a A',
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [],
          base_version: teamA.version,
        });
      expect(changeLeadRes.status).toBe(200);
      expect((changeLeadRes.body as TeamDto).lead_user_id).toBe(leadHn2.id);
      expect((changeLeadRes.body as TeamDto).lead_full_name).toBe('Lead HN Two');

      // Restore leadHn1 for subsequent assertions
      const restoreLeadRes = await request(server)
        .put(`/api/v1/teams/${teamA.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: 'Đội HN-1a A',
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [],
          base_version: (changeLeadRes.body as TeamDto).version,
        });
      expect(restoreLeadRes.status).toBe(200);

      // PUT không đổi gì vẫn trả đủ tên trưởng nhóm.
      const unchangedRes = await request(server)
        .put(`/api/v1/teams/${teamA.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: 'Đội HN-1a A',
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [],
          base_version: (restoreLeadRes.body as TeamDto).version,
        });
      expect(unchangedRes.status).toBe(200);
      expect(unchangedRes.body).toMatchObject({
        lead_user_id: leadHn1.id,
        lead_full_name: 'Lead HN One',
        updated_at: (restoreLeadRes.body as TeamDto).updated_at,
      });

      // COORD with scope HCM trying to edit team at HN -> 404 NOT_FOUND, no audit_log written
      const auditsBeforeDenied = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity, 'team'));

      const coordHcmEditHn = await request(server)
        .put(`/api/v1/teams/${teamA.id}`)
        .set('Cookie', coordHcm.cookie)
        .set('X-CSRF-Token', coordHcm.csrfToken)
        .send({
          name: 'Hacked',
          lead_user_id: leadHcm.id,
          active: true,
          member_ids: [],
          base_version: (restoreLeadRes.body as TeamDto).version,
        });
      expect(coordHcmEditHn.status).toBe(404);
      expect(coordHcmEditHn.body).toMatchObject({ code: 'NOT_FOUND' });

      const auditsAfterDenied = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity, 'team'));
      expect(auditsAfterDenied).toHaveLength(auditsBeforeDenied.length);
    });

    it('enforces member scope before active-team conflict, supports inactive-team reassignment, and updates user.team_id on removal', async () => {
      const server = testApp.app.getHttpServer();

      const team1Res = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hn1aId,
          name: 'Member Rule Team 1',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(team1Res.status).toBe(201);
      const team1 = team1Res.body as TeamDto;

      const team2Res = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hn1aId,
          name: 'Member Rule Team 2',
          lead_user_id: leadHn2.id,
          active: true,
        });
      expect(team2Res.status).toBe(201);
      const team2 = team2Res.body as TeamDto;

      // Assign engHn1 to team1 -> 200
      const assignRes = await request(server)
        .put(`/api/v1/teams/${team1.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team1.name,
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [engHn1.id],
          base_version: team1.version,
        });
      expect(assignRes.status).toBe(200);
      expect((assignRes.body as TeamDto).members).toEqual([
        { id: engHn1.id, full_name: engHn1.full_name },
      ]);
      const team1V2 = (assignRes.body as TeamDto).version;

      // Member at HCM -> 422 TEAM_MEMBER_OUT_OF_SCOPE (details.user_ids)
      const outOfScopeMember = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [engHcm.id],
          base_version: team2.version,
        });
      expect(outOfScopeMember.status).toBe(422);
      expect(outOfScopeMember.body).toMatchObject({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [engHcm.id] },
      });

      // Nonexistent user id 99999 -> SAME code 422 TEAM_MEMBER_OUT_OF_SCOPE
      const unknownMember = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [99_999],
          base_version: team2.version,
        });
      expect(unknownMember.status).toBe(422);
      expect(unknownMember.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [99_999] },
      });

      // CUSTOMER_SIGNER -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const signerMember = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [signerUser.id],
          base_version: team2.version,
        });
      expect(signerMember.status).toBe(422);
      expect(signerMember.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [signerUser.id] },
      });

      // Check order: scope MUST be checked BEFORE 409 CONFLICT!
      // engHn1 is in active team1 (would be 409), engHcm is out of scope (422) -> MUST return 422!
      const scopeBeforeConflict = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [engHn1.id, engHcm.id],
          base_version: team2.version,
        });
      expect(scopeBeforeConflict.status).toBe(422);
      expect(scopeBeforeConflict.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [engHcm.id] },
      });

      // engHn1 already in active team1 -> 409 CONFLICT with details.user_id
      const conflictRes = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [engHn1.id],
          base_version: team2.version,
        });
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body).toMatchObject({
        code: 'CONFLICT',
        details: { user_id: engHn1.id },
      });

      // Deactivate team1 -> engHn1 can now be moved into active team2!
      const deactivateTeam1 = await request(server)
        .put(`/api/v1/teams/${team1.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team1.name,
          lead_user_id: leadHn1.id,
          active: false,
          member_ids: [engHn1.id],
          base_version: team1V2,
        });
      expect(deactivateTeam1.status).toBe(200);

      const moveFromInactive = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [engHn1.id],
          base_version: team2.version,
        });
      expect(moveFromInactive.status).toBe(200);

      // Remove engHn1 from team2 -> user.team_id becomes null
      const removeMember = await request(server)
        .put(`/api/v1/teams/${team2.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: team2.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [],
          base_version: (moveFromInactive.body as TeamDto).version,
        });
      expect(removeMember.status).toBe(200);
      expect((removeMember.body as TeamDto).members).toEqual([]);

      const [engRow] = await testApp.db
        .select({ team_id: users.team_id })
        .from(users)
        .where(eq(users.id, engHn1.id))
        .limit(1);
      expect(engRow?.team_id).toBeNull();
    });

    it('filters GET /teams by role/scope (TEAM_LEAD sees only own teams) and GET /teams/candidates by station scope', async () => {
      const server = testApp.app.getHttpServer();

      // Create an HCM team led by leadHcm
      const hcmTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'Đội HCM 1',
          lead_user_id: leadHcm.id,
          active: true,
        });
      expect(hcmTeamRes.status).toBe(201);
      const hcmTeam = hcmTeamRes.body as TeamDto;

      // TEAM_LEAD (leadHn2) GET /teams -> sees ONLY teams led by leadHn2 (or where leadHn2 is a member)
      // Add a fresh TEAM_LEAD who leads 0 teams but is a MEMBER of an HN team to verify member visibility too.
      const memberLead = await createAndLoginUser(testApp.db, server, {
        username: 'teams.lead.memberonly',
        full_name: 'Member-Only Team Lead',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hnId],
      });
      const hostTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Host Team For MemberLead',
          lead_user_id: leadHn2.id,
          active: true,
        });
      expect(hostTeamRes.status).toBe(201);
      const hostTeam = hostTeamRes.body as TeamDto;
      const addMemberLeadRes = await request(server)
        .put(`/api/v1/teams/${hostTeam.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: hostTeam.name,
          lead_user_id: leadHn2.id,
          active: true,
          member_ids: [memberLead.id],
          base_version: hostTeam.version,
        });
      expect(addMemberLeadRes.status).toBe(200);

      const memberLeadList = await request(server)
        .get('/api/v1/teams')
        .set('Cookie', memberLead.cookie);
      expect(memberLeadList.status).toBe(200);
      expect((memberLeadList.body as TeamDto[]).map((t) => t.id)).toEqual([hostTeam.id]);
      // Trưởng nhóm không nằm trong thành viên, tên vẫn được trả.
      expect((memberLeadList.body as TeamDto[])[0]).toMatchObject({
        lead_user_id: leadHn2.id,
        lead_full_name: 'Lead HN Two',
        members: [{ id: memberLead.id, full_name: 'Member-Only Team Lead' }],
      });

      // Trưởng nhóm bị khóa thì nhóm vẫn hiện đủ.
      await testApp.db.update(users).set({ locked: true }).where(eq(users.id, leadHn2.id));
      try {
        const withLockedLead = await request(server)
          .get('/api/v1/teams')
          .set('Cookie', memberLead.cookie);
        expect(withLockedLead.status).toBe(200);
        expect(withLockedLead.body).toEqual(memberLeadList.body);
      } finally {
        await testApp.db.update(users).set({ locked: false }).where(eq(users.id, leadHn2.id));
      }

      // Tên trưởng nhóm chỉ có trong phản hồi, không vào nhật ký của nhóm.
      const teamAudits = await testApp.db
        .select({ field: auditLog.field })
        .from(auditLog)
        .where(eq(auditLog.entity, 'team'));
      expect(teamAudits.some(({ field }) => field === 'lead_user_id')).toBe(true);
      expect(teamAudits.some(({ field }) => field === 'lead_full_name')).toBe(false);

      const leadListRes = await request(server).get('/api/v1/teams').set('Cookie', leadHn2.cookie);
      expect(leadListRes.status).toBe(200);
      const leadTeams = leadListRes.body as TeamDto[];
      expect(leadTeams.length).toBeGreaterThanOrEqual(1);
      for (const t of leadTeams) {
        expect(t.lead_user_id === leadHn2.id || t.members.some((m) => m.id === leadHn2.id)).toBe(
          true,
        );
      }

      // TEAM_LEAD POST /teams -> 403 FORBIDDEN; ENG GET /teams -> 403 FORBIDDEN
      const leadPost = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', leadHn2.cookie)
        .set('X-CSRF-Token', leadHn2.csrfToken)
        .send({
          station_id: hnId,
          name: 'Forbidden',
          lead_user_id: leadHn2.id,
          active: true,
        });
      expect(leadPost.status).toBe(403);
      expect(leadPost.body).toMatchObject({ code: 'FORBIDDEN' });

      const engGet = await request(server).get('/api/v1/teams').set('Cookie', engHn1.cookie);
      expect(engGet.status).toBe(403);
      expect(engGet.body).toMatchObject({ code: 'FORBIDDEN' });

      // COORD HN GET /teams -> sees only HN-subtree teams, NOT HCM team
      const coordListRes = await request(server).get('/api/v1/teams').set('Cookie', coordHn.cookie);
      expect(coordListRes.status).toBe(200);
      const coordTeamIds = (coordListRes.body as TeamDto[]).map((t) => t.id);
      expect(coordTeamIds).not.toContain(hcmTeam.id);

      // COORD HN GET /teams?station_id=<HCM> -> 404
      const coordFilterHcm = await request(server)
        .get(`/api/v1/teams?station_id=${hcmId}`)
        .set('Cookie', coordHn.cookie);
      expect(coordFilterHcm.status).toBe(404);

      // GET /teams/candidates?station_id=<HN-1a>: sees engHn1 (assigned HN) & engHn2 (HN-1), NOT engHcm or signer
      const candRes = await request(server)
        .get(`/api/v1/teams/candidates?station_id=${hn1aId}`)
        .set('Cookie', coordHn.cookie);
      expect(candRes.status).toBe(200);
      const candidates = candRes.body as TeamCandidateDto[];
      const candIds = candidates.map((c) => c.id);
      expect(candIds).toContain(engHn1.id);
      expect(candIds).toContain(engHn2.id);
      expect(candIds).toContain(leadHn1.id);
      expect(candIds).not.toContain(engHcm.id);
      expect(candIds).not.toContain(signerUser.id);

      const eng1Cand = candidates.find((c) => c.id === engHn1.id);
      expect(eng1Cand).toEqual({
        id: engHn1.id,
        username: engHn1.username,
        full_name: engHn1.full_name,
        roles: ['ENG'],
        team_id: null,
      });

      // COORD HN calling candidates with station_id=<HCM> -> 404
      const candOutOfScope = await request(server)
        .get(`/api/v1/teams/candidates?station_id=${hcmId}`)
        .set('Cookie', coordHn.cookie);
      expect(candOutOfScope.status).toBe(404);
      expect(candOutOfScope.body).toMatchObject({ code: 'NOT_FOUND' });

      // TEAM_LEAD calling candidates -> 403
      const candDenied = await request(server)
        .get(`/api/v1/teams/candidates?station_id=${hn1aId}`)
        .set('Cookie', leadHn1.cookie);
      expect(candDenied.status).toBe(403);
    });

    it('enforces team_id, member scope, and team-lead rules in POST/PUT /users', async () => {
      const server = testApp.app.getHttpServer();

      const hnTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hn1aId,
          name: 'Users Hook Team HN',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(hnTeamRes.status).toBe(201);
      const hnTeam = hnTeamRes.body as TeamDto;

      const hcmTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'Users Hook Team HCM',
          lead_user_id: leadHcm.id,
          active: true,
        });
      expect(hcmTeamRes.status).toBe(201);
      const hcmTeam = hcmTeamRes.body as TeamDto;

      // POST /users with valid team_id -> 201
      const createdWithTeam = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'teams.user.created.withteam',
          full_name: 'Created With Team',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: hnTeam.id,
        });
      expect(createdWithTeam.status).toBe(201);
      expect((createdWithTeam.body as { user: { team_id: number | null } }).user.team_id).toBe(
        hnTeam.id,
      );

      // POST /users with team_id outside user's station scope -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const createdBadTeam = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'teams.user.badteam',
          full_name: 'Bad Team',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: hcmTeam.id,
        });
      expect(createdBadTeam.status).toBe(422);
      // Create has no user id yet, so the body carries no details (pinned on purpose).
      expect(createdBadTeam.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
      });

      // PUT /users/{id} assigning engHn2 to hnTeam -> 200
      const assignViaUserPut = await request(server)
        .put(`/api/v1/users/${engHn2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: engHn2.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1Id],
          all_stations: false,
          team_id: hnTeam.id,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engHn2.id),
        });
      expect(assignViaUserPut.status).toBe(200);
      expect((assignViaUserPut.body as { team_id: number | null }).team_id).toBe(hnTeam.id);

      // PUT /users/{id} assigning engHn2 to hcmTeam (outside KTV's scope) -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const assignOutsideScope = await request(server)
        .put(`/api/v1/users/${engHn2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: engHn2.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1Id],
          all_stations: false,
          team_id: hcmTeam.id,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engHn2.id),
        });
      expect(assignOutsideScope.status).toBe(422);
      // Same message as every other out-of-scope member branch (no scope/team probing via message).
      expect(assignOutsideScope.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [engHn2.id] },
      });

      // PUT /users/{id} changing member's station from HN-1 to HCM (omitting team_id keeps existing hnTeam!) -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const shrinkMemberStation = await request(server)
        .put(`/api/v1/users/${engHn2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: engHn2.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hcmId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engHn2.id),
        });
      expect(shrinkMemberStation.status).toBe(422);
      expect(shrinkMemberStation.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [engHn2.id] },
      });

      // PUT /users/{id} removing TEAM_LEAD role from leadHn1 -> 422 TEAM_LEAD_NOT_ELIGIBLE
      const removeLeadRole = await request(server)
        .put(`/api/v1/users/${leadHn1.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: leadHn1.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', leadHn1.id),
        });
      expect(removeLeadRole.status).toBe(422);
      expect(removeLeadRole.body).toMatchObject({ code: 'TEAM_LEAD_NOT_ELIGIBLE' });

      // PUT /users/{id} assigning engHn2 to another active team at HN while still in hnTeam -> 409 CONFLICT
      const hnTeam2Res = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hn1aId,
          name: 'Users Hook Team HN 2',
          lead_user_id: leadHn2.id,
          active: true,
        });
      expect(hnTeam2Res.status).toBe(201);
      const hnTeam2 = hnTeam2Res.body as TeamDto;

      const assignConflictUserPut = await request(server)
        .put(`/api/v1/users/${engHn2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: engHn2.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1Id],
          all_stations: false,
          team_id: hnTeam2.id,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engHn2.id),
        });
      expect(assignConflictUserPut.status).toBe(409);
      expect(assignConflictUserPut.body).toMatchObject({
        code: 'CONFLICT',
        details: { user_id: engHn2.id },
      });

      // PUT /users/{id} removing station HN from leadHn1 (replacing with HCM) -> 422 TEAM_LEAD_OUT_OF_SCOPE with details.team_ids
      const removeLeadStation = await request(server)
        .put(`/api/v1/users/${leadHn1.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: leadHn1.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['TEAM_LEAD'],
          station_ids: [hcmId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', leadHn1.id),
        });
      expect(removeLeadStation.status).toBe(422);
      expect(removeLeadStation.body).toMatchObject({
        code: 'TEAM_LEAD_OUT_OF_SCOPE',
      });
      const leadOutBody = removeLeadStation.body as { details?: { team_ids?: number[] } };
      expect(leadOutBody.details?.team_ids).toContain(hnTeam.id);

      // PUT /users/{id} with team_id: null clears engHn2's team membership
      const clearTeamViaUserPut = await request(server)
        .put(`/api/v1/users/${engHn2.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: engHn2.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1Id],
          all_stations: false,
          team_id: null,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engHn2.id),
        });
      expect(clearTeamViaUserPut.status).toBe(200);
      expect((clearTeamViaUserPut.body as { team_id: number | null }).team_id).toBeNull();
    });

    it('serializes concurrent PUT /teams adding the same member to two active teams (exactly one 200, one 409 CONFLICT)', async () => {
      const server = testApp.app.getHttpServer();

      const raceEng = await createAndLoginUser(testApp.db, server, {
        username: 'teams.race.member',
        full_name: 'Race Member',
        roleCodes: ['ENG'],
        stationIds: [hnId],
      });

      const t1Res = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Race Team 1',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(t1Res.status).toBe(201);
      const t1 = t1Res.body as TeamDto;

      const t2Res = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Race Team 2',
          lead_user_id: leadHn2.id,
          active: true,
        });
      expect(t2Res.status).toBe(201);
      const t2 = t2Res.body as TeamDto;

      const [res1, res2] = await raceWithAdvisoryLockBarrier(
        {
          db: testApp.db,
          lockKey: ADVISORY_LOCKS.RBAC_ADMIN,
          checkSqlMarker: 'team_member_active_conflict',
        },
        () =>
          request(server)
            .put(`/api/v1/teams/${t1.id}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              name: t1.name,
              lead_user_id: leadHn1.id,
              active: true,
              member_ids: [raceEng.id],
              base_version: t1.version,
            }),
        () =>
          request(server)
            .put(`/api/v1/teams/${t2.id}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              name: t2.name,
              lead_user_id: leadHn2.id,
              active: true,
              member_ids: [raceEng.id],
              base_version: t2.version,
            }),
      );

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const loser = res1.status === 409 ? res1 : res2;
      expect(loser.body).toMatchObject({
        code: 'CONFLICT',
        details: { user_id: raceEng.id },
      });

      const winnerId = res1.status === 200 ? t1.id : t2.id;
      const [memberRow] = await testApp.db
        .select({ team_id: users.team_id })
        .from(users)
        .where(eq(users.id, raceEng.id))
        .limit(1);
      expect(memberRow?.team_id).toBe(winnerId);
    });

    it('re-verifies team lead eligibility and caller scope inside the transaction after waiting on RBAC_ADMIN', async () => {
      const server = testApp.app.getHttpServer();

      const tempLead = await createAndLoginUser(testApp.db, server, {
        username: 'teams.race.reverify.lead',
        full_name: 'Temp Lead',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hnId],
      });

      const teamsBefore = await testApp.db.select().from(teams).orderBy(asc(teams.id));

      // Blocker removes TEAM_LEAD role from tempLead while COORD's POST /teams waits on RBAC_ADMIN -> 422 TEAM_LEAD_NOT_ELIGIBLE
      const tempLeadVersion = await versionOf(testApp.db, 'user', tempLead.id);
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        {
          db: testApp.db,
          lockKey: ADVISORY_LOCKS.RBAC_ADMIN,
        },
        () =>
          request(server)
            .put(`/api/v1/users/${tempLead.id}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              full_name: tempLead.full_name,
              email: null,
              phone: null,
              locale: 'vi',
              role_codes: ['ENG'],
              station_ids: [hnId],
              all_stations: false,
              locked: false,
              base_version: tempLeadVersion,
            }),
        () =>
          request(server)
            .post('/api/v1/teams')
            .set('Cookie', coordHn.cookie)
            .set('X-CSRF-Token', coordHn.csrfToken)
            .send({
              station_id: hnId,
              name: 'Should Not Be Created',
              lead_user_id: tempLead.id,
              active: true,
            }),
      );

      expect(blockerResult.status).toBe(200);
      expect(waiterResult.status).toBe(422);
      expect(waiterResult.body).toMatchObject({ code: 'TEAM_LEAD_NOT_ELIGIBLE' });

      const teamsAfter = await testApp.db.select().from(teams).orderBy(asc(teams.id));
      expect(teamsAfter).toHaveLength(teamsBefore.length);

      // Blocker moves a COORD from HN to HCM while their PUT /teams/{hnTeam} waits on RBAC_ADMIN -> 404 NOT_FOUND
      const tempCoord = await createAndLoginUser(testApp.db, server, {
        username: 'teams.race.reverify.coord',
        full_name: 'Temp Coord',
        roleCodes: ['COORD'],
        stationIds: [hnId],
      });
      const reverifyTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Before Reverify Edit',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(reverifyTeamRes.status).toBe(201);
      const reverifyTeam = reverifyTeamRes.body as TeamDto;

      const tempCoordVersion = await versionOf(testApp.db, 'user', tempCoord.id);
      const scopeRace = await raceBlockerThenWaiterOnAdvisoryLock(
        {
          db: testApp.db,
          lockKey: ADVISORY_LOCKS.RBAC_ADMIN,
        },
        () =>
          request(server)
            .put(`/api/v1/users/${tempCoord.id}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              full_name: tempCoord.full_name,
              email: null,
              phone: null,
              locale: 'vi',
              role_codes: ['COORD'],
              station_ids: [hcmId],
              all_stations: false,
              locked: false,
              base_version: tempCoordVersion,
            }),
        () =>
          request(server)
            .put(`/api/v1/teams/${reverifyTeam.id}`)
            .set('Cookie', tempCoord.cookie)
            .set('X-CSRF-Token', tempCoord.csrfToken)
            .send({
              name: 'Should Fail Scope Reverify',
              lead_user_id: leadHn1.id,
              active: true,
              member_ids: [],
              base_version: reverifyTeam.version,
            }),
      );

      expect(scopeRace.blockerResult.status).toBe(200);
      expect(scopeRace.waiterResult.status).toBe(404);
      expect(scopeRace.waiterResult.body).toMatchObject({ code: 'NOT_FOUND' });

      const [unchangedTeam] = await testApp.db
        .select({ name: teams.name })
        .from(teams)
        .where(eq(teams.id, reverifyTeam.id))
        .limit(1);
      expect(unchangedTeam?.name).toBe('Before Reverify Edit');
    });

    it('returns identical 422 TEAM_LEAD_OUT_OF_SCOPE body for nonexistent, HCM-only, and signer leads and never locks out-of-scope users FOR UPDATE (A1)', async () => {
      const server = testApp.app.getHttpServer();

      const targetTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'A1 Team',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(targetTeamRes.status).toBe(201);
      const a1Team = targetTeamRes.body as TeamDto;

      // POST /teams: nonexistent (99999), HCM-only TEAM_LEAD, HCM-only ENG, and CUSTOMER_SIGNER
      // must return byte-for-byte identical status, code, message, and details.
      const postNonexistent = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'A1 Probe 1',
          lead_user_id: 99_999,
          active: true,
        });
      const postHcmLead = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'A1 Probe 2',
          lead_user_id: leadHcm.id,
          active: true,
        });
      const postHcmEng = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'A1 Probe 3',
          lead_user_id: engHcm.id,
          active: true,
        });
      const postSigner = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          station_id: hnId,
          name: 'A1 Probe 4',
          lead_user_id: signerUser.id,
          active: true,
        });

      expect(postNonexistent.status).toBe(422);
      expect(postHcmLead.status).toBe(422);
      expect(postHcmEng.status).toBe(422);
      expect(postSigner.status).toBe(422);
      expect(postHcmLead.body).toEqual(postNonexistent.body);
      expect(postHcmEng.body).toEqual(postNonexistent.body);
      expect(postSigner.body).toEqual(postNonexistent.body);
      expect(postNonexistent.body).toEqual({
        code: 'TEAM_LEAD_OUT_OF_SCOPE',
        message: 'Team lead does not exist or is outside team station scope',
      });

      // PUT /teams/{id}: identical response body for nonexistent vs HCM-only lead
      const putNonexistent = await request(server)
        .put(`/api/v1/teams/${a1Team.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: a1Team.name,
          lead_user_id: 99_999,
          active: true,
          member_ids: [],
          base_version: a1Team.version,
        });
      const putHcmLead = await request(server)
        .put(`/api/v1/teams/${a1Team.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: a1Team.name,
          lead_user_id: leadHcm.id,
          active: true,
          member_ids: [],
          base_version: a1Team.version,
        });
      expect(putNonexistent.status).toBe(422);
      expect(putHcmLead.status).toBe(422);
      expect(putHcmLead.body).toEqual(putNonexistent.body);
      expect(putNonexistent.body).toEqual(postNonexistent.body);

      // On real Postgres, holding FOR UPDATE on out-of-scope user engHcm must NOT block
      // COORD HN's rejected POST/PUT /teams requests (out-of-scope users are never locked).
      if (process.env['TEST_DATABASE_URL']) {
        const locked = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const holdTx = testApp.db.transaction(async (tx) => {
          await tx.select().from(users).where(eq(users.id, engHcm.id)).for('update');
          locked.resolve();
          await release.promise;
        });
        await locked.promise;

        try {
          const fastPost = await request(server)
            .post('/api/v1/teams')
            .set('Cookie', coordHn.cookie)
            .set('X-CSRF-Token', coordHn.csrfToken)
            .send({
              station_id: hnId,
              name: 'No Lock Wait Lead',
              lead_user_id: engHcm.id,
              active: true,
            });
          expect(fastPost.status).toBe(422);
          expect(fastPost.body).toEqual(postNonexistent.body);

          const fastPut = await request(server)
            .put(`/api/v1/teams/${a1Team.id}`)
            .set('Cookie', coordHn.cookie)
            .set('X-CSRF-Token', coordHn.csrfToken)
            .send({
              name: a1Team.name,
              lead_user_id: leadHn1.id,
              active: true,
              member_ids: [engHcm.id],
              base_version: a1Team.version,
            });
          expect(fastPut.status).toBe(422);
          expect(fastPut.body).toEqual({
            code: 'TEAM_MEMBER_OUT_OF_SCOPE',
            message: MEMBER_OUT_OF_SCOPE_MESSAGE,
            details: { user_ids: [engHcm.id] },
          });
        } finally {
          release.resolve();
          await holdTx;
        }
      }
    });

    it('blocks cross-scope team stealing in PUT /teams and POST/PUT /users, hides out-of-scope team_id in candidates (A2)', async () => {
      const server = testApp.app.getHttpServer();

      // KTV with BOTH HN and HCM stations
      const dualEng = await createAndLoginUser(testApp.db, server, {
        username: 'teams.a2.dual.eng',
        full_name: 'Dual Station Engineer',
        roleCodes: ['ENG'],
        stationIds: [hnId, hcmId],
      });

      const hcmTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'A2 HCM Team',
          lead_user_id: leadHcm.id,
          active: true,
        });
      expect(hcmTeamRes.status).toBe(201);
      const hcmTeam = hcmTeamRes.body as TeamDto;

      const hnTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'A2 HN Team',
          lead_user_id: leadHn1.id,
          active: true,
        });
      expect(hnTeamRes.status).toBe(201);
      const hnTeam = hnTeamRes.body as TeamDto;

      // Assign dualEng to active hcmTeam
      const assignHcm = await request(server)
        .put(`/api/v1/teams/${hcmTeam.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: hcmTeam.name,
          lead_user_id: leadHcm.id,
          active: true,
          member_ids: [dualEng.id],
          base_version: hcmTeam.version,
        });
      expect(assignHcm.status).toBe(200);
      const hcmTeamV2 = (assignHcm.body as TeamDto).version;

      // GET /teams/candidates for COORD HN: dualEng appears with team_id = null (hcmTeam is out of scope)
      const coordCands = await request(server)
        .get(`/api/v1/teams/candidates?station_id=${hnId}`)
        .set('Cookie', coordHn.cookie);
      expect(coordCands.status).toBe(200);
      const dualForCoord = (coordCands.body as TeamCandidateDto[]).find((c) => c.id === dualEng.id);
      expect(dualForCoord).toEqual({
        id: dualEng.id,
        username: dualEng.username,
        full_name: dualEng.full_name,
        roles: ['ENG'],
        team_id: null,
      });

      // ADMIN sees actual team_id in candidates
      const adminCands = await request(server)
        .get(`/api/v1/teams/candidates?station_id=${hnId}`)
        .set('Cookie', adminUser.cookie);
      expect(adminCands.status).toBe(200);
      const dualForAdmin = (adminCands.body as TeamCandidateDto[]).find((c) => c.id === dualEng.id);
      expect(dualForAdmin?.team_id).toBe(hcmTeam.id);

      // Case 1: hcmTeam is ACTIVE -> COORD HN trying to add dualEng to hnTeam -> 422 TEAM_MEMBER_OUT_OF_SCOPE (NOT 409)
      const auditsBeforeActive = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
      const coordStealActive = await request(server)
        .put(`/api/v1/teams/${hnTeam.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: hnTeam.name,
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [dualEng.id],
          base_version: hnTeam.version,
        });
      expect(coordStealActive.status).toBe(422);
      expect(coordStealActive.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [dualEng.id] },
      });

      const [dualAfterActive] = await testApp.db
        .select({ team_id: users.team_id })
        .from(users)
        .where(eq(users.id, dualEng.id))
        .limit(1);
      expect(dualAfterActive?.team_id).toBe(hcmTeam.id);
      const auditsAfterActive = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
      expect(auditsAfterActive).toEqual(auditsBeforeActive);

      // Case 2: Deactivate hcmTeam -> COORD HN STILL gets identical 422 TEAM_MEMBER_OUT_OF_SCOPE (no state leak)
      const deactivateHcm = await request(server)
        .put(`/api/v1/teams/${hcmTeam.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: hcmTeam.name,
          lead_user_id: leadHcm.id,
          active: false,
          member_ids: [dualEng.id],
          base_version: hcmTeamV2,
        });
      expect(deactivateHcm.status).toBe(200);

      const auditsBeforeInactive = await testApp.db
        .select()
        .from(auditLog)
        .orderBy(asc(auditLog.id));
      const coordStealInactive = await request(server)
        .put(`/api/v1/teams/${hnTeam.id}`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({
          name: hnTeam.name,
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [dualEng.id],
          base_version: hnTeam.version,
        });
      expect(coordStealInactive.status).toBe(422);
      expect(coordStealInactive.body).toEqual(coordStealActive.body);

      const [dualAfterInactive] = await testApp.db
        .select({ team_id: users.team_id })
        .from(users)
        .where(eq(users.id, dualEng.id))
        .limit(1);
      expect(dualAfterInactive?.team_id).toBe(hcmTeam.id);
      const auditsAfterInactive = await testApp.db
        .select()
        .from(auditLog)
        .orderBy(asc(auditLog.id));
      expect(auditsAfterInactive).toEqual(auditsBeforeInactive);

      // ADMIN CAN move dualEng from inactive hcmTeam to hnTeam -> 200
      const adminMoveFromInactive = await request(server)
        .put(`/api/v1/teams/${hnTeam.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: hnTeam.name,
          lead_user_id: leadHn1.id,
          active: true,
          member_ids: [dualEng.id],
          base_version: hnTeam.version,
        });
      expect(adminMoveFromInactive.status).toBe(200);
      expect((adminMoveFromInactive.body as TeamDto).members.map((m) => m.id)).toContain(
        dualEng.id,
      );

      // POST/PUT /users rules with a station-scoped user.manage caller (HN only)
      const hnMgrRoleRes = await request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'A2_HN_USER_MGR',
          name_vi: 'Quản lý người dùng HN',
          name_en: 'HN User Manager',
          permissions: ['user.manage'],
        });
      expect(hnMgrRoleRes.status).toBe(201);

      const hnUserMgr = await createAndLoginUser(testApp.db, server, {
        username: 'teams.a2.hn.usermgr',
        roleCodes: ['A2_HN_USER_MGR'],
        stationIds: [hnId],
      });

      const hnOnlyEng = await createAndLoginUser(testApp.db, server, {
        username: 'teams.a2.hn.only.eng',
        full_name: 'HN Only Eng',
        roleCodes: ['ENG'],
        stationIds: [hnId],
      });

      // POST /users with team_id outside caller scope -> 404 NOT_FOUND
      const postOutScopeTeam = await request(server)
        .post('/api/v1/users')
        .set('Cookie', hnUserMgr.cookie)
        .set('X-CSRF-Token', hnUserMgr.csrfToken)
        .send({
          username: 'teams.a2.post.outscope',
          full_name: 'Out Scope Team User',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: hcmTeam.id,
        });
      expect(postOutScopeTeam.status).toBe(404);
      expect(postOutScopeTeam.body).toMatchObject({ code: 'NOT_FOUND' });

      // PUT /users with team_id outside caller scope -> 404 NOT_FOUND (NOT 422)
      const putOutScopeTeam = await request(server)
        .put(`/api/v1/users/${hnOnlyEng.id}`)
        .set('Cookie', hnUserMgr.cookie)
        .set('X-CSRF-Token', hnUserMgr.csrfToken)
        .send({
          full_name: hnOnlyEng.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: hcmTeam.id,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', hnOnlyEng.id),
        });
      expect(putOutScopeTeam.status).toBe(404);
      expect(putOutScopeTeam.body).toMatchObject({ code: 'NOT_FOUND' });

      // Simulate user currently attached to out-of-scope team hcmTeam (e.g. station changed earlier)
      await testApp.db.update(users).set({ team_id: hcmTeam.id }).where(eq(users.id, hnOnlyEng.id));

      const auditsBeforeDetach = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));

      // PUT /users with team_id: null trying to detach from out-of-scope team -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const detachOutScope = await request(server)
        .put(`/api/v1/users/${hnOnlyEng.id}`)
        .set('Cookie', hnUserMgr.cookie)
        .set('X-CSRF-Token', hnUserMgr.csrfToken)
        .send({
          full_name: hnOnlyEng.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: null,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', hnOnlyEng.id),
        });
      expect(detachOutScope.status).toBe(422);
      expect(detachOutScope.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [hnOnlyEng.id] },
      });

      // PUT /users with team_id: hnTeam.id trying to steal from out-of-scope team -> 422 TEAM_MEMBER_OUT_OF_SCOPE
      const stealViaUserPut = await request(server)
        .put(`/api/v1/users/${hnOnlyEng.id}`)
        .set('Cookie', hnUserMgr.cookie)
        .set('X-CSRF-Token', hnUserMgr.csrfToken)
        .send({
          full_name: hnOnlyEng.full_name,
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: hnTeam.id,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', hnOnlyEng.id),
        });
      expect(stealViaUserPut.status).toBe(422);
      expect(stealViaUserPut.body).toEqual({
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
        message: MEMBER_OUT_OF_SCOPE_MESSAGE,
        details: { user_ids: [hnOnlyEng.id] },
      });

      const [stillInHcm] = await testApp.db
        .select({ team_id: users.team_id })
        .from(users)
        .where(eq(users.id, hnOnlyEng.id))
        .limit(1);
      expect(stillInHcm?.team_id).toBe(hcmTeam.id);

      const auditsAfterDetach = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
      expect(auditsAfterDetach).toEqual(auditsBeforeDetach);

      // Clean up
      await testApp.db.update(users).set({ team_id: null }).where(eq(users.id, hnOnlyEng.id));
    });
  },
);
