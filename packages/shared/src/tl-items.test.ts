import { describe, expect, it } from 'vitest';
import {
  dedupeTlItems,
  isTlArchboss,
  matchTlSeedItems,
  normalizeTlName,
  tlItemStatsFromSeed,
  TL_GRADE_TO_RARITY,
  TL_SLOT_TO_RU,
  type TlSeedItem,
} from './tl-items';

describe('tl-items: импорт игрового каталога (seed-items)', () => {
  describe('маппинг словарей', () => {
    it('грейды выгрузки покрывают словарь редкостей справочника', () => {
      expect(Object.values(TL_GRADE_TO_RARITY)).toEqual([
        'Обычный',
        'Необычный',
        'Редкий',
        'Редкий',
        'Эпический 1',
        'Эпический 2',
        'Эпический 3',
        'Легендарный',
      ]);
    });

    it('архибосс-оружие узнаётся по имени босса только у оружия', () => {
      expect(isTlArchboss('Оружие', 'Дуга энтропии Каланты')).toBe(true);
      expect(isTlArchboss('Оружие', 'Зубчатый тесак Адентуса')).toBe(true);
      // данжевый босс — не архибосс
      expect(isTlArchboss('Оружие', 'Тотемный лук тирана')).toBe(false);
      // архибосс-имя на не-оружии флагом не отмечается
      expect(isTlArchboss('Кольцо', 'Печать Каланты')).toBe(false);
      expect(isTlArchboss(null, 'Дуга энтропии Каланты')).toBe(false);
    });
  });

  describe('dedupeTlItems', () => {
    const row = (name: string, tier: string | null): TlSeedItem => ({
      gameId: 'x',
      name,
      rarity: 'Редкий',
      slot: 'Оружие',
      tier,
      iconPath: null,
      isArchboss: false,
      requiredLevel: null,
      baseStats: {},
      baseStatsMax: {},
      extraStats: {},
      extraStatsMax: {},
      enchantMaxLevel: null,
      traits: [],
      specialPerk: null,
      setName: null,
      setBonuses: [],
    });

    it('повтор имени сводится к высшему тиру', () => {
      const deduped = dedupeTlItems([
        row('Дуга Каланты', 'T1'),
        row('Дуга Каланты', 'T3'),
        row('Дуга Каланты', 'T2'),
      ]);
      expect(deduped).toHaveLength(1);
      expect(deduped[0].tier).toBe('T3');
    });

    it('разные имена не трогаются, неизвестный тир хуже известного', () => {
      const deduped = dedupeTlItems([
        row('Клинок', null),
        row('Клинок', 'T1'),
        row('Меч', 'T2'),
        row('Меч', 'T2'),
      ]);
      expect(deduped.map((item) => item.name).sort()).toEqual(['Клинок', 'Меч']);
      expect(deduped.find((item) => item.name === 'Клинок')?.tier).toBe('T1');
    });

    it('пустой список даёт пустой результат', () => {
      expect(dedupeTlItems([])).toEqual([]);
    });

    it('названия в разном регистре, с ё и лишними пробелами совпадают даже на равном тире', () => {
      const first = row('Сфера Чёрной Наковальни', 'T2');
      const duplicate = row('сфера  черной наковальни', 'T2');

      expect(dedupeTlItems([first, duplicate])).toEqual([first]);
    });
  });

  describe('tlItemStatsFromSeed', () => {
    it('собирает статы, перк и сет из выгрузки', () => {
      const stats = tlItemStatsFromSeed({
        ...({} as TlSeedItem),
        requiredLevel: 50,
        baseStats: { melee_armor: 100, unknown_stat: 5 },
        baseStatsMax: { melee_armor: 150, unknown_stat: 5 },
        extraStats: { dex: 3, all_critical_attack: 200 },
        extraStatsMax: { dex: 9, all_critical_attack: 200 },
        enchantMaxLevel: 12,
        specialPerk: {
          name: 'Зов могилы',
          iconPath: '/tl-icons/Skill/x.webp',
          description: 'Навесная стрельба…',
        },
        setName: 'Костяной сон',
        setBonuses: [
          { pieces: 2, stats: [{ type: 'AllCriticalAttack', value: 680 }], passives: [] },
          { pieces: 3, stats: [], passives: [{ name: 'Концентрация', description: 'При атаке…' }] },
        ],
      });
      expect(stats.requiredLevel).toBe(50);
      expect(stats.baseStats).toEqual({ melee_armor: 100, unknown_stat: 5 });
      expect(stats.extraStats).toEqual({ dex: 3, all_critical_attack: 200 });
      expect(stats.baseStatsMax.melee_armor).toBe(150);
      expect(stats.extraStatsMax.dex).toBe(9);
      expect(stats.enchantMaxLevel).toBe(12);
      expect(stats.specialPerk?.name).toBe('Зов могилы');
      expect(stats.setName).toBe('Костяной сон');
      expect(stats.setBonuses).toHaveLength(2);
    });

    it('пустая выгрузка даёт пустые значения по умолчанию', () => {
      const stats = tlItemStatsFromSeed({
        ...({} as TlSeedItem),
        requiredLevel: null,
        baseStats: {},
        baseStatsMax: {},
        extraStats: {},
        extraStatsMax: {},
        enchantMaxLevel: null,
        traits: [],
        specialPerk: null,
        setName: null,
        setBonuses: [],
      });
      expect(stats.baseStats).toEqual({});
      expect(stats.extraStats).toEqual({});
      expect(stats.baseStatsMax).toEqual({});
      expect(stats.extraStatsMax).toEqual({});
      expect(stats.enchantMaxLevel).toBeNull();
      expect(stats.specialPerk).toBeNull();
      expect(stats.setBonuses).toEqual([]);
    });
  });

  describe('TL_SLOT_TO_RU', () => {
    it('покрывает все слоты выгрузки без пересечений', () => {
      expect(Object.keys(TL_SLOT_TO_RU)).toHaveLength(12);
      expect(new Set(Object.values(TL_SLOT_TO_RU)).size).toBe(12);
    });
  });

  describe('matchTlSeedItems: сопоставление с прод-справочником', () => {
    const row = (name: string): TlSeedItem => ({
      gameId: 'x',
      name,
      rarity: 'Редкий',
      slot: 'Оружие',
      tier: 'T1',
      iconPath: null,
      isArchboss: false,
      requiredLevel: null,
      baseStats: {},
      traits: [],
      specialPerk: null,
      setName: null,
      setBonuses: [],
    });

    it('сопоставляет без учёта регистра, «ё» и лишних пробелов', () => {
      const { matched, unmatched } = matchTlSeedItems(
        [row('Панцирные сапоги ордена крови')],
        [{ id: 'prod-1', name: 'Панцирные сапоги Ордена крови' }],
      );
      expect(unmatched).toEqual([]);
      expect(matched).toHaveLength(1);
      expect(matched[0].existingId).toBe('prod-1');
    });

    it('нормализация: «Ё»→«е», схлопывание пробелов, обрезка краёв', () => {
      expect(normalizeTlName('  Ёлка   ёжа ')).toBe('елка ежа');
    });

    it('несовпавшие строки возвращаются на создание, дубли базы не плодятся', () => {
      const { matched, unmatched } = matchTlSeedItems(
        [row('Серьги сдвоенных лун'), row('Совсем новый предмет')],
        [{ id: 'prod-1', name: 'Серьги сдвоенных ЛУН' }],
      );
      expect(matched.map((m) => m.existingId)).toEqual(['prod-1']);
      expect(unmatched.map((u) => u.name)).toEqual(['Совсем новый предмет']);
    });
  });
});
