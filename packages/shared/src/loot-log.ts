import { z } from 'zod';
import type { LotStatus } from './auction';

/**
 * Лут-лог (issue #99, план 2.4/2.9/6): публичная история полученного лута —
 * кто что взял и за сколько. Источник строк — только фактические выдачи
 * (LootAward): отменённые лоты и лоты без выдачи в лут-логе не представлены.
 * Стоимость строки — фактическое списание из append-only журнала ДКП;
 * исправление (смена победителя) не переписывает журнал — возврат и новое
 * списание добавляются новыми записями.
 */

/** Фильтры лут-лога: игрок / событие / предмет + пагинация (план 2.4). */
export const lootLogQuerySchema = z.object({
  memberId: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
  itemId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type LootLogQuery = z.infer<typeof lootLogQuerySchema>;

/** Страница лут-лога с общим числом выдач под фильтром. */
export interface LootLogPage {
  entries: LootLogRow[];
  total: number;
}

/** Когда предмет фактически передан получателю; null — ожидает выдачи либо выдан до появления отметки (#388). */
export interface LootHandoffFields {
  /** Статус лота: PENDING_HANDOFF — победитель определён, предмет ещё не передан. */
  lotStatus: LotStatus;
  handedOffAt: string | null;
}

/** Предмет ещё не передан получателю — лот в ожидании выдачи (#388). */
export function isLootAwaitingHandoff(row: Pick<LootHandoffFields, 'lotStatus'>): boolean {
  return row.lotStatus === 'PENDING_HANDOFF';
}

/**
 * Момент для колонки «Когда» (#388): подтверждённая передача — временем
 * подтверждения; ожидающая выдачи и исторические записи — временем записи
 * выдачи (у выданных до появления отметки время передачи неизвестно
 * и не выдумывается).
 */
export function lootHandoffAt(
  row: Pick<LootHandoffFields, 'handedOffAt'> & {
    createdAt: string;
  },
): string {
  return row.handedOffAt ?? row.createdAt;
}

/** Строка лут-лога: предмет, получатель, событие, фактическая стоимость. */
export interface LootLogRow extends LootHandoffFields {
  awardId: string;
  lotId: string;
  itemName: string;
  rarity: string | null;
  winnerId: string;
  winnerName: string;
  /** Фактическое списание из журнала ДКП (0 — ручная выдача без списания). */
  finalPrice: number;
  /** Применённая наценка «чужому» классу, % (0 — «родной» или вручную). */
  markupPct: number;
  /** Применённая скидка за предпочитаемый предмет, % (0 — не предпочитался). */
  discountPct: number;
  /** Ивент лота; null — лот вне ивента, «хранилище гильдии» (#137). */
  eventId: string | null;
  eventName: string | null;
  eventStartsAt: string | null;
  createdAt: string;
}

/** Полученный лут в профиле игрока (план 2.5): без получателя — он владелец. */
export interface ProfileLootRow extends LootHandoffFields {
  awardId: string;
  lotId: string;
  itemName: string;
  rarity: string | null;
  finalPrice: number;
  markupPct: number;
  /** Применённая скидка за предпочитаемый предмет, % (0 — не предпочитался). */
  discountPct: number;
  /** Ивент лота; null — лот вне ивента, «хранилище гильдии» (#137). */
  eventId: string | null;
  eventName: string | null;
  eventStartsAt: string | null;
  createdAt: string;
}

/** Сколько записей полученного лута отдаёт профиль (свежие сверху). */
export const PROFILE_LOOT_LIMIT = 50;
