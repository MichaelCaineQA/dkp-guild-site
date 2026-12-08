import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { type EventSeries, type Prisma } from '@prisma/client';
import { createEventSeriesSchema, generateSeriesEvents } from '@dkp/shared';
import { PrismaService } from '../prisma/prisma.service';
import { serializable } from '../prisma/serializable';

const DAY_MS = 86_400_000;
export const SERIES_LOOKAHEAD_MS = 31 * DAY_MS;

/** Материализация по диапазону сохраняет обычные ID и связи ивентов. */
@Injectable()
export class EventSeriesMaterializer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventSeriesMaterializer.name);
  private timer?: ReturnType<typeof setInterval>;
  private scanning = false;

  constructor(private readonly db: PrismaService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.scan(), 15 * 60_000);
    this.timer.unref();
    void this.scan();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const now = Date.now();
      await this.materialize(new Date(now - DAY_MS), new Date(now + SERIES_LOOKAHEAD_MS));
    } catch (error) {
      this.logger.error('Не удалось создать ближайшие экземпляры серий', error);
    } finally {
      this.scanning = false;
    }
  }

  async materialize(from: Date, to: Date): Promise<void> {
    if (to < from) return;
    // Неделя и календарный месяц помещаются в один пакет. Прямой широкий
    // запрос раскрывает ближайшее окно, а уже созданные ивенты читает как обычно.
    const end = new Date(Math.min(+to, +from + 60 * DAY_MS));
    const rules = await this.db.eventSeries.findMany({ select: { id: true } });
    for (const { id } of rules) {
      await serializable(this.db, async (tx) => {
        const rule = await tx.eventSeries.findUnique({ where: { id } });
        if (!rule) return;
        const rows = additionalOccurrences(rule, from, end);
        if (!rows.length) return;
        const existing = await tx.event.findMany({
          where: { id: { in: rows.map((row) => row.id) } },
          select: { id: true },
        });
        const known = new Set(existing.map((row) => row.id));
        const missing = rows.filter((row) => !known.has(row.id));
        if (missing.length) await tx.event.createMany({ data: missing, skipDuplicates: true });
      });
    }
  }
}

function additionalOccurrences(
  rule: EventSeries,
  from: Date,
  to: Date,
): Array<Prisma.EventCreateManyInput & { id: string }> {
  const shift = rule.timeShiftMinutes * 60_000;
  const window = {
    from: new Date(Math.max(+from - shift, +rule.initialThrough + 1)),
    to: new Date(+to - shift),
  };
  if (window.to < window.from || (rule.until && window.from > rule.until)) return [];
  const {
    id,
    name,
    eventTypeId,
    mode,
    dkpReward,
    raidLeadBonusPercent,
    raidLeadId,
    creatorId,
    scope,
    kpId,
    packId,
    place,
    notes,
  } = rule;
  const fields = {
    name,
    eventTypeId,
    mode,
    dkpReward,
    raidLeadBonusPercent,
    raidLeadId,
    creatorId,
    scope,
    kpId,
    packId,
  };
  const pattern = createEventSeriesSchema.parse({ ...rule, place: undefined, notes: undefined });
  const skipped = new Set(rule.skippedIds);
  return generateSeriesEvents(pattern, window).flatMap((slot) => {
    const occurrenceId = createHash('sha256')
      .update(`${id}:${slot.startsAt.toISOString()}`)
      .digest('hex');
    if (skipped.has(occurrenceId)) return [];
    return [
      {
        ...fields,
        place,
        notes,
        id: occurrenceId,
        seriesId: id,
        startsAt: new Date(+slot.startsAt + shift),
        endsAt: new Date(
          (rule.durationMinutes === null
            ? +slot.endsAt
            : +slot.startsAt + rule.durationMinutes * 60_000) + shift,
        ),
      },
    ];
  });
}
