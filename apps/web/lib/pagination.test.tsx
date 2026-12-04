import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageParams, useClientPage, usePagedQuery } from './pagination';
import { api } from './api';

vi.mock('./api', () => ({ api: vi.fn() }));

type Row = { id: string };
const page = (ids: string[], total = ids.length) => ({
  entries: ids.map((id) => ({ id })),
  total,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.mocked(api).mockReset();
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('useClientPage', () => {
  const rows: Row[] = Array.from({ length: 45 }, (_, index) => ({ id: `r${index}` }));

  it('показывает свою страницу без пропусков и дублей', () => {
    const { result } = renderHook(() => useClientPage(rows, { limit: 20 }));
    expect(result.current.rows.map((row) => row.id)).toEqual(
      rows.slice(0, 20).map((row) => row.id),
    );
    act(() => result.current.setOffset(20));
    expect(result.current.rows.map((row) => row.id)).toEqual(
      rows.slice(20, 40).map((row) => row.id),
    );
    act(() => result.current.setOffset(40));
    expect(result.current.rows.map((row) => row.id)).toEqual(rows.slice(40).map((row) => row.id));
    expect(result.current.total).toBe(45);
  });

  it('смена фильтра открывает первую страницу', () => {
    const { result, rerender } = renderHook(
      ({ resetKey }: { resetKey: string }) => useClientPage(rows, { limit: 20, resetKey }),
      { initialProps: { resetKey: 'all' } },
    );
    act(() => result.current.setOffset(40));
    rerender({ resetKey: 'active' });
    expect(result.current.offset).toBe(0);
    // Сброс закреплён: возврат к прежнему фильтру не вспоминает третью страницу.
    rerender({ resetKey: 'all' });
    expect(result.current.offset).toBe(0);
    expect(result.current.rows.map((row) => row.id)).toEqual(
      rows.slice(0, 20).map((row) => row.id),
    );
  });

  it('после удаления последней строки остаётся существующая страница', () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: Row[] }) => useClientPage(list, { limit: 20 }),
      { initialProps: { list: rows } },
    );
    act(() => result.current.setOffset(40));
    rerender({ list: rows.slice(0, 40) });
    expect(result.current.offset).toBe(20);
    expect(result.current.rows).toHaveLength(20);
    rerender({ list: [] });
    expect(result.current.offset).toBe(0);
    expect(result.current.rows).toEqual([]);
  });
});

