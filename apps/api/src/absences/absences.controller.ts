import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermission } from '../permissions/permissions.guard';
import { AbsencesService } from './absences.service';

/**
 * Отсутствия (issue #11): свои заявки — всем членам, список всех —
 * Главе/Админу; «Увидел» — absence.see. Настройки читаются на запрос.
 */
@Controller('absences')
@UseGuards(AuthGuard, PermissionsGuard)
export class AbsencesController {
  constructor(private readonly absences: AbsencesService) {}

  /** Свои заявки — страницей (?limit=&offset=, #389). */
  @Get('mine')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('members.view_roster')
  mine(@Query() query: Record<string, string>, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.absences.list(user.memberId, undefined, query);
  }

  /** Все активные заявки — Главе и Админу. */
  @Get('candidates')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('members.view_roster')
  candidates(@Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.absences.candidates({
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Все активные заявки, видимые действующему, — страницей (?limit=&offset=, #389). */
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('members.view_roster')
  list(@Query() query: Record<string, string>, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.absences.list(
      undefined,
      {
        memberId: user.memberId,
        isAdmin: user.isAdmin,
        rank: user.rank,
      },
      query,
    );
  }

  /** Отсутствующие по конкретному ивенту (для карточки/проведения). */
  @Get('for-event')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('members.view_roster')
  forEvent(
    @Req() req: AuthedRequest,
    @Query('startsAt') startsAt?: string,
    @Query('eventId') eventId?: string,
    @Query('endsAt') endsAt?: string,
  ) {
    const date = startsAt ? new Date(startsAt) : new Date();
    const user = req.session!.user!;
    const actor = { memberId: user.memberId, isAdmin: user.isAdmin, rank: user.rank };
    if (eventId) return this.absences.forEventId(eventId, actor);
    return this.absences.forEvent(date, undefined, actor, endsAt ? new Date(endsAt) : undefined);
  }

  @Post()
  @RequirePermission('members.view_roster')
  create(@Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    const actor = { memberId: user.memberId!, isAdmin: user.isAdmin, rank: user.rank };
    return this.absences.create(user.memberId!, body, actor);
  }

  @Delete(':id')
  @RequirePermission('members.view_roster')
  cancel(@Param('id') id: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    const actor = { memberId: user.memberId!, isAdmin: user.isAdmin, rank: user.rank };
    return this.absences.cancel(id, actor);
  }

  /** Отметка «Увидел» — Главе/Админу; лидеры групп — этап 3. */
  @Post(':id/seen')
  @RequirePermission('members.view_roster')
  markSeen(@Param('id') id: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    const actor = { memberId: user.memberId, isAdmin: user.isAdmin, rank: user.rank };
    return this.absences.markSeen(id, actor);
  }
}
