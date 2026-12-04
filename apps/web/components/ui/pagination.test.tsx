import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pagination, LoadError } from './pagination';
import { Card } from './layout';

afterEach(cleanup);

describe('Pagination', () => {
  it('показывает диапазон, номер страницы и название списка', () => {
    render(<Pagination offset={20} limit={20} total={45} onChange={() => {}} label="Лоты" />);
    expect(screen.getByText('21–40 из 45 · Страница 2 из 3')).toBeDefined();
    expect(screen.getByRole('navigation', { name: 'Страницы: Лоты' })).toBeDefined();
  });

  it('на первой странице «Назад» недоступна, «Далее» открывает следующую', () => {
    const onChange = vi.fn();
    render(<Pagination offset={0} limit={20} total={45} onChange={onChange} label="Лоты" />);
    expect((screen.getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(onChange).toHaveBeenCalledWith(20);
  });

  it('на последней странице «Далее» недоступна, «Назад» возвращает на предыдущую', () => {
    const onChange = vi.fn();
    render(<Pagination offset={40} limit={20} total={45} onChange={onChange} label="Лоты" />);
    expect((screen.getByRole('button', { name: 'Далее' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(onChange).toHaveBeenCalledWith(20);
  });

  it('пустая выдача: обе кнопки недоступны', () => {
    render(<Pagination offset={0} limit={20} total={0} onChange={() => {}} label="Лоты" />);
    expect(screen.getByText('Записей нет')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('button', { name: 'Далее' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('единственная страница скрывается только по hideOnSinglePage', () => {
    const { rerender } = render(
      <Pagination
        offset={0}
        limit={20}
        total={5}
        onChange={() => {}}
        label="Лоты"
        hideOnSinglePage
      />,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    rerender(<Pagination offset={0} limit={20} total={5} onChange={() => {}} label="Лоты" />);
    expect(screen.getByRole('navigation', { name: 'Страницы: Лоты' })).toBeDefined();
  });

  it('после смены страницы фокус возвращается к началу списка', () => {
    render(
      <>
        <Card id="lots" focusAnchor>
          Список
        </Card>
        <Pagination
          offset={20}
          limit={20}
          total={45}
          onChange={() => {}}
          label="Лоты"
          anchorId="lots"
        />
      </>,
    );
    const next = screen.getByRole('button', { name: 'Далее' });
    next.focus();
    fireEvent.click(next);
    expect(document.activeElement).toBe(document.getElementById('lots'));
  });

  it('выбор размера страницы вызывает onLimitChange', () => {
    const onLimitChange = vi.fn();
    render(
      <Pagination
        offset={0}
        limit={50}
        total={100}
        onChange={() => {}}
        label="Аудит"
        pageSizeOptions={[10, 50, 100]}
        onLimitChange={onLimitChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Записей на странице'), { target: { value: '10' } });
    expect(onLimitChange).toHaveBeenCalledWith(10);
  });
});

describe('LoadError', () => {
  it('объявляет ошибку и предлагает повтор', () => {
    const onRetry = vi.fn();
    render(<LoadError message="Не удалось загрузить список" onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain('Не удалось загрузить список');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('без повтора показывает только текст', () => {
    render(<LoadError message="Нет соединения" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
