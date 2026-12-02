export const DEFAULT_RAID_LEAD_BONUS_PERCENT = 10;

/** Бонус РЛ считается от фактически начисленных ДКП за отметки ивента. */
export function raidLeadBonusAmount(
  checkInDkp: number,
  percent = DEFAULT_RAID_LEAD_BONUS_PERCENT,
): number {
  return Math.ceil((checkInDkp * percent) / 100);
}
