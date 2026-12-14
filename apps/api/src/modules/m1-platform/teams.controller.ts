import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createTeamSchema,
  listTeamsQuerySchema,
  teamCandidatesQuerySchema,
  updateTeamSchema,
  type CreateTeamInput,
  type ListTeamsQuery,
  type TeamCandidateDto,
  type TeamCandidatesQuery,
  type TeamDto,
  type UpdateTeamInput,
} from '@vpm/shared';
import { ApiError } from '../../common/errors.js';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { RequirePermission } from './core/require-permission.js';
import { TeamsService } from './teams.service.js';

@Controller('teams')
export class TeamsController {
  constructor(private readonly teamsService: TeamsService) {}

  @RequirePermission('team.manage')
  @Get('candidates')
  async candidates(
    @Query(new ZodValidationPipe(teamCandidatesQuerySchema)) query: TeamCandidatesQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<TeamCandidateDto[]> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.teamsService.listCandidates(query.station_id, req.user.id);
  }

  @RequirePermission('team.view', 'team.manage')
  @Get()
  async list(
    @Query(new ZodValidationPipe(listTeamsQuerySchema)) query: ListTeamsQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<TeamDto[]> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.teamsService.list(query, req.user.id);
  }

  @RequirePermission('team.manage')
  @Post()
  async create(
    @Body(new ZodValidationPipe(createTeamSchema)) body: CreateTeamInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<TeamDto> {
    return this.teamsService.create(body, callerFrom(req));
  }

  @RequirePermission('team.manage')
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateTeamSchema)) body: UpdateTeamInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<TeamDto> {
    return this.teamsService.update(id, body, callerFrom(req));
  }
}
