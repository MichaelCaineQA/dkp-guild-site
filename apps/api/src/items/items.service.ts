import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  isCatalogOnlyRarity,
  isTlArchboss,
  itemInputSchema,
  itemRemoveInputSchema,
  itemsQuerySchema,
  itemUpdateInputSchema,
  tlItemStatsSchema,
  type ItemDetail,
  type ItemInput,
  type ItemOption,
  type ItemPage,
  type ItemRow,
  type ItemTargetRole,
} from '@dkp/shared';
import { Prisma } from '@prisma/client';
import type { ZodType } from 'zod';
import type { AuditWriter } from '../members/members.service';
import { serializable } from '../prisma/serializable';

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
interface StoredItem {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  isArchboss: boolean;
  targetRoles: ItemTargetRole[];
  defaultStartPrice: number | null;
  /** Игровые поля из импорта каталога TL (seed-items.ts); у ручных — null. */
  iconPath?: string | null;
  tier?: string | null;
  tlStats?: unknown;
  _count?: { lootDrops: number };
}

/** Поля предмета для форм выбора (issue #389): иконка нужна пикеру аукциона. */
const ITEM_OPTION_SELECT = {
  id: true,
  name: true,
  rarity: true,
  isArchboss: true,
  iconPath: true,
} as const;

interface ItemsWhere {
  name?: { contains: string; mode: 'insensitive' };
  rarity?: string;
  slot?: string | { in: string[] };
  isArchboss?: boolean;
  targetRoles?: { has: ItemTargetRole };
}

interface ItemsTx {
  item: {
    findMany(args: {
      where?: ItemsWhere;
      orderBy: [{ name: 'asc' }, { id: 'asc' }];
      /** Страница справочника; без них — весь список для форм выбора. */
      skip?: number;
      take?: number;
      include?: { _count: { select: { lootDrops: true } } };
      /** Только поля форм выбора — без счётчика лотов. */
      select?: typeof ITEM_OPTION_SELECT;
    }): Promise<StoredItem[]>;
    count(args: { where: ItemsWhere }): Promise<number>;
    findUnique(args: { where: { id: string } }): Promise<StoredItem | null>;
    findFirst(args: { where: { name: string } }): Promise<{ id: string } | null>;
    create(args: { data: Omit<ItemInput, 'lotsCount'> }): Promise<StoredItem>;
    update(args: {
      where: { id: string };
      data: ItemInput;
      include: { _count: { select: { lootDrops: true } } };
    }): Promise<StoredItem>;
    delete(args: { where: { id: string } }): Promise<unknown>;
  };
  lootDrop: {
    count(args: { where: { itemId: string } }): Promise<number>;
  };
  member: {
    count(args: { where: { preferredItemId: string } }): Promise<number>;
    count(args: { where: { preferredArchbossItemId: string } }): Promise<number>;
  };
  auditLog: AuditWriter;
}

export interface ItemsDb extends ItemsTx {
  $transaction<T>(
    work: (tx: ItemsTx) => Promise<T>,
    options: { isolationLevel: 'Serializable' },
  ): Promise<T>;
}

export interface ItemsActor {
  memberId: string | null;
  isAdmin: boolean;
}

/**
 * Справочник предметов (issue #92, план 2.4): название, редкость, слот,
 * рекомендованная стартовая цена и «кому нужна» (мультивыбор). Один предмет
 * выставляется многократно отдельными лотами, поэтому удаление занятого
 * предмета запрещено — история лотов сохраняется.
 */
@Injectable()
export class ItemsService {
  constructor(private readonly db: ItemsDb) {}

