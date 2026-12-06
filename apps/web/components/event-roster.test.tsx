import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { EventRoster } from './event-roster';
vi.mock('../lib/api', () => ({ api: vi.fn() }));

describe('Состав события', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);
  it('показывает состав и сворачивает группы со счётчиками', async () => {
    vi.mocked(api).mockResolvedValue([
      {
        id: 'a',
        nickname: 'Игрок',
        rank: 'MEMBER',
        weapons: ['STAFF', 'WAND'],
        combatRole: 'HEALER',
        kpId: 'k',
        kpName: 'КП',
        packId: 'p',
        packName: 'Пак',
        gearScore: 3000,
        attending: false,
      },
    ]);
    render(<EventRoster eventId="e" />);
    expect(await screen.findByText('Игрок')).toBeTruthy();
    expect(screen.getByText('КП — Будут 0 из 1')).toBeTruthy();
    expect(screen.getByText(/GS 3000/)).toBeTruthy();
    fireEvent.click(screen.getByText('КП — Будут 0 из 1'));
    expect(screen.getByText('КП — Будут 0 из 1').closest('details')?.open).toBe(false);
  });
  it('сообщает об ошибке загрузки', async () => {
    vi.mocked(api).mockRejectedValue(new Error('ошибка'));
    render(<EventRoster eventId="e" />);
    expect(await screen.findByText('Не удалось загрузить состав')).toBeTruthy();
  });
  it('пустой состав показывает сообщение без полос прогресса', async () => {
    vi.mocked(api).mockResolvedValue([]);
    render(<EventRoster eventId="e" />);
    expect(await screen.findByText('Нет приглашённых участников')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
  it('счётчик КП включает участника без пака', async () => {
    const base = {
      rank: 'MEMBER',
      weapons: ['STAFF', 'WAND'],
      combatRole: 'HEALER',
      kpId: 'k',
      kpName: 'КП',
      gearScore: null,
    };
    vi.mocked(api).mockResolvedValue([
      { ...base, id: '1', nickname: 'Аня', packId: 'p', packName: 'Пак', attending: true },
      { ...base, id: '2', nickname: 'Борис', packId: null, packName: null, attending: false },
    ]);
    render(<EventRoster eventId="e" />);
    expect(await screen.findByText('КП — Будут 1 из 2')).toBeTruthy();
    expect(screen.getByText('Без пака — Будут 0 из 1')).toBeTruthy();
  });
  it('сначала показывает идущих по нику и считает прогресс', async () => {
    const base = {
      rank: 'MEMBER',
      weapons: ['STAFF', 'WAND'],
      combatRole: 'HEALER',
      kpId: 'k',
      kpName: 'КП',
      packId: 'p',
      packName: 'Пак',
      gearScore: null,
    };
    vi.mocked(api).mockResolvedValue([
      { ...base, id: '1', nickname: 'Аня', attending: false },
      { ...base, id: '2', nickname: 'Яна', attending: true },
      { ...base, id: '3', nickname: 'Борис', attending: true },
    ]);
    render(<EventRoster eventId="e" />);
    await screen.findByText('Борис');
    expect(screen.getAllByRole('progressbar').map((p) => p.getAttribute('value'))).toEqual([
      '2',
      '2',
    ]);
    expect(
      [...document.querySelectorAll('li')].map((li) =>
        li.querySelector('a')?.getAttribute('aria-label'),
      ),
    ).toEqual(['Профиль: Борис', 'Профиль: Яна', 'Профиль: Аня']);
  });

  it('переносит содержимое пака целиком, сохраняя порядок и фактические границы страниц', async () => {
    const base = {
      rank: 'MEMBER',
      weapons: ['STAFF'],
      combatRole: 'HEALER',
      kpId: 'k',
      kpName: 'КП',
      gearScore: null,
      attending: false,
    };
    const packA = Array.from({ length: 17 }, (_, index) => ({
      ...base,
      id: `a${index}`,
      nickname: `А${String(index).padStart(2, '0')}`,
      packId: 'a',
      packName: 'Пак А',
      attending: index < 3,
    }));
    const packB = Array.from({ length: 5 }, (_, index) => ({
      ...base,
      id: `b${index}`,
      nickname: `Б${String(index).padStart(2, '0')}`,
      packId: 'b',
      packName: 'Пак Б',
    }));
    const packC = Array.from({ length: 15 }, (_, index) => ({
      ...base,
      id: `c${index}`,
      nickname: `В${String(index).padStart(2, '0')}`,
      packId: 'c',
      packName: 'Пак В',
    }));
    const packD = [{ ...base, id: 'd1', nickname: 'Г01', packId: 'd', packName: 'Пак Г' }];
    vi.mocked(api).mockResolvedValue([...packA, ...packB, ...packC, ...packD]);
    render(<EventRoster eventId="e" />);

    expect(await screen.findByText('А00')).toBeTruthy();
    expect(screen.getByText('КП — Будут 3 из 38')).toBeTruthy();
    expect(screen.getByText('Пак А — Будут 3 из 17')).toBeTruthy();
    expect(screen.queryByText('Пак Б — Будут 0 из 5')).toBeNull();
    expect(screen.queryByText('Б00')).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Страницы: Участники ивента' });
    expect(nav.textContent).toContain('1–17 из 38 · Страница 1 из 3');

    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));

    expect(await screen.findByText('Б00')).toBeTruthy();
    expect(screen.getByText('Б04')).toBeTruthy();
    expect(screen.getByText('В14')).toBeTruthy();
    expect(screen.queryByText('Г01')).toBeNull();
    expect(screen.queryByText('А00')).toBeNull();
    expect(nav.textContent).toContain('18–37 из 38 · Страница 2 из 3');

    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
    expect(await screen.findByText('Г01')).toBeTruthy();
    expect(screen.queryByText('В14')).toBeNull();
    expect(nav.textContent).toContain('38–38 из 38 · Страница 3 из 3');
    expect(within(nav).getByRole('button', { name: 'Далее' })).toHaveProperty('disabled', true);
    fireEvent.click(within(nav).getByRole('button', { name: 'Назад' }));
    expect(await screen.findByText('Б00')).toBeTruthy();
  });
});
