import { describe, expect, it } from 'vitest';
import {
  formatTargetRoles,
  formatTlStatValue,
  itemInputSchema,
  itemStartPrice,
  normalizeTargetRoles,
  rarityRank,
  sortItemsByRarityDesc,
} from './items';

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

  describe('formatTlStatValue (игровые единицы)', () => {
    it('радиус атаки — в метрах', () => {
      expect(formatTlStatValue('attack_range_main_hand', 350)).toBe('3,5 м');
      expect(formatTlStatValue('attack_range_main_hand', 1600)).toBe('16 м');
    });

    it('скорость атаки — секунды на удар', () => {
      expect(formatTlStatValue('attack_speed_main_hand', 743)).toBe('0,743 с');
    });

    it('остальные статы — как есть', () => {
      expect(formatTlStatValue('attack_power_main_hand', 102)).toBe('102');
      expect(formatTlStatValue('all_critical_attack', 200)).toBe('200');
    });

    it('модификаторы — проценты из тысячных долей', () => {
      expect(formatTlStatValue('skill_cooldown_modifier', 200)).toBe('2%');
      expect(formatTlStatValue('skill_cooldown_modifier', 800)).toBe('8%');
      expect(formatTlStatValue('critical_damage_dealt_modifier', 1500)).toBe('15%');
    });
  });
});
