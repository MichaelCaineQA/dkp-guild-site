import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { RosterTabs } from './controls';
import {
  PanelTabs,
  TABS_CONTAINER_CLASS,
  TABS_ITEM_CLASS,
  tabKeyAfter,
  tabsItemStateClass,
  type TabItem,
} from './tabs';

type Key = 'one' | 'two' | 'three';

const ITEMS: Array<TabItem<Key>> = [
  { key: 'one', label: 'Первый' },
  { key: 'two', label: 'Второй' },
  { key: 'three', label: 'Третий' },
];

function Harness({ initial = 'one' }: { initial?: Key }) {
  const [value, setValue] = useState<Key>(initial);
  return (
    <PanelTabs items={ITEMS} value={value} onChange={setValue} label="Разделы проверки">
      {(key) => <p>Панель: {key}</p>}
    </PanelTabs>
  );
}

const classes = (node: Element) => node.className.split(/\s+/);

afterEach(() => {
  cleanup();
});

describe('PanelTabs: выбранное состояние и панель (#387)', () => {
  it('выбранная вкладка доступна с Tab, остальные — только стрелками; выбор сообщён aria-selected', () => {
    render(<Harness />);

    const list = screen.getByRole('tablist', { name: 'Разделы проверки' });
    const tabs = within(list).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Первый', 'Второй', 'Третий']);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    // roving tabindex: в Tab-порядок входит только выбранная
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    expect(tabs.every((tab) => tab.getAttribute('type') === 'button')).toBe(true);
  });

  it('каждая вкладка указывает на существующую панель, панель названа своей вкладкой', () => {
    render(<Harness initial="two" />);

    for (const tab of screen.getAllByRole('tab')) {
      const panelId = tab.getAttribute('aria-controls');
      expect(panelId).toBeTruthy();
      const panel = document.getElementById(panelId!);
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
    }
    const shown = screen.getAllByRole('tabpanel');
    expect(shown).toHaveLength(1);
    expect(shown[0]!.textContent).toBe('Панель: two');
  });

  it('клик выбирает вкладку и показывает её панель', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('tab', { name: 'Третий' }));

    expect(screen.getByRole('tab', { name: 'Третий' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Первый' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('Панель: three')).toBeDefined();
    expect(screen.queryByText('Панель: one')).toBeNull();
  });
});

describe('PanelTabs: клавиатура (roving tabindex)', () => {
  it('стрелка вправо выбирает следующую вкладку и переводит фокус', () => {
    render(<Harness />);
    const first = screen.getByRole('tab', { name: 'Первый' });
    first.focus();

    fireEvent.keyDown(first, { key: 'ArrowRight' });

    const second = screen.getByRole('tab', { name: 'Второй' });
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(second);
    expect(screen.getByText('Панель: two')).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Первый' }).tabIndex).toBe(-1);
    fireEvent.keyDown(second, { key: 'ArrowRight' });
    expect(screen.getByText('Панель: three')).toBeDefined();
  });

  it('стрелка влево с первой вкладки обходит список по кругу; Home и End — к краям', () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Первый' }), { key: 'ArrowLeft' });
    expect(screen.getByText('Панель: three')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Третий' }));

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Третий' }), { key: 'Home' });
    expect(screen.getByText('Панель: one')).toBeDefined();

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Первый' }), { key: 'End' });
    expect(screen.getByText('Панель: three')).toBeDefined();
  });

  it('прочие клавиши выбор не меняют', () => {
    render(<Harness />);
    const first = screen.getByRole('tab', { name: 'Первый' });

    fireEvent.keyDown(first, { key: 'a' });
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.keyDown(first, { key: ' ' });

    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Панель: one')).toBeDefined();
  });
});

describe('tabKeyAfter', () => {
  const keys = ['a', 'b', 'c'] as const;

  it('одна вкладка: стрелки остаются на ней', () => {
    expect(tabKeyAfter(['a'], 'a', 'ArrowRight')).toBe('a');
    expect(tabKeyAfter(['a'], 'a', 'ArrowLeft')).toBe('a');
  });

  it('пустой список и неизвестная клавиша не дают выбора', () => {
    expect(tabKeyAfter([], '' as never, 'ArrowRight')).toBeNull();
    expect(tabKeyAfter(keys, 'a', 'PageDown')).toBeNull();
  });
});

describe('PanelTabs: общий вид вкладок (#387)', () => {
  it('подсветка активного пункта, видимый фокус и плавный переход, отключаемый при уменьшенном движении', () => {
    render(<Harness />);
    const active = screen.getByRole('tab', { name: 'Первый' });
    const idle = screen.getByRole('tab', { name: 'Второй' });

    expect(classes(active)).toEqual(expect.arrayContaining(['bg-accent-soft', 'text-accent']));
    expect(classes(idle)).not.toContain('bg-accent-soft');
    for (const tab of [active, idle]) {
      // короткий плавный переход подсветки…
      expect(classes(tab)).toEqual(expect.arrayContaining(['transition-all', 'duration-200']));
      // …отключаемый системной настройкой уменьшенного движения
      expect(classes(tab)).toContain('motion-reduce:transition-none');
      // видимый фокус с клавиатуры
      expect(classes(tab)).toEqual(
        expect.arrayContaining(['focus-visible:ring-2', 'focus-visible:ring-accent']),
      );
    }
  });

  it('два списка на экране получают разные id — панели не пересекаются', () => {
    render(
      <>
        <Harness />
        <Harness />
      </>,
    );

    const ids = screen
      .getAllByRole('tab')
      .map((tab) => tab.getAttribute('aria-controls') ?? tab.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const tab of screen.getAllByRole('tab')) {
      expect(document.getElementById(tab.getAttribute('aria-controls')!)).not.toBeNull();
    }
  });

  it('ссылки «Состава гильдии» используют те же контейнер, пункт и подсветку', () => {
    render(
      <>
        <RosterTabs current="kp" />
        <Harness />
      </>,
    );

    const nav = screen.getByRole('navigation', { name: 'Вкладки состава' });
    const list = screen.getByRole('tablist', { name: 'Разделы проверки' });
    expect(classes(nav)).toEqual(expect.arrayContaining(TABS_CONTAINER_CLASS.split(' ')));
    expect(classes(list)).toEqual(expect.arrayContaining(TABS_CONTAINER_CLASS.split(' ')));

    const currentLink = within(nav).getByRole('link', { name: 'КП' });
    const activeTab = within(list).getByRole('tab', { name: 'Первый' });
    for (const node of [currentLink, activeTab]) {
      expect(classes(node)).toEqual(expect.arrayContaining(TABS_ITEM_CLASS.split(' ')));
      expect(classes(node)).toEqual(expect.arrayContaining(tabsItemStateClass(true).split(' ')));
    }
    expect(classes(within(nav).getByRole('link', { name: 'Пак' }))).toEqual(
      expect.arrayContaining(tabsItemStateClass(false).split(' ')),
    );
  });
});
