import { raidLeadBonusAmount } from '@dkp/shared';

export interface RaidLeadBonusLedger {
  findMany(args: {
    where: {
      eventId: string;
      memberId: string;
      type: { in: Array<'CHECKIN_EARN' | 'RAID_LEAD_BONUS' | 'ADJUSTMENT'> };
    };
  }): Promise<Array<{ amount: number; type: string; checkinPhase?: string | null }>>;
  create(args: {
    data: {
      memberId: string;
      eventId: string;
      type: 'RAID_LEAD_BONUS';
      amount: number;
      requestId: string;
      createdById: string | null;
      comment: string;
    };
  }): Promise<{ id: string }>;
}

/** Вызывается в транзакции завершения ивента или начисления ДКП за отметку. */
export async function awardRaidLeadBonus(
  ledger: RaidLeadBonusLedger,
  eventId: string,
  memberId: string,
  percent: number,
  correction?: { actorMemberId: string | null; comment: string },
): Promise<void> {
  if (percent === 0) return;
  const entries = await ledger.findMany({
    where: { eventId, memberId, type: { in: ['CHECKIN_EARN', 'RAID_LEAD_BONUS', 'ADJUSTMENT'] } },
  });
  let checkInDkp = 0;
  let awarded = 0;
  let bonusEntries = 0;
  for (const entry of entries) {
    if (entry.type === 'CHECKIN_EARN' || (entry.type === 'ADJUSTMENT' && entry.checkinPhase))
      checkInDkp += entry.amount;
    if (entry.type === 'RAID_LEAD_BONUS') {
      awarded += entry.amount;
      bonusEntries++;
    }
  }

  const amount = raidLeadBonusAmount(checkInDkp, percent) - awarded;
  if (amount === 0 || (amount < 0 && !correction)) return;
  await ledger.create({
    data: {
      memberId,
      eventId,
      type: 'RAID_LEAD_BONUS',
      amount,
      requestId: `raid-lead-bonus:${eventId}:${memberId}:revision:${bonusEntries}`,
      createdById: correction?.actorMemberId ?? null,
      comment: correction
        ? `Пересчёт бонуса за ведение рейда. ${correction.comment}`
        : 'За ведение рейда',
    },
  });
}
