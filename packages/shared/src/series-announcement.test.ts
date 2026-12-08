import { describe, expect, it } from 'vitest';
import { formatSeriesAnnouncementRule } from './series-announcement';

const rule: Parameters<typeof formatSeriesAnnouncementRule>[0] = {
  startsAt: new Date('2026-12-07T22:00:00Z'),
  offsetMinutes: 180,
  repeat: 'WEEKLY',
  interval: 1,
  weekdays: [],
  monthPattern: 'DATE',
  until: null,
};

describe('formatSeriesAnnouncementRule', () => {
  it.each<[Partial<typeof rule>, string]>([
    [{ repeat: 'DAILY' }, 'каждый день'],
    [{ repeat: 'DAILY', interval: 5 }, 'каждые 5 дней'],
    [{ repeat: 'WEEKDAYS' }, 'по будням'],
    [{}, 'каждый вторник'],
    [{ weekdays: [4, 2, 4] }, 'каждый вторник и четверг'],
    [{ weekdays: [2, 3], interval: 2 }, 'каждые 2 недели (каждый вторник и каждую среду)'],
    [{ repeat: 'MONTHLY' }, 'каждое 8-е число месяца'],
    [{ repeat: 'MONTHLY', monthPattern: 'ORDINAL', interval: 3 }, 'каждые 3 месяца (2-й вторник)'],
    [
      { repeat: 'MONTHLY', monthPattern: 'LAST', startsAt: new Date('2026-12-24T22:00:00Z') },
      'последняя пятница месяца',
    ],
    [{ repeat: 'YEARLY' }, 'каждый год (8-е число, декабрь)'],
    [
      { repeat: 'YEARLY', monthPattern: 'LAST', interval: 5 },
      'каждые 5 лет (последний вторник, декабрь)',
    ],
  ])('describes %j in the creator’s calendar', (options, expected) => {
    expect(formatSeriesAnnouncementRule({ ...rule, ...options })).toBe(
      `Повторяется: ${expected} в 01:00\nСерия без даты окончания`,
    );
  });

  it('uses the supplied offset on the final day when it differs from the start offset', () => {
    expect(
      formatSeriesAnnouncementRule({
        ...rule,
        until: new Date('2027-01-15T21:59:59.999Z'),
        untilOffsetMinutes: 120,
      }),
    ).toBe('Повторяется: каждый вторник в 01:00\nСерия до 15 января 2027 г.');
  });

  it('uses the start offset for older inputs without a separate end offset', () => {
    expect(formatSeriesAnnouncementRule({ ...rule, until: new Date('2026-12-30T22:00:00Z') })).toBe(
      'Повторяется: каждый вторник в 01:00\nСерия до 31 декабря 2026 г.',
    );
  });
});
