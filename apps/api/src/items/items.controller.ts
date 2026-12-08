import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermission } from '../permissions/permissions.guard';
import { ItemsService } from './items.service';

/**
 * Справочник предметов (план 2.4, матрица 2.6): чтение — всем членам гильдии,
 * ведение — Офицеру/Главе/Админу (право items.manage). Каждое изменение —
 * в AuditLog (план 2.9).
 */
@Controller('items')
@UseGuards(AuthGuard, PermissionsGuard)
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  /** ?q=&limit=&offset= — страница справочника с поиском по названию (#389). */
  @Get()
  @RequirePermission('members.view_roster')
  list(@Query() query: Record<string, string>) {
    return this.items.list(query);
  }

  /** Полный список для форм выбора предмета — не режется страницами справочника (#389). */
  @Get('options')
  @RequirePermission('members.view_roster')
  options() {
    return this.items.options();
  }

  /** Карточка предмета для тултипа: иконка, тир и характеристики из импорта. */
  @Get(':id')
  @RequirePermission('members.view_roster')
  detail(@Param('id') id: string) {
    return this.items.detail(id);
  }

  @Post()
  @RequirePermission('items.manage')
  create(@Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.items.create(body, { memberId: user.memberId, isAdmin: user.isAdmin });
  }

  @Put(':id')
  @RequirePermission('items.manage')
  update(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.items.update(id, body, { memberId: user.memberId, isAdmin: user.isAdmin });
  }

  @Delete(':id')
  @RequirePermission('items.manage')
  remove(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const user = req.session!.user!;
    return this.items.remove(id, body, { memberId: user.memberId, isAdmin: user.isAdmin });
  }
}