  /**
   * Страница справочника (issue #389): по алфавиту, при равных названиях —
   * по id; q — часть названия без учёта регистра. total — число предметов
   * под поиском.
   */
  async list(query: unknown = {}): Promise<ItemPage> {
    const { q, rarity, slot, isArchboss, targetRole, limit, offset } =
      itemsQuerySchema.parse(query);
    const where: ItemsWhere = {
      ...(q && { name: { contains: q, mode: 'insensitive' } }),
      ...(rarity && { rarity }),
      ...(slot && { slot: slot === 'Оружие' ? { in: ['Оружие', 'WEAPON'] } : slot }),
      ...(isArchboss !== undefined && { isArchboss: isArchboss === 'true' }),
      ...(targetRole && { targetRoles: { has: targetRole } }),
    };
    const [items, total] = await Promise.all([
      this.db.item.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: offset,
        take: limit,
        include: { _count: { select: { lootDrops: true } } },
      }),
      this.db.item.count({ where }),
    ]);
    return { entries: items.map((item) => this.toRow(item)), total };
  }

  /**
   * Полный список для форм выбора (лот, дроп, желаемый предмет, фильтр
   * лут-лога): страницы справочника не должны обрезать выбор предмета.
   */
  async options(): Promise<ItemOption[]> {
    const items = await this.db.item.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: ITEM_OPTION_SELECT,
    });
    return items.map((item) => ({
      id: item.id,
      name: item.name,
      rarity: item.rarity,
      isArchboss: item.isArchboss,
      iconPath: item.iconPath ?? null,
    }));
  }

  /**
   * Полная карточка предмета для тултипа: игровые характеристики из
   * импорта каталога TL (tlStats), иконка и тир. Битый tlStats (не бывает
   * у заливки сидом, но возможен в тестах) отдаётся как null.
   */
  async detail(id: string): Promise<ItemDetail> {
    const item = await this.mustExist(this.db, id);
    const parsed = tlItemStatsSchema.safeParse(item.tlStats ?? null);
    return {
      ...this.toRow(item),
      tlStats: parsed.success ? parsed.data : null,
    };
  }

  async create(rawInput: unknown, actor: ItemsActor): Promise<ItemRow> {
    const input = this.parseInput(itemInputSchema, rawInput);
    if (isCatalogOnlyRarity(input.rarity)) {
      throw new BadRequestException('Эта редкость доступна только при импорте каталога');
    }
    await this.ensureNameFree(this.db, input.name, null);
    const created = await this.db.item.create({
      data: { ...input, isArchboss: isTlArchboss(input.slot, input.name, input.rarity) },
    });
    await this.audit(this.db, actor, 'ITEM_CREATE', created.id, `Создан предмет «${input.name}»`);
    return this.toRow(created);
  }

  async update(id: string, rawInput: unknown, actor: ItemsActor): Promise<ItemRow> {
    const { comment, ...input } = this.parseInput(itemUpdateInputSchema, rawInput);
    return serializable(
      this.db,
      async (tx) => {
        const existing = await this.mustExist(tx, id);
        if (input.rarity !== existing.rarity && isCatalogOnlyRarity(input.rarity)) {
          throw new BadRequestException('Эта редкость доступна только при импорте каталога');
        }
        await this.ensureNameFree(tx, input.name, id);
        const updated = await tx.item.update({
          where: { id },
          data: { ...input, isArchboss: isTlArchboss(input.slot, input.name, input.rarity) },
          include: { _count: { select: { lootDrops: true } } },
        });
        await this.audit(
          tx,
          actor,
          'ITEM_UPDATE',
          id,
          `Изменён предмет «${existing.name}» → «${input.name}». Причина: ${comment}`,
        );
        return this.toRow(updated);
      },
      true,
    );
  }

  /**
   * Удаление: только если предмет ни разу не выставлялся лотом. Иначе 409 —
   * история лотов (приёмка issue #92) не должна терять ссылку на предмет.
   * Предпочитаемым поле становится пустым у всех выбравших (SetNull, решение 18).
   */
  async remove(id: string, rawInput: unknown, actor: ItemsActor): Promise<{ ok: true }> {
    const { comment } = this.parseInput(itemRemoveInputSchema, rawInput);
    await serializable(this.db, async (tx) => {
      const existing = await this.mustExist(tx, id);
      const lots = await tx.lootDrop.count({ where: { itemId: id } });
      if (lots > 0) {
        throw new ConflictException(
          `Предмет «${existing.name}» используется в лотах (${lots}) — удаление запрещено`,
        );
      }
      const preferredBy = await tx.member.count({ where: { preferredItemId: id } });
      const preferredArchbossBy = await tx.member.count({ where: { preferredArchbossItemId: id } });
      try {
        await tx.item.delete({ where: { id } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
          throw new ConflictException(`Предмет «${existing.name}» связан с лотом и не удалён`);
        }
        throw error;
      }
      await this.audit(
        tx,
        actor,
        'ITEM_DELETE',
        id,
        `Удалён предмет «${existing.name}»` +
          (preferredBy > 0 ? `; предпочитаемый предмет очищен у ${preferredBy} игрок(ов)` : '') +
          (preferredArchbossBy > 0
            ? `; желаемое архибосс-оружие очищено у ${preferredArchbossBy} игрок(ов)`
            : '') +
          `. Причина: ${comment}`,
      );
    });
    return { ok: true };
  }

  /** Валидация ввода: ошибки схемы — 400 с первым понятным сообщением. */
  private parseInput<T>(schema: ZodType<T>, rawInput: unknown): T {
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Некорректные данные предмета',
      );
    }
    return parsed.data;
  }

  private async mustExist(tx: ItemsTx, id: string): Promise<StoredItem> {
    const found = await tx.item.findUnique({ where: { id } });
    if (!found) {
      throw new NotFoundException('Предмет не найден');
    }
    return found;
  }

  private async ensureNameFree(tx: ItemsTx, name: string, exceptId: string | null): Promise<void> {
    const clash = await tx.item.findFirst({ where: { name } });
    if (clash && clash.id !== exceptId) {
      throw new ConflictException('Предмет с таким названием уже есть');
    }
  }

  private toRow(item: StoredItem): ItemRow {
    return {
      id: item.id,
      name: item.name,
      rarity: item.rarity,
      slot: item.slot,
      isArchboss: item.isArchboss,
      targetRoles: item.targetRoles,
      defaultStartPrice: item.defaultStartPrice,
      lotsCount: item._count?.lootDrops ?? 0,
      iconPath: item.iconPath ?? null,
      tier: item.tier ?? null,
    };
  }

  private async audit(
    tx: ItemsTx,
    actor: ItemsActor,
    action: string,
    entityId: string,
    comment: string,
  ) {
    await tx.auditLog.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType: 'Item',
        entityId,
        comment,
      },
    });
  }
}