describe('usePagedQuery', () => {
  const url = (query: { limit: number; offset: number }) =>
    `/lots?limit=${query.limit}&offset=${query.offset}`;

  it('загружает первую страницу и сообщает состояние', async () => {
    vi.mocked(api).mockResolvedValue(page(['a', 'b'], 45));
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(api).toHaveBeenCalledWith('/lots?limit=20&offset=0');
    expect(result.current.entries.map((row) => row.id)).toEqual(['a', 'b']);
    expect(result.current.total).toBe(45);
    expect(result.current.pagination).toMatchObject({ offset: 0, limit: 20, total: 45 });
  });

  it('следующая страница запрашивается по кнопке навигации', async () => {
    vi.mocked(api).mockResolvedValue(page(['c'], 45));
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.pagination.onChange(20));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/lots?limit=20&offset=20'));
    expect(result.current.offset).toBe(20);
  });

  it('поздний ответ прежней страницы не перезаписывает показанную', async () => {
    const first = deferred<ReturnType<typeof page>>();
    const second = deferred<ReturnType<typeof page>>();
    vi.mocked(api).mockImplementation((path) =>
      path.endsWith('offset=0') ? first.promise : second.promise,
    );
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    act(() => result.current.pagination.onChange(20));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve(page(['new'], 40)));
    expect(result.current.entries.map((row) => row.id)).toEqual(['new']);
    await act(async () => first.resolve(page(['stale'], 40)));
    expect(result.current.entries.map((row) => row.id)).toEqual(['new']);
  });

  it('смена фильтра сразу просит первую страницу — без запроса со старым сдвигом', async () => {
    vi.mocked(api).mockResolvedValue(page(['x'], 100));
    const { result, rerender } = renderHook(
      ({ resetKey }: { resetKey: string }) =>
        usePagedQuery<Row>({ url: (query) => `${url(query)}&status=${resetKey}`, resetKey }),
      { initialProps: { resetKey: 'OPEN' } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.pagination.onChange(20));
    await waitFor(() => expect(result.current.offset).toBe(20));
    rerender({ resetKey: 'CLOSED' });
    expect(result.current.offset).toBe(0);
    await waitFor(() => expect(api).toHaveBeenCalledWith('/lots?limit=20&offset=0&status=CLOSED'));
    expect(
      vi.mocked(api).mock.calls.some(([path]) => path.includes('offset=20&status=CLOSED')),
    ).toBe(false);
    // Возврат к прежнему статусу начинается с первой страницы, а не со старого сдвига.
    const before = vi.mocked(api).mock.calls.length;
    rerender({ resetKey: 'OPEN' });
    expect(result.current.offset).toBe(0);
    expect(
      vi
        .mocked(api)
        .mock.calls.slice(before)
        .map(([path]) => path),
    ).toEqual(['/lots?limit=20&offset=0&status=OPEN']);
  });

  it('когда последняя строка страницы удалена, запрашивает существующую страницу', async () => {
    vi.mocked(api).mockImplementation(async (path) =>
      path.includes('offset=20') ? page([], 20) : page(['a'], 20),
    );
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.pagination.onChange(20));
    await act(async () => {});
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    expect(result.current.offset).toBe(0);
    expect(api).toHaveBeenLastCalledWith('/lots?limit=20&offset=0');
  });

  it('ошибка загрузки объявляется, повтор перезапрашивает ту же страницу', async () => {
    vi.mocked(api)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(page(['ok'], 1));
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.loading).toBe(false);
    act(() => result.current.reload());
    // Ошибка снимается сразу при повторе — ждём сами данные, а не снятие ошибки.
    await waitFor(() => expect(result.current.entries.map((row) => row.id)).toEqual(['ok']));
    expect(result.current.error).toBe(false);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('повторная загрузка показанной страницы не убирает список', async () => {
    const refresh = deferred<ReturnType<typeof page>>();
    vi.mocked(api)
      .mockResolvedValueOnce(page(['a'], 1))
      .mockReturnValueOnce(refresh.promise);
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.reload());
    expect(result.current.refreshing).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.entries.map((row) => row.id)).toEqual(['a']);
    await act(async () => refresh.resolve(page(['b'], 1)));
    expect(result.current.refreshing).toBe(false);
    expect(result.current.entries.map((row) => row.id)).toEqual(['b']);
  });

  it('null-адрес — запроса нет и вечной загрузки нет', () => {
    const { result } = renderHook(() => usePagedQuery<Row>({ url: () => null, limit: 20 }));
    expect(result.current.loading).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('ответ другого формата показывается пустой страницей и не зацикливает запросы', async () => {
    vi.mocked(api).mockResolvedValue([] as never);
    const { result } = renderHook(() => usePagedQuery<Row>({ url, limit: 20 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(false);
    expect(result.current.entries).toEqual([]);
    expect(result.current.total).toBe(0);
    // повторная загрузка того же адреса — один запрос, а не бесконечная череда
    act(() => result.current.reload());
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(api).toHaveBeenCalledTimes(2);
  });
});

describe('pageParams', () => {
  it('собирает limit и offset, пустые фильтры пропускает', () => {
    const params = pageParams(
      { limit: 20, offset: 40 },
      { status: 'OPEN', q: 'клинок', eventId: '', memberId: null, unused: undefined },
    );
    expect([...params.entries()]).toEqual([
      ['limit', '20'],
      ['offset', '40'],
      ['status', 'OPEN'],
      ['q', 'клинок'],
    ]);
  });
});
