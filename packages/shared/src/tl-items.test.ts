import { describe, expect, it } from 'vitest';
import {
  dedupeTlItems,
  groupTlSeedItems,
  isTlArchboss,
  isTlBetaCopy,
  matchTlSeedItems,
  normalizeTlName,
  tlItemStatsFromSeed,
  tlSourceId,
  TL_GRADE_TO_RARITY,
  TL_SLOT_TO_RU,
  type TlSeedItem,
} from './tl-items';

/** Строка выгрузки с игровыми полями по умолчанию — тесты задают только нужное. */
function seedRow(gameId: string, name: string, tier: string | null = 'T3'): TlSeedItem {
  return {
    gameId,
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
  };
}

/** Пара выгрузки issue #427: действующая строка и её копия из t3-beta. */
const kamnelomBase = seedRow('wand_aa_t3_boss_001', 'Лучезарный жезл Камнелома');
const kamnelomBeta = seedRow('wand_aa_t3_boss_001_t3beta', 'Сияющий скипетр Камнелома-9');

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

    it.each([
      ['Королевский клинок Бел’Адир', 'Эпический 1'],
      ['Вечная жажда Тевента', 'Эпический 1'],
      ['Арбалеты восхождения Исполина Браука', 'Эпический 3'],
      ['Клинок Корди', 'Эпический 2'],
      ['Копьё Делуз Нуа', 'Эпический 2'],
      ['Волнорез Делуз Ноа', 'Эпический 2'],
    ])('отмечает оружие архибосса «%s»', (name, rarity) => {
      expect(isTlArchboss('Оружие', name, rarity)).toBe(true);
    });

    it.each([
      ['Оружие', 'Дуга энтропии Каланты', 'Эпический 2'],
      ['Оружие', 'Зубчатый тесак Адентуса', 'Эпический 1'],
      ['Оружие', 'Боевой клинок Тевента', 'Легендарный'],
      ['Кольцо', "Печать Бел'адир", 'Эпический 1'],
      [null, "Посох господства Бел'Адир", 'Эпический 1'],
    ])(
      'не отмечает предмет со слотом «%s», названием «%s» и редкостью «%s»',
      (slot, name, rarity) => {
        expect(isTlArchboss(slot, name, rarity)).toBe(false);
      },
    );
  });

  describe('id записи источника', () => {
    it('beta-копия узнаётся по суффиксу и сводится к id основной строки', () => {
      expect(isTlBetaCopy(kamnelomBeta.gameId)).toBe(true);
      expect(isTlBetaCopy(kamnelomBase.gameId)).toBe(false);
      expect(tlSourceId(kamnelomBeta.gameId)).toBe('wand_aa_t3_boss_001');
      expect(tlSourceId(kamnelomBase.gameId)).toBe('wand_aa_t3_boss_001');
    });
  });

  describe('groupTlSeedItems (#427)', () => {
    it('пара «основная строка + beta-копия» даёт одну запись с названием и строкой действующей версии', () => {
      expect(groupTlSeedItems([kamnelomBase, kamnelomBeta])).toEqual([
        {
          primary: kamnelomBase,
          names: ['лучезарный жезл камнелома', 'сияющий скипетр камнелома-9'],
        },
      ]);
    });

    it('порядок строк в выгрузке не влияет на выбор основной строки', () => {
      const [group] = groupTlSeedItems([kamnelomBeta, kamnelomBase]);
      expect(group.primary).toBe(kamnelomBase);
      expect(group.names).toEqual(['лучезарный жезл камнелома', 'сияющий скипетр камнелома-9']);
    });

    it('основная строка важнее beta-копии даже при более низком тире', () => {
      const base = seedRow('x_001', 'Клинок действующий', 'T1');
      const beta = seedRow('x_001_t3beta', 'Клинок из беты', 'T3');
      expect(groupTlSeedItems([base, beta])[0].primary).toBe(base);
    });

    it('beta-запись без основной строки импортируется самостоятельно', () => {
      const lonely = seedRow('wand_aa_t3_normal_003_t3beta', 'Коварный гримуар Бездны');
      expect(groupTlSeedItems([lonely])).toEqual([
        { primary: lonely, names: ['коварный гримуар бездны'] },
      ]);
    });

    it('другое оружие того же босса и другие предметы не затрагиваются', () => {
      const otherWand = seedRow('wand_aa_t5_boss_005', 'Мерцающая жила Камнелома', 'T1');
      const groups = groupTlSeedItems([kamnelomBase, otherWand, kamnelomBeta]);
      expect(groups.map((group) => group.primary)).toEqual([kamnelomBase, otherWand]);
    });

    it('пара с одинаковым названием даёт одну запись с одним названием', () => {
      const base = seedRow('orb_aa_t2_normal_005', 'Сфера Чёрной Наковальни', 'T2');
      const beta = seedRow('orb_aa_t2_normal_005_t3beta', 'Сфера Чёрной наковальни', 'T2');
      expect(groupTlSeedItems([base, beta])).toEqual([
        { primary: base, names: ['сфера черной наковальни'] },
      ]);
    });

    it('цепочка «id → название → id» сходится в одну запись', () => {
      const first = seedRow('x_001', 'Первое название');
      const copy = seedRow('x_001_t3beta', 'Второе название');
      const second = seedRow('y_001', 'второе  НАЗВАНИЕ');
      const groups = groupTlSeedItems([first, second, copy]);
      expect(groups).toHaveLength(1);
      expect(groups[0].primary).toBe(first);
      expect(groups[0].names).toEqual(['первое название', 'второе название']);
    });

    it('строки с одним id — одна запись, даже с разными названиями', () => {
      const groups = groupTlSeedItems([seedRow('x', 'Клинок'), seedRow('x', 'Меч')]);
      expect(groups).toHaveLength(1);
      expect(groups[0].primary.name).toBe('Клинок');
      expect(groups[0].names).toEqual(['клинок', 'меч']);
    });

    it('пустой список даёт пустой результат', () => {
      expect(groupTlSeedItems([])).toEqual([]);
    });
  });

  describe('dedupeTlItems', () => {
    it('повтор имени сводится к высшему тиру', () => {
      const deduped = dedupeTlItems([
        seedRow('x', 'Дуга Каланты', 'T1'),
        seedRow('x', 'Дуга Каланты', 'T3'),
        seedRow('x', 'Дуга Каланты', 'T2'),
      ]);
      expect(deduped).toHaveLength(1);
      expect(deduped[0].tier).toBe('T3');
    });

    it('разные имена не трогаются, неизвестный тир хуже известного', () => {
      const deduped = dedupeTlItems([
        seedRow('x1', 'Клинок', null),
        seedRow('x2', 'Клинок', 'T1'),
        seedRow('y1', 'Меч', 'T2'),
        seedRow('y2', 'Меч', 'T2'),
      ]);
      expect(deduped.map((item) => item.name).sort()).toEqual(['Клинок', 'Меч']);
      expect(deduped.find((item) => item.name === 'Клинок')?.tier).toBe('T1');
    });

    it('названия в разном регистре, с ё и лишними пробелами совпадают даже на равном тире', () => {
      const first = seedRow('x', 'Сфера Чёрной Наковальни', 'T2');
      const duplicate = seedRow('x', 'сфера  черной наковальни', 'T2');

      expect(dedupeTlItems([first, duplicate])).toEqual([first]);
    });

    it('пара с beta-копией оставляет только действующую строку', () => {
      expect(dedupeTlItems([kamnelomBeta, kamnelomBase])).toEqual([kamnelomBase]);
    });

    it('пустой список даёт пустой результат', () => {
      expect(dedupeTlItems([])).toEqual([]);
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
    const groups = (...rows: TlSeedItem[]) => groupTlSeedItems(rows);

    it('сопоставляет без учёта регистра, «ё» и лишних пробелов', () => {
      const { matched, unmatched, duplicates } = matchTlSeedItems(
        groups(seedRow('x', 'Панцирные сапоги ордена крови')),
        [{ id: 'prod-1', name: 'Панцирные сапоги Ордена крови' }],
      );
      expect(unmatched).toEqual([]);
      expect(duplicates).toEqual([]);
      expect(matched).toHaveLength(1);
      expect(matched[0].existingId).toBe('prod-1');
    });

    it('нормализация: «Ё»→«е», схлопывание пробелов, обрезка краёв', () => {
      expect(normalizeTlName('  Ёлка   ёжа ')).toBe('елка ежа');
    });

    it('несовпавшие строки возвращаются на создание, дубли базы не плодятся', () => {
      const { matched, unmatched, duplicates } = matchTlSeedItems(
        groups(seedRow('x', 'Серьги сдвоенных лун'), seedRow('y', 'Совсем новый предмет')),
        [{ id: 'prod-1', name: 'Серьги сдвоенных ЛУН' }],
      );
      expect(matched.map((m) => m.existingId)).toEqual(['prod-1']);
      expect(unmatched.map((u) => u.name)).toEqual(['Совсем новый предмет']);
      expect(duplicates).toEqual([]);
    });

    it('запись заводится или обновляется по любому названию записи источника (#427)', () => {
      // В базе только действующее название — обогащается оно, дубля не возникает.
      const byBase = matchTlSeedItems(groups(kamnelomBase, kamnelomBeta), [
        { id: 'prod-wand', name: 'Лучезарный жезл Камнелома' },
      ]);
      expect(byBase.matched.map((m) => m.existingId)).toEqual(['prod-wand']);
      expect(byBase.matched[0].seed).toBe(kamnelomBase);
      expect(byBase.unmatched).toEqual([]);
      expect(byBase.duplicates).toEqual([]);

      // Офицер завёл предмет под названием из beta-выгрузки — обновляется
      // его запись, второго названия в справочнике не появляется.
      const byBeta = matchTlSeedItems(groups(kamnelomBase, kamnelomBeta), [
        { id: 'prod-wand', name: 'Сияющий скипетр Камнелома-9' },
      ]);
      expect(byBeta.matched.map((m) => m.existingId)).toEqual(['prod-wand']);
      expect(byBeta.matched[0].seed).toBe(kamnelomBase);
      expect(byBeta.unmatched).toEqual([]);
      expect(byBeta.duplicates).toEqual([]);
    });

    it('оба названия уже в справочнике — дубль: запись пропускается и сообщается', () => {
      const { matched, unmatched, duplicates } = matchTlSeedItems(
        groups(kamnelomBase, kamnelomBeta),
        [
          { id: 'prod-wand', name: 'Лучезарный жезл Камнелома' },
          { id: 'import-wand', name: 'Сияющий скипетр Камнелома-9' },
        ],
      );
      expect(matched).toEqual([]);
      expect(unmatched).toEqual([]);
      expect(duplicates).toEqual([
        { seed: kamnelomBase, existingIds: ['prod-wand', 'import-wand'] },
      ]);
    });

    it('повтор одного названия в разном регистре — не дубль, побеждает первая запись', () => {
      const { matched, duplicates } = matchTlSeedItems(groups(seedRow('x', 'Клинок')), [
        { id: 'first', name: 'Клинок' },
        { id: 'second', name: 'клинок' },
      ]);
      expect(matched.map((m) => m.existingId)).toEqual(['first']);
      expect(duplicates).toEqual([]);
    });
  });
});
