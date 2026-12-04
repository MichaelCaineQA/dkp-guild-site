import { describe, expect, it } from 'vitest';
import {
  clampPageOffset,
  pageCount,
  pageRange,
  paginationFields,
  slicePage,
  splitWindow,
} from './pagination';

describe('paginationFields', () => {
  const fields = paginationFields(200, 50);

  it('по умолчанию — первая страница размера def', () => {
    expect(fields.limit.parse(undefined)).toBe(50);
    expect(fields.offset.parse(undefined)).toBe(0);
  });

  it('параметры запроса приводятся из строк', () => {
    expect(fields.limit.parse('20')).toBe(20);
    expect(fields.offset.parse('40')).toBe(40);
  });

  it('размер страницы ограничен, дробные и отрицательные значения отклоняются', () => {
    expect(fields.limit.safeParse(201).success).toBe(false);
    expect(fields.limit.safeParse(0).success).toBe(false);
    expect(fields.offset.safeParse(-1).success).toBe(false);
    expect(fields.offset.safeParse(1.5).success).toBe(false);
  });
});

describe('pageCount', () => {
  it('делит с округлением вверх, пустой список — 0 страниц', () => {
    expect(pageCount(0, 20)).toBe(0);
    expect(pageCount(1, 20)).toBe(1);
    expect(pageCount(20, 20)).toBe(1);
    expect(pageCount(21, 20)).toBe(2);
  });
});

describe('clampPageOffset', () => {
  it('существующую страницу не меняет', () => {
    expect(clampPageOffset(0, 45, 20)).toBe(0);
    expect(clampPageOffset(20, 45, 20)).toBe(20);
    expect(clampPageOffset(40, 45, 20)).toBe(40);
  });

  it('страница за концом списка откатывается на последнюю существующую', () => {
    expect(clampPageOffset(60, 45, 20)).toBe(40);
    expect(clampPageOffset(20, 20, 20)).toBe(0);
  });

  it('пустой список и отрицательный сдвиг — первая страница', () => {
    expect(clampPageOffset(40, 0, 20)).toBe(0);
    expect(clampPageOffset(-5, 10, 20)).toBe(0);
  });
});

describe('pageRange', () => {
  it('нумерует показанные строки с единицы', () => {
    expect(pageRange(0, 20, 45)).toEqual({ from: 1, to: 20 });
    expect(pageRange(20, 20, 45)).toEqual({ from: 21, to: 40 });
    expect(pageRange(40, 20, 45)).toEqual({ from: 41, to: 45 });
  });

  it('пустая выдача и страница за концом списка — нули', () => {
    expect(pageRange(0, 20, 0)).toEqual({ from: 0, to: 0 });
    expect(pageRange(40, 20, 20)).toEqual({ from: 0, to: 0 });
  });
});

describe('slicePage', () => {
  const rows = [1, 2, 3, 4, 5];

  it('выдаёт строки только своей страницы, без пропусков и дублей', () => {
    expect(slicePage(rows, 0, 2)).toEqual([1, 2]);
    expect(slicePage(rows, 2, 2)).toEqual([3, 4]);
    expect(slicePage(rows, 4, 2)).toEqual([5]);
  });

  it('страница за концом списка пуста', () => {
    expect(slicePage(rows, 10, 2)).toEqual([]);
  });
});

describe('splitWindow', () => {
  it('окно целиком в первом сегменте', () => {
    expect(splitWindow(1, 3, 10)).toEqual({ first: { skip: 1, take: 3 }, second: null });
  });

  it('окно на стыке делится между сегментами', () => {
    expect(splitWindow(2, 4, 5)).toEqual({
      first: { skip: 2, take: 3 },
      second: { skip: 0, take: 1 },
    });
    expect(splitWindow(0, 20, 5)).toEqual({
      first: { skip: 0, take: 5 },
      second: { skip: 0, take: 15 },
    });
  });

  it('окно целиком во втором сегменте', () => {
    expect(splitWindow(10, 20, 5)).toEqual({ first: null, second: { skip: 5, take: 20 } });
    expect(splitWindow(5, 20, 5)).toEqual({ first: null, second: { skip: 0, take: 20 } });
  });

  it('окно за концом первого сегмента не заимствует из него лишнего', () => {
    expect(splitWindow(20, 20, 25)).toEqual({
      first: { skip: 20, take: 5 },
      second: { skip: 0, take: 15 },
    });
  });

  it('склейка сегментов окна без пропусков и дублей', () => {
    const lots = [
      ...Array.from({ length: 5 }, (_, i) => `p${i}`),
      ...Array.from({ length: 8 }, (_, i) => `c${i}`),
    ];
    for (let offset = 0; offset < lots.length; offset += 3) {
      const window = splitWindow(offset, 3, 5);
      const got = [
        ...(window.first
          ? lots.slice(window.first.skip, window.first.skip + window.first.take)
          : []),
        ...(window.second
          ? lots.slice(5 + window.second.skip, 5 + window.second.skip + window.second.take)
          : []),
      ];
      expect(got).toEqual(lots.slice(offset, offset + 3));
    }
  });
});
