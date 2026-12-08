import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TL_STAT_LABELS,
  formatTargetRoles,
  formatTlStatValue,
  formatTraitKey,
  itemInputSchema,
  itemStartPrice,
  normalizeTargetRoles,
  rarityRank,
  sortItemsByRarityDesc,
  tlDescriptionText,
  tlItemStatsSchema,
  tlSetBonusLines,
  tlStatKey,
  tlStatLabel,
  tlStatLines,
  type TlItemStats,
  type TlStatLine,
} from './items';

/** Число так, как его печатает тултип: разделитель групп зависит от версии ICU в Node. */
const ruNumber = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 3 });

describe('items: справочник предметов (issue #92)', () => {
  describe('normalizeTargetRoles', () => {
    it('«Все» вытесняет конкретные роли', () => {
      expect(normalizeTargetRoles(['ALL', 'DPS'])).toEqual(['ALL']);
    });

    it('порядок ролей фиксирован и без дублей', () => {
      expect(normalizeTargetRoles(['TANK', 'DPS', 'DPS'])).toEqual(['DPS', 'TANK']);
    });
  });

  describe('itemInputSchema', () => {
    it('принимает минимальный ввод: название и «Все»', () => {
      const parsed = itemInputSchema.parse({ name: 'Клинок рассвета', targetRoles: ['ALL'] });
      expect(parsed).toEqual({
        name: 'Клинок рассвета',
        rarity: null,
        slot: null,
        isArchboss: false,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      });
    });

    it('обрезает пробелы и пустые подписи', () => {
      const parsed = itemInputSchema.parse({
        name: '  Шлем  ',
        rarity: ' ',
        slot: 'Голова',
        targetRoles: ['DPS', 'TANK'],
        defaultStartPrice: 150,
      });
      expect(parsed.name).toBe('Шлем');
      expect(parsed.rarity).toBeNull();
      expect(parsed.slot).toBe('Голова');
      expect(parsed.targetRoles).toEqual(['DPS', 'TANK']);
    });

    it('отмечает архибосс-оружие и не требует флаг в минимальном вводе (#208)', () => {
      expect(
        itemInputSchema.parse({ name: 'Клинок Тевента', targetRoles: ['ALL'], isArchboss: true })
          .isArchboss,
      ).toBe(true);
      expect(itemInputSchema.parse({ name: 'Кольцо', targetRoles: ['ALL'] }).isArchboss).toBe(
        false,
      );
    });

    it('отклоняет пустое название, пустой мультивыбор и отрицательную цену', () => {
      expect(() => itemInputSchema.parse({ name: ' ', targetRoles: ['ALL'] })).toThrow();
      expect(() => itemInputSchema.parse({ name: 'Меч', targetRoles: [] })).toThrow();
      expect(() =>
        itemInputSchema.parse({ name: 'Меч', targetRoles: ['ALL'], defaultStartPrice: -1 }),
      ).toThrow();
      expect(() =>
        itemInputSchema.parse({ name: 'Меч', targetRoles: ['ALL'], defaultStartPrice: 1.5 }),
      ).toThrow();
    });

    it('нормализует «Все» вместе с ролями', () => {
      const parsed = itemInputSchema.parse({
        name: 'Щит',
        targetRoles: ['TANK', 'ALL'],
      });
      expect(parsed.targetRoles).toEqual(['ALL']);
    });
  });

  describe('itemStartPrice (план 6)', () => {
    it('берёт рекомендованную цену предмета, иначе 0', () => {
      expect(itemStartPrice({ defaultStartPrice: 120 })).toBe(120);
      expect(itemStartPrice({ defaultStartPrice: null })).toBe(0);
    });
  });

  describe('formatTargetRoles', () => {
    it('печатает подписи по-русски', () => {
      expect(formatTargetRoles(['ALL'])).toBe('Все');
      expect(formatTargetRoles(['TANK', 'DPS'])).toBe('ДД, Танк');
    });
  });

  describe('rarityRank и sortItemsByRarityDesc (пикер аукциона)', () => {
    it('ранг растёт от «Обычного» к «Легендарному»', () => {
      expect(rarityRank('Обычный')).toBe(0);
      expect(rarityRank('Эпический 1')).toBeGreaterThan(rarityRank('Редкий'));
      expect(rarityRank('Легендарный')).toBeGreaterThan(rarityRank('Эпический 3'));
    });

    it('неизвестная и пустая редкость — в конце списка', () => {
      expect(rarityRank('Редкий 2')).toBe(-1);
      expect(rarityRank(null)).toBe(-1);
    });

    it('сортирует по убыванию редкости, внутри — по алфавиту', () => {
      const sorted = sortItemsByRarityDesc([
        { name: 'Редкий меч', rarity: 'Редкий' },
        { name: 'Эп 2', rarity: 'Эпический 2' },
        { name: 'Эп 3', rarity: 'Эпический 3' },
        { name: 'А-лега', rarity: 'Легендарный' },
        { name: 'Б-лега', rarity: 'Легендарный' },
        { name: 'Странная', rarity: 'Редкий 2' },
        { name: 'Без редкости', rarity: null },
      ]);
      expect(sorted.map((item) => item.name)).toEqual([
        'А-лега',
        'Б-лега',
        'Эп 3',
        'Эп 2',
        'Редкий меч',
        'Без редкости',
        'Странная',
      ]);
    });

    it('не мутирует исходный массив', () => {
      const source = [
        { name: 'А', rarity: 'Редкий' },
        { name: 'Б', rarity: 'Легендарный' },
      ];
      sortItemsByRarityDesc(source);
      expect(source.map((item) => item.name)).toEqual(['А', 'Б']);
    });
  });

  describe('tlStatKey и tlStatLabel (термины игры, #429)', () => {
    it('ключи выгрузки в любом регистре сводятся к каноническому', () => {
      expect(tlStatKey('attack_power_main_hand')).toBe('attack_power_main_hand');
      expect(tlStatKey('Int')).toBe('int');
      expect(tlStatKey('INT')).toBe('int');
      expect(tlStatKey('HpMax')).toBe('hp_max');
      expect(tlStatKey('AllCriticalAttack')).toBe('all_critical_attack');
      expect(tlStatKey('StaminaRegen')).toBe('stamina_regen');
    });

    it('подписи — терминами игры, как в клиенте TL и на tl-build.ru', () => {
      expect(tlStatLabel('all_critical_attack')).toBe('Шанс крит. удара');
      expect(tlStatLabel('all_critical_defense')).toBe('Устойчивость');
      expect(tlStatLabel('all_double_attack')).toBe('Шанс мощн. атаки');
      expect(tlStatLabel('critical_damage_dealt_modifier')).toBe('Крит. урон');
      expect(tlStatLabel('con')).toBe('Стойкость');
      expect(tlStatLabel('Int')).toBe('Мудрость');
      expect(tlStatLabel('HpMax')).toBe('Макс. здоровье');
      expect(tlStatLabel('shield_taken_modifier')).toBe('Эффективность получаемых щитов');
      expect(tlStatLabel('collide_amplification')).toBe('Импульс');
      expect(tlStatLabel('pvp_range_accuracy')).toBe('[PvP] Меткость (дальний бой)');
    });

    it('незнакомому ключу — человекочитаемый вид вместо машинного', () => {
      expect(tlStatLabel('someNewStat')).toBe('some New Stat');
      expect(formatTraitKey('kAllCriticalAttack')).toBe('All Critical Attack');
    });

    it('у каждого стата игрового каталога есть подпись', () => {
      const catalog = JSON.parse(
        readFileSync(
          new URL('../../../apps/api/prisma/data/tl-items.json', import.meta.url),
          'utf8',
        ),
      ) as {
        baseStats?: Record<string, number>;
        baseStatsMax?: Record<string, number>;
        extraStats?: Record<string, number>;
        extraStatsMax?: Record<string, number>;
        setBonuses?: { stats?: { type: string }[] }[];
      }[];
      const keys = new Set<string>();
      for (const row of catalog) {
        for (const part of [row.baseStats, row.baseStatsMax, row.extraStats, row.extraStatsMax]) {
          for (const key of Object.keys(part ?? {})) keys.add(key);
        }
        for (const bonus of row.setBonuses ?? []) {
          for (const stat of bonus.stats ?? []) keys.add(stat.type);
        }
      }
      const unlabeled = [...keys].filter((key) => TL_STAT_LABELS[tlStatKey(key)] === undefined);
      expect(keys.size).toBeGreaterThan(100);
      expect(unlabeled).toEqual([]);
    });
  });

  describe('formatTlStatValue (игровые единицы, #429)', () => {
    it('броня, здоровье, атрибуты и урон — как есть', () => {
      expect(formatTlStatValue('melee_armor', 270)).toBe('270');
      expect(formatTlStatValue('attack_power_main_hand', 102)).toBe('102');
      expect(formatTlStatValue('hp_max', 825)).toBe('825');
      expect(formatTlStatValue('str', 6)).toBe('6');
      expect(formatTlStatValue('Int', 6)).toBe('6');
    });

    it('радиус атаки оружия — в метрах', () => {
      expect(formatTlStatValue('attack_range_main_hand', 350)).toBe('3,5 м');
      expect(formatTlStatValue('attack_range_main_hand', 1600)).toBe('16 м');
    });

    it('скорость атаки оружия — секунды на удар', () => {
      expect(formatTlStatValue('attack_speed_main_hand', 743)).toBe('0,743 с');
      expect(formatTlStatValue('attack_speed_main_hand', 500)).toBe('0,5 с');
    });

    it('рейтинги меткости, крита, мощной атаки и уклонения — в десять раз меньше', () => {
      // 2 500 читалось как «Крит. шанс +2 500»; в игре у сета 250.
      expect(formatTlStatValue('all_critical_attack', 2500)).toBe('250');
      expect(formatTlStatValue('all_critical_defense', 440)).toBe('44');
      expect(formatTlStatValue('all_evasion', 540)).toBe('54');
      expect(formatTlStatValue('all_accuracy', 570)).toBe('57');
      expect(formatTlStatValue('all_double_attack', 1200)).toBe('120');
      expect(formatTlStatValue('skill_power_amplification', 120)).toBe('12');
      expect(formatTlStatValue('all_species_damage_amplification', 300)).toBe('30');
    });

    it('модификаторы — проценты из тысячных долей', () => {
      expect(formatTlStatValue('critical_damage_dealt_modifier', 1500)).toBe('15%');
      expect(formatTlStatValue('shield_taken_modifier', 2500)).toBe('25%');
      expect(formatTlStatValue('attack_range_modifier', 200)).toBe('2%');
    });

    it('скорость, восстановление умений и длительности — со знаком, как в игре', () => {
      expect(formatTlStatValue('skill_cooldown_modifier', 200)).toBe('+2%');
      expect(formatTlStatValue('move_speed_modifier', 330)).toBe('+3,3%');
      expect(formatTlStatValue('attack_speed_modifier', 150)).toBe('+1,5%');
      expect(formatTlStatValue('heal_modifier', 800)).toBe('+8%');
      expect(formatTlStatValue('debuff_taken_duration_modifier', -500)).toBe('-5%');
    });

    it('шансы блока и парного оружия — в сотых долях процента', () => {
      expect(formatTlStatValue('shield_block_chance', 2400)).toBe('24%');
      expect(formatTlStatValue('off_hand_attack_chance', 2500)).toBe('25%');
    });

    it('восстановление ресурсов — в тысячных долях', () => {
      expect(formatTlStatValue('cost_regen', 37500)).toBe('37,5');
      expect(formatTlStatValue('hp_regen', 7500)).toBe('7,5');
      expect(formatTlStatValue('stamina_regen', 12000)).toBe('12');
    });

    it('контроль и импульс — в сорок раз меньше', () => {
      expect(formatTlStatValue('sleep_accuracy', 3000)).toBe('75');
      expect(formatTlStatValue('weaken_tolerance', 3080)).toBe('77');
      expect(formatTlStatValue('collide_resistance', 2480)).toBe('62');
    });

    it('тысячи разделяются пробелом', () => {
      expect(formatTlStatValue('attack_power_main_hand', 11500)).toBe(ruNumber(11500));
      expect(formatTlStatValue('attack_power_main_hand', 11500)).toMatch(/^11[\s\u00A0\u202F]500$/);
    });

    it('незнакомый ключ — как есть', () => {
      expect(formatTlStatValue('someNewStat', 1500)).toBe(ruNumber(1500));
    });
  });

  describe('tlStatLines (строки тултипа, #429)', () => {
    const stats = (part: Partial<TlItemStats>) => tlItemStatsSchema.parse(part);
    const text = (lines: TlStatLine[]) =>
      lines.map((line) => `${line.label}: ${line.value}${line.max ? ` → ${line.max}` : ''}`);

    it('оружие: урон диапазоном, как в игре; базовый урон не идёт отдельной строкой', () => {
      // «Лучезарный жезл Камнелома»: 63 + 74 → 75–137, на максимальной заточке 85 + 100 → 101–185.
      const lines = tlStatLines(
        stats({
          baseStats: {
            attack_power_main_hand: 63,
            bonus_attack_power_main_hand: 74,
            attack_speed_main_hand: 500,
            attack_range_main_hand: 1400,
          },
          baseStatsMax: {
            attack_power_main_hand: 85,
            bonus_attack_power_main_hand: 100,
            attack_speed_main_hand: 500,
            attack_range_main_hand: 1400,
          },
        }),
      );
      expect(text(lines)).toEqual([
        'Урон: 75–137 → 101–185',
        'Скорость атаки: 0,5 с',
        'Радиус атаки: 14 м',
      ]);
      expect(lines.map((line) => line.key)).toEqual([
        'attack_power_main_hand',
        'attack_speed_main_hand',
        'attack_range_main_hand',
      ]);
    });

    it('броня: без заточки и на максимальной, дополнительные свойства — в игровых единицах', () => {
      // «Панцирные сапоги Ордена крови».
      expect(
        text(
          tlStatLines(
            stats({
              baseStats: { melee_armor: 270, range_armor: 270 },
              baseStatsMax: { melee_armor: 390, range_armor: 390 },
              extraStats: { str: 3, dex: 2, hp_max: 375, move_speed_modifier: 330 },
              extraStatsMax: { str: 6, dex: 5, hp_max: 825, move_speed_modifier: 720 },
            }),
          ),
        ),
      ).toEqual([
        'Защита (ближний бой): 270 → 390',
        'Защита (дальний бой): 270 → 390',
        'Сила: 3 → 6',
        'Ловкость: 2 → 5',
        'Макс. здоровье: 375 → 825',
        'Скорость передвижения: +3,3% → +7,2%',
      ]);
    });

    it('«Int» выгрузки — это Мудрость, а не отдельный стат', () => {
      expect(
        text(
          tlStatLines(
            stats({
              extraStats: { str: 6, Int: 2, skill_cooldown_modifier: 200, cost_max: 75 },
              extraStatsMax: { str: 12, Int: 8, skill_cooldown_modifier: 800, cost_max: 975 },
            }),
          ),
        ),
      ).toEqual([
        'Сила: 6 → 12',
        'Мудрость: 2 → 8',
        'Скорость восстановления умений: +2% → +8%',
        'Макс. мана: 75 → 975',
      ]);
    });

    it('один стат из базовых и дополнительных складывается в одну строку', () => {
      // «Снижение урона 31» и «Снижение урона 18» — в игре одна строка «49».
      const lines = tlStatLines(
        stats({
          baseStats: { damage_reduction: 31 },
          baseStatsMax: { damage_reduction: 45 },
          extraStats: { damage_reduction: 18 },
          extraStatsMax: { damage_reduction: 20 },
        }),
      );
      expect(text(lines)).toEqual(['Снижение урона: 49 → 65']);
    });

    it('максимальная заточка без изменений — без стрелки', () => {
      expect(
        text(
          tlStatLines(
            stats({ baseStats: { melee_armor: 200 }, baseStatsMax: { melee_armor: 200 } }),
          ),
        ),
      ).toEqual(['Защита (ближний бой): 200']);
      expect(text(tlStatLines(stats({ extraStats: { all_critical_attack: 2500 } })))).toEqual([
        'Шанс крит. удара: 250',
      ]);
    });

    it('без игровых полей — пустой список', () => {
      expect(tlStatLines(stats({}))).toEqual([]);
    });
  });

  describe('tlSetBonusLines (бонус комплекта, #429)', () => {
    const stats = (part: Partial<TlItemStats>) => tlItemStatsSchema.parse(part);

    it('статы и пассивки бонуса — как в карточке сета', () => {
      // «Традиции Ордена крови»: на сайте было «Крит. шанс +2 500» и «Крит. урон +1 500».
      const [two, four] = stats({
        setBonuses: [
          {
            pieces: 2,
            stats: [{ type: 'all_critical_attack', value: 2500 }],
            passives: [
              { name: 'Рыцарь Ордена крови', description: 'Шанс критического удара +250 ед.' },
            ],
          },
          {
            pieces: 4,
            stats: [{ type: 'critical_damage_dealt_modifier', value: 1500 }],
            passives: [
              {
                name: 'Рыцарь Ордена крови',
                description:
                  'Критический урон +15%\nНанесение критического удара на 3 сек. повышает критический урон на 1,5% (суммируется до 10 раз).',
              },
            ],
          },
        ],
      }).setBonuses.map(tlSetBonusLines);
      expect(two).toEqual({
        pieces: 2,
        stats: [{ key: 'all_critical_attack', label: 'Шанс крит. удара', value: '250', max: null }],
        passives: [
          { name: 'Рыцарь Ордена крови', description: 'Шанс критического удара +250 ед.' },
        ],
      });
      expect(four.stats).toEqual([
        { key: 'critical_damage_dealt_modifier', label: 'Крит. урон', value: '15%', max: null },
      ]);
      expect(four.passives[0].description).toBe(
        'Критический урон +15%\nНанесение критического удара на 3 сек. повышает критический урон на 1,5% (суммируется до 10 раз).',
      );
    });

    it('ключи бонусов сетов T1–T2 приходят в CamelCase и в верхнем регистре', () => {
      const [bonus] = stats({
        setBonuses: [
          {
            pieces: 3,
            stats: [
              { type: 'HpMax', value: 300 },
              { type: 'INT', value: 5 },
              { type: 'AllDoubleDefense', value: 500 },
              { type: 'StaminaRegen', value: 15000 },
            ],
          },
        ],
      }).setBonuses.map(tlSetBonusLines);
      expect(bonus.stats).toEqual([
        { key: 'hp_max', label: 'Макс. здоровье', value: '300', max: null },
        { key: 'int', label: 'Мудрость', value: '5', max: null },
        { key: 'all_double_defense', label: 'Устойчивость к мощн. атакам', value: '50', max: null },
        { key: 'stamina_regen', label: 'Восстановление выносливости', value: '15', max: null },
      ]);
    });
  });

  describe('tlDescriptionText', () => {
    it('сохраняет абзацы описания', () => {
      expect(tlDescriptionText('Критический урон +15%\nНанесение критического удара…')).toBe(
        'Критический урон +15%\nНанесение критического удара…',
      );
    });

    it('убирает концы строк Windows, пробелы по краям и пустые строки', () => {
      expect(tlDescriptionText('  Строка 1. \r\n\r\n  Строка 2.\r\n')).toBe('Строка 1.\nСтрока 2.');
    });
  });
});
