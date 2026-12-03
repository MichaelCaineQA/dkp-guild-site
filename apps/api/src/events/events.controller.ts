import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermission } from '../permissions/permissions.guard';
import { EventsService } from './events.service';

/**
 * Расписание ивентов (issue #8): чтение — всем членам, создание/серии —
 * офицерам+, редактирование — офицерам или РЛ ивента (проверка в сервисе),
 * запуск/завершение — Глава/Админ/РЛ, отмена — также Офицер.
 */
@Controller('events')
@UseGuards(AuthGuard, PermissionsGuard)
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  @RequirePermission('members.view_roster')
  list(@Query() query: Record<string, string>) {
    return this.events.list(query);
  }

  @Get(':id')
  @RequirePermission('members.view_roster')
  getOne(@Param('id') id: string, @Req() req: AuthedRequest) {
    return this.events.getOne(id, req.session!.user!.memberId);
  }

  /**
   * Набор добровольного ивента (#353): самозапись активного участника при
   * открытом наборе до фактического старта ивента.
   */
  @Post(':id/signup')
  @RequirePermission('members.view_roster')
  signup(@Param('id') id: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.signup(id, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Отмена своей записи — до старта даже при закрытом наборе (#353). */
  @Delete(':id/signup')
  @RequirePermission('members.view_roster')
  leave(@Param('id') id: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.leave(id, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Открытие/закрытие набора — организатор и офицеры (#353). */
  @Patch(':id/signup')
  @RequirePermission('members.view_roster')
  setSignupOpen(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.setSignupOpen(id, body, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Ручное добавление участника в набор — организатор и офицеры (#353). */
  @Post(':id/signups')
  @RequirePermission('members.view_roster')
  addSignup(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.addSignup(id, body, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Ручное удаление участника из набора — организатор и офицеры (#353). */
  @Delete(':id/signups/:memberId')
  @RequirePermission('members.view_roster')
  removeSignup(
    @Param('id') id: string,
    @Param('memberId') memberId: string,
    @Req() req: AuthedRequest,
  ) {
    const user = req.session!.user!;
    return this.events.removeSignup(id, memberId, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /**
   * Создание: обязательный ивент — офицерам+ (events.manage), добровольный —
   * любому активному участнику или резервному админу; проверка режима в сервисе.
   */
  @Post()
  @RequirePermission('members.view_roster')
  create(@Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.create(body, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Серия по шаблону: «вт/чт 20:00 × N недель» одним действием. */
  @Post('series')
  @RequirePermission('events.manage')
  createSeries(@Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.createSeries(body, { memberId: user.memberId, isAdmin: user.isAdmin });
  }

  /** Удаление серии целиком — только пока все ивенты запланированы. */
  @Delete('series/:seriesId')
  @RequirePermission('members.view_roster')
  deleteSeries(@Param('seriesId') seriesId: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.deleteSeries(seriesId, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /** Удаление одиночного ивента — только PLANNED, с проверкой ранга/назначения. */
  @Delete(':id')
  @RequirePermission('members.view_roster')
  deleteOne(@Param('id') id: string, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.deleteOne(id, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }

  /**
   * Редактирование: guard проверяет членство; ранг и назначение РЛ —
   * точечная проверка в сервисе (механизм «РЛ ивента», план 2.6).
   */
  @Patch(':id')
  @RequirePermission('members.view_roster')
  update(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.update(
      id,
      body,
      { memberId: user.memberId, isAdmin: user.isAdmin },
      user.rank,
    );
  }

  /** Смена статуса: planned → running → finished / cancelled. */
  @Post(':id/status')
  @RequirePermission('members.view_roster')
  changeStatus(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.events.changeStatus(id, body, {
      memberId: user.memberId,
      isAdmin: user.isAdmin,
      rank: user.rank,
    });
  }
}
