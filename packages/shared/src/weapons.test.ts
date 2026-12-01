import { describe, expect, it } from 'vitest';
import { weaponPairSchema } from './weapons';
import { updateOwnProfileSchema } from './profile';
import { createLinkRequestSchema } from './auth';
import { createMemberSchema, rosterQuerySchema } from './members';

describe('оружия RU-сервера', () => {
  it('принимает пару из двух разных оружий', () => {
    expect(weaponPairSchema.parse(['STAFF', 'WAND'])).toEqual(['STAFF', 'WAND']);
  });
  it.each([
    { pair: [] },
    { pair: ['STAFF'] },
    { pair: ['ORB', 'ORB'] },
    { pair: ['STAFF', 'WAND', 'SPEAR'] },
    { pair: ['GAUNTLETS', 'STAFF'] },
  ])('отклоняет недопустимую пару $pair', ({ pair }) => {
    expect(weaponPairSchema.safeParse(pair).success).toBe(false);
  });
  it('разрешает выбрать сферу в фильтре состава', () => {
    expect(rosterQuerySchema.parse({ weapon: 'ORB' })).toEqual({ weapon: 'ORB' });
  });
  it('во всех формах нужны роль и пара оружий', () => {
    const input = {
      nickname: 'Игрок',
      combatRole: 'DPS',
      weapons: ['ORB', 'DAGGERS'],
      comment: 'Меняю специализацию',
      gearScore: 1,
      screenshotIds: ['11111111-1111-4111-8111-111111111111'],
    };
    for (const schema of [createMemberSchema, createLinkRequestSchema]) {
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse({ ...input, combatRole: null }).success).toBe(false);
      expect(schema.safeParse({ ...input, weapons: [] }).success).toBe(false);
    }
    expect(
      updateOwnProfileSchema.safeParse({
        combatRole: input.combatRole,
        weapons: input.weapons,
        comment: input.comment,
      }).success,
    ).toBe(true);
  });
});
