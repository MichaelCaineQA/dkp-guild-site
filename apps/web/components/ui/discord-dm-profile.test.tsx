import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { DiscordDmProfileCard } from './discord-dm-profile';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const initial = {
  available: true,
  outbid: false,
  won: false,
  wish: false,
  lotEnding: false,
  eventReminder: false,
  blocked: false,
  delivered: false,
  testStatus: null,
};
const testButton = 'Отправить тестовое сообщение';

it('показывает пять выключенных подписок и сохраняет их независимо', async () => {
  vi.mocked(api).mockResolvedValueOnce(initial).mockResolvedValue({ ok: true });
  render(<DiscordDmProfileCard />);
  const outbid = await screen.findByRole<HTMLInputElement>('switch', {
    name: 'Мою ставку перебили',
  });
  const won = screen.getByRole<HTMLInputElement>('switch', { name: 'Я выиграл лот' });
  expect(outbid.checked).toBe(false);
  expect(won.checked).toBe(false);
  for (const name of [
    'Выставили желаемый предмет',
    'Лот скоро закончится',
    'Напоминать о моих ивентах',
  ]) {
    expect(screen.getByRole<HTMLInputElement>('switch', { name }).checked).toBe(false);
  }

  fireEvent.click(outbid);
  fireEvent.change(screen.getByLabelText('Причина изменения'), {
    target: { value: 'Слежу за ставкой' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить подписки' }));
  await screen.findByText('Подписки сохранены.');
  expect(api).toHaveBeenCalledWith('/discord/profile/preferences', {
    method: 'PATCH',
    body: JSON.stringify({
      outbid: true,
      won: false,
      wish: false,
      lotEnding: false,
      eventReminder: false,
      reason: 'Слежу за ставкой',
    }),
  });
  expect(outbid.checked).toBe(true);
  expect(won.checked).toBe(false);
});

it('проверяет доставку без подписок, показывает закрытую личку и позволяет повторить тест', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({ id: 'test-1' })
    .mockResolvedValueOnce({ ...initial, blocked: true, testStatus: 'FAILED' })
    .mockResolvedValueOnce({ id: 'test-2' })
    .mockResolvedValueOnce({ ...initial, delivered: true, testStatus: 'SENT' });
  render(<DiscordDmProfileCard />);
  const button = await screen.findByRole<HTMLButtonElement>('button', { name: testButton });
  expect(button.disabled).toBe(false);
  vi.useFakeTimers();

  await act(async () => fireEvent.click(button));
  expect(screen.getByText('Тестовое сообщение ожидает отправки.')).toBeDefined();
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenLastCalledWith('/discord/profile/test', { method: 'POST' });
  await act(async () => vi.advanceTimersByTimeAsync(2000));

  expect(screen.getByText(/Настройки конфиденциальности/)).toBeDefined();
  expect(button.disabled).toBe(false);
  await act(async () => fireEvent.click(button));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(screen.queryByText(/Настройки конфиденциальности/)).toBeNull();
  expect(screen.getByText('Тестовое сообщение отправлено.')).toBeDefined();
});

it.each([403, null])('скрывает карточку без доступа (%s)', async (status) => {
  if (status) vi.mocked(api).mockRejectedValue({ status });
  else vi.mocked(api).mockResolvedValue({ ...initial, available: false });
  const { container } = render(<DiscordDmProfileCard />);
  await waitFor(() => expect(api).toHaveBeenCalledWith('/discord/profile'));
  expect(container.childElementCount).toBe(0);
});
