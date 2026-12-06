import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemPicker } from './item-picker';
import type { ItemOption } from '@dkp/shared';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));

const option = (
  id: string,
  name: string,
  rarity: string | null,
  iconPath: string | null = null,
): ItemOption => ({
  id,
  name,
  rarity,
  isArchboss: false,
  iconPath,
});

const ITEMS: ItemOption[] = [
  option('rare', 'Клинок рассвета', 'Редкий'),
  option('epic3', 'Дуга энтропии Каланты', 'Эпический 3'),
  option('legendary', 'Зов глубин', 'Легендарный'),
  option('star', 'Штаны бесчисленных звёзд', 'Эпический 3'),
];

describe('ItemPicker: выбор предмета с поиском', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('показывает все предметы в раскрытом списке, отсортированные по редкости', () => {
    render(
      <ItemPicker items={ITEMS} value="" onChange={vi.fn()} ariaLabel="Предмет из справочника" />,
    );
    fireEvent.focus(screen.getByRole('combobox'));
    const options = screen.getAllByRole('option');
    expect(options.map((node) => node.textContent)).toEqual([
      'Зов глубинЛегендарный',
      'Дуга энтропии КалантыЭпический 3',
      'Штаны бесчисленных звёздЭпический 3',
      'Клинок рассветаРедкий',
    ]);
  });

  it('фильтрует по вхождению без учёта регистра и «ё»', () => {
    render(
      <ItemPicker items={ITEMS} value="" onChange={vi.fn()} ariaLabel="Предмет из справочника" />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'звезд' } });
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain('Штаны бесчисленных звёзд');
  });

  it('выбирает по клику и показывает выбранное после закрытия', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ItemPicker items={ITEMS} value="" onChange={onChange} ariaLabel="Предмет из справочника" />,
    );
    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Дуга энтропии Каланты/ }));
    expect(onChange).toHaveBeenCalledWith('epic3');

    rerender(
      <ItemPicker
        items={ITEMS}
        value="epic3"
        onChange={onChange}
        ariaLabel="Предмет из справочника"
      />,
    );
    expect(screen.getByText(/Выбрано:/).textContent).toContain('Дуга энтропии Каланты');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Enter выбирает первый результат поиска', () => {
    const onChange = vi.fn();
    render(
      <ItemPicker items={ITEMS} value="" onChange={onChange} ariaLabel="Предмет из справочника" />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'клинок' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('rare');
  });

  it('Esc закрывает список, но оставляет диалог открытым', () => {
    render(
      <ItemPicker items={ITEMS} value="" onChange={vi.fn()} ariaLabel="Предмет из справочника" />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('ограничивает список 50 строками с подсказкой уточнить поиск', () => {
    const many: ItemOption[] = Array.from({ length: 60 }, (_, i) =>
      option(`id-${i}`, `Предмет номер ${i}`, 'Эпический 1'),
    );
    render(
      <ItemPicker items={many} value="" onChange={vi.fn()} ariaLabel="Предмет из справочника" />,
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getAllByRole('option')).toHaveLength(50);
    expect(screen.getByText(/Уточните поиск — показаны первые 50 из 60/)).toBeTruthy();
  });

  it('пустой результат поиска — «Ничего не найдено»', () => {
    render(
      <ItemPicker items={ITEMS} value="" onChange={vi.fn()} ariaLabel="Предмет из справочника" />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'абракадабра' } });
    expect(screen.getByText('Ничего не найдено')).toBeTruthy();
    expect(screen.queryByRole('option')).toBeNull();
  });
});
