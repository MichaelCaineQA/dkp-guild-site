import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventCard } from './event-card';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({ api: vi.fn() }));
vi.mock('./session-context', () => ({
  useSession: () => ({ user: { memberId: 'm', rank: 'MEMBER' } }),
}));
vi.mock('./checkin-panels', () => ({
  CheckInPanel: () => <div data-testid="checkin-panel" />,
  RaidLeadCodePanel: () => <div data-testid="raidlead-code-panel" />,
}));
vi.mock('./absent-members-panel', () => ({
  AbsentMembersPanel: () => <div data-testid="absent-panel" />,
}));
vi.mock('./event-roster', () => ({ EventRoster: () => <div data-testid="event-roster" /> }));
vi.mock('./event-participation', () => ({
  EventParticipation: () => <div data-testid="event-participation" />,
}));
vi.mock('./event-signups', () => ({
  EventSignups: () => <div data-testid="event-signups" />,
}));

const baseEvent = {
  scope: 'GUILD' as const,
  kpId: null,
  packId: null,
  scopeName: 'Вся гильдия',
  id: 'e',
  name: 'Таргон',
  eventTypeId: 'et-1',
  eventTypeName: 'Гильдбосс',
  mode: 'PVE' as const,
  participation: 'VOLUNTARY' as const,
  status: 'PLANNED',
  startsAt: '2030-01-01T17:00:00Z',
  endsAt: '2030-01-01T19:00:00Z',
  dkpReward: 0,
  raidLeadId: 'm',
  creatorId: 'm',
  raidLeadName: 'Организатор',
  place: null,
  notes: null,
};

function renderCard(canConduct = true) {
  return render(
    <EventCard
      event={baseEvent}
      gameTime={null}
      canManage
      canConduct={canConduct}
      onClose={vi.fn()}
      onChanged={vi.fn()}
    />,
  );
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async () => ({}));
});
afterEach(cleanup);

it('у добровольного ивента метка, набор вместо участия/состава, без чек-ина и проведения (#354)', () => {
  renderCard();
  expect(screen.getByText('Добровольный')).toBeDefined();
  expect(screen.getByTestId('event-signups')).toBeDefined();
  expect(screen.queryByTestId('event-participation')).toBeNull();
  expect(screen.queryByTestId('event-roster')).toBeNull();
  expect(screen.queryByTestId('checkin-panel')).toBeNull();
  expect(screen.queryByTestId('raidlead-code-panel')).toBeNull();
  expect(screen.queryByTestId('absent-panel')).toBeNull();
  expect(screen.queryByText('Плата ДКП')).toBeNull();
  expect(screen.queryByText('Страница проведения')).toBeNull();
  expect(screen.queryByText('Изменить состав')).toBeNull();
});

it('обязательный ивент сохраняет прежние блоки и действия (#354)', () => {
  render(
    <EventCard
      event={{ ...baseEvent, participation: 'MANDATORY', dkpReward: 10 }}
      gameTime={null}
      canManage
      canConduct
      onClose={vi.fn()}
      onChanged={vi.fn()}
    />,
  );
  expect(screen.queryByText('Добровольный')).toBeNull();
  expect(screen.queryByTestId('event-signups')).toBeNull();
  expect(screen.getByTestId('event-participation')).toBeDefined();
  expect(screen.getByTestId('event-roster')).toBeDefined();
  expect(screen.getByTestId('checkin-panel')).toBeDefined();
  expect(screen.getByText('Плата ДКП')).toBeDefined();
  expect(screen.getByText('Страница проведения')).toBeDefined();
});

it('добровольный: старт и завершение остаются, без сообщений про окно кода', async () => {
  renderCard();
  const { fireEvent } = await import('@testing-library/react');
  fireEvent.click(screen.getByRole('button', { name: 'Начать ивент' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Начать' }));
  await screen.findByText('Ивент начат');
  expect(screen.queryByText(/окно стартового кода/)).toBeNull();
});
