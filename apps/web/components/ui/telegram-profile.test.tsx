import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { TelegramProfileCard } from './telegram-profile';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const disconnected = {
  available: true,
  status: 'DISCONNECTED',
  outbid: false,
  won: false,
  botUrl: null,
  confirmationCode: null,
  testStatus: null,
};

it('does not render when the API is unavailable', async () => {
  vi.mocked(api).mockResolvedValue({ ...disconnected, available: false });
  const { container } = render(<TelegramProfileCard />);
  await waitFor(() => expect(api).toHaveBeenCalledWith('/telegram/profile'));
  await waitFor(() => expect(container.childElementCount).toBe(0));
});

it('confirms with entered code and never displays API confirmationCode', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({
      ...disconnected,
      status: 'CONFIRMATION_PENDING',
      confirmationCode: '999999',
    })
    .mockResolvedValue({ ...disconnected, status: 'CONNECTED' });
  render(<TelegramProfileCard />);
  await screen.findByText(/Введите шестизначный код/);
  expect(screen.queryByText('999999')).toBeNull();
  fireEvent.change(screen.getByLabelText('Код подтверждения'), { target: { value: '12a3456' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), {
    target: { value: 'Привязываю аккаунт' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/telegram/profile/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ code: '123456', reason: 'Привязываю аккаунт' }),
      }),
    ),
  );
});

it('shows blocked recovery link and provides a test action without a body', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...disconnected, status: 'BLOCKED', botUrl: 'https://t.me/example' })
    .mockResolvedValue({ ...disconnected, status: 'BLOCKED' });
  render(<TelegramProfileCard />);
  const link = await screen.findByRole('link', { name: 'Открыть бота' });
  expect(link.getAttribute('href')).toBe('https://t.me/example');
  fireEvent.click(screen.getByRole('button', { name: 'Отправить тестовое сообщение' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/telegram/profile/test', { method: 'POST' }),
  );
});
