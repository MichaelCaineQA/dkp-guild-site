import type { CreateEventSeriesInput } from './schedule';

const weekdays = [
  'воскресенье',
  'понедельник',
  'вторник',
  'среду',
  'четверг',
  'пятницу',
  'субботу',
];
const masculineWeekdays = ['понедельник', 'вторник', 'четверг'];
const weekdayPrefixes = ['каждое', 'каждый', 'каждый', 'каждую', 'каждый', 'каждую', 'каждую'];
const pluralRules = new Intl.PluralRules('ru');
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'long', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('ru', { month: 'long', timeZone: 'UTC' });

function intervalText(interval: number, forms: [string, string, string]): string {
  const plural = pluralRules.select(interval);
  return `каждые ${interval} ${forms[plural === 'one' ? 0 : plural === 'few' ? 1 : 2]}`;
}

function monthPattern(anchor: Date, pattern: CreateEventSeriesInput['monthPattern']): string {
  const day = anchor.getUTCDate();
  if (pattern === 'DATE') return `${day}-е число`;
  const weekday = new Intl.DateTimeFormat('ru', { weekday: 'long', timeZone: 'UTC' }).format(
    anchor,
  );
  const ending =
    weekday === 'воскресенье' ? 'ее' : masculineWeekdays.includes(weekday) ? 'ий' : 'яя';
  if (pattern === 'LAST') return `последн${ending} ${weekday}`;
  const ordinal = Math.ceil(day / 7);
  const suffix = weekday === 'воскресенье' ? 'е' : masculineWeekdays.includes(weekday) ? 'й' : 'я';
  return `${ordinal}-${suffix} ${weekday}`;
}

function recurrence(input: SeriesRule, anchor: Date): string {
  const { interval } = input;
  switch (input.repeat) {
    case 'DAILY':
      return interval === 1 ? 'каждый день' : intervalText(interval, ['день', 'дня', 'дней']);
    case 'WEEKDAYS':
      return 'по будням';
    case 'WEEKLY': {
      const selected = new Set(input.weekdays.length ? input.weekdays : [anchor.getUTCDay()]);
      const days = [1, 2, 3, 4, 5, 6, 0].filter((day) => selected.has(day));
      const prefix = days.every((day) => weekdayPrefixes[day] === weekdayPrefixes[days[0]])
        ? `${weekdayPrefixes[days[0]]} `
        : '';
      const names = days.map(
        (day) => `${prefix ? '' : `${weekdayPrefixes[day]} `}${weekdays[day]}`,
      );
      const list = new Intl.ListFormat('ru').format(names);
      return interval === 1
        ? `${prefix}${list}`
        : `${intervalText(interval, ['неделю', 'недели', 'недель'])} (${prefix}${list})`;
    }
    case 'MONTHLY': {
      const pattern = monthPattern(anchor, input.monthPattern);
      if (interval > 1)
        return `${intervalText(interval, ['месяц', 'месяца', 'месяцев'])} (${pattern})`;
      return input.monthPattern === 'DATE' ? `каждое ${pattern} месяца` : `${pattern} месяца`;
    }
    case 'YEARLY': {
      const period = interval === 1 ? 'каждый год' : intervalText(interval, ['год', 'года', 'лет']);
      return `${period} (${monthPattern(anchor, input.monthPattern)}, ${monthFormat.format(anchor)})`;
    }
  }
}

type SeriesRule = Pick<
  CreateEventSeriesInput,
  | 'startsAt'
  | 'repeat'
  | 'interval'
  | 'weekdays'
  | 'monthPattern'
  | 'until'
  | 'offsetMinutes'
  | 'untilOffsetMinutes'
>;

/** Форматирует правило в календаре создателя серии. */
export function formatSeriesAnnouncementRule(input: SeriesRule): string {
  const anchor = new Date(+input.startsAt + input.offsetMinutes * 60_000);
  const time = anchor.toISOString().slice(11, 16);
  const end = input.until
    ? `Серия до ${dateFormat.format(new Date(+input.until + (input.untilOffsetMinutes ?? input.offsetMinutes) * 60_000))}`
    : 'Серия без даты окончания';
  return `Повторяется: ${recurrence(input, anchor)} в ${time}\n${end}`;
}
