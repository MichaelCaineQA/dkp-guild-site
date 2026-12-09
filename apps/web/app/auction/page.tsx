'use client';

import { useEffect, useState } from 'react';
import {
  ITEM_RARITIES,
  ITEM_SLOTS,
  ITEM_TARGET_ROLE_LABELS,
  ITEM_TARGET_ROLES,
  can,
  canDecideLotOutcome,
  formatTargetRoles,
  isCatalogOnlyRarity,
  type CombatRole,
  type ItemRow,
  type PlayerProfile,
  type ItemTargetRole,
} from '@dkp/shared';
import { AuctionLots } from '../../components/auction-lots';
import { LootLog } from '../../components/loot-log';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { usePagedQuery } from '../../lib/pagination';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorText,
  Field,
  Input,
  ItemTooltip,
  LoadError,
  Modal,
  Muted,
  Page,
  PageHeader,
  Pagination,
  PanelTabs,
  SectionTitle,
  Select,
  Table,
  type TabItem,
} from '../../components/ui';

type Tab = 'lots' | 'log' | 'items';

const TABS: Array<TabItem<Tab>> = [
  { key: 'lots', label: 'Лоты' },
  { key: 'log', label: 'Лут-лог' },
  { key: 'items', label: 'Справочник предметов' },
];

/** Предметов на странице справочника (#389). */
const ITEM_PAGE_SIZE = 50;

interface ItemFormState {
  id: string | null;
  name: string;
  rarity: string;
  slot: string;
  price: string;
  roles: ItemTargetRole[];
  comment: string;
}

const EMPTY_FORM: ItemFormState = {
  id: null,
  name: '',
  rarity: '',
  slot: '',
  price: '',
  roles: ['ALL'],
  comment: '',
};

function errorMessage(error: unknown, fallback: string): string {
  const body = (error as { body?: { message?: string | string[] } }).body;
  const message = Array.isArray(body?.message) ? body.message[0] : body?.message;
  return message ?? fallback;
}

/**
 * «Аукцион» (issue #92, план 2.4): справочник предметов читают все члены
 * гильдии, ведут Офицер/Глава/Админ (право items.manage). Экран лотов —
 * отдельная задача этапа 2 (#98). Разделы экрана — вкладки «Лоты / Лут-лог /
 * Справочник предметов» в одном контейнере (#387), у лотов свои подвкладки.
 */
export default function AuctionPage() {
  const { user, loading: sessionLoading } = useSession();
  const [tab, setTab] = useState<Tab>('lots');
  const [search, setSearch] = useState('');
  // Поиск уходит на сервер с отступом в 300 мс — по каждому нажатию клавиши запроса нет.
  const [needle, setNeedle] = useState('');
  const [rarityFilter, setRarityFilter] = useState('');
  const [slotFilter, setSlotFilter] = useState('');
  const [archbossFilter, setArchbossFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [form, setForm] = useState<ItemFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<ItemRow | null>(null);
  const [deleteComment, setDeleteComment] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Боевая роль просматривающего — для подсказки «родной/чужой» и наценки (#98)
  const [viewerRole, setViewerRole] = useState<CombatRole | null>(null);

  const canManage = user ? can(user, 'items.manage') : false;
  // Лот вне ивента «хранилище гильдии» создаёт Глава/Админ (#137)
  const canCreateLot = user ? can(user, 'auctions.create') : false;
  // Начать торги заново и отменить лот из карточки — тоже Глава/Админ (#386)
  const canDecideLot = user ? canDecideLotOutcome(user) : false;
  // Отметить факт передачи предмета лота в ожидании выдачи — Глава/Админ/Офицер (#388)
  const canConfirmHandoff = user ? can(user, 'auctions.confirm_handoff') : false;

  useEffect(() => {
    const timer = setTimeout(() => setNeedle(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Глубокая ссылка из профиля: ?loot-member=<id> сразу открывает лут-лог
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('loot-member')) setTab('log');
  }, []);

  useEffect(() => {
    if (!user?.memberId) {
      setViewerRole(null);
      return;
    }
    let active = true;
    void api<PlayerProfile>(`/profiles/${user.memberId}`)
      .then((profile) => {
        if (active) setViewerRole(profile.combatRole);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [user]);

  // Пока вкладка не открыта, запросов к справочнику нет.
  const allowed = !!user && (!!user.memberId || !!user.isAdmin);
  const filters = new URLSearchParams();
  if (needle) filters.set('q', needle);
  if (rarityFilter) filters.set('rarity', rarityFilter);
  if (slotFilter) filters.set('slot', slotFilter);
  if (archbossFilter) filters.set('isArchboss', archbossFilter);
  if (roleFilter) filters.set('targetRole', roleFilter);
  const catalog = usePagedQuery<ItemRow>({
    url: (page) => {
      if (tab !== 'items' || sessionLoading || !allowed) return null;
      const params = new URLSearchParams({
        limit: String(page.limit),
        offset: String(page.offset),
      });
      filters.forEach((value, key) => params.set(key, value));
      return `/items?${params}`;
    },
    resetKey: filters.toString(),
    limit: ITEM_PAGE_SIZE,
  });
  const { entries: visible, loading, error, reload } = catalog;

  if (sessionLoading) {
    return <Page>Загрузка…</Page>;
  }

  if (!user || (!user.memberId && !user.isAdmin)) {
    return (
      <Page>
        <PageHeader title="Аукцион" subtitle="Раздел доступен членам гильдии после входа." />
      </Page>
    );
  }

  const openCreate = () => {
    setFormError(null);
    setForm({ ...EMPTY_FORM });
  };

  const openEdit = (item: ItemRow) => {
    setFormError(null);
    setForm({
      id: item.id,
      name: item.name,
      rarity: item.rarity ?? '',
      slot: item.slot ?? '',
      price: item.defaultStartPrice === null ? '' : String(item.defaultStartPrice),
      roles: item.targetRoles,
      comment: '',
    });
  };

  const toggleRole = (role: ItemTargetRole) => {
    if (!form) return;
    let roles: ItemTargetRole[];
    if (role === 'ALL') {
      roles = form.roles.includes('ALL') ? [] : ['ALL'];
    } else {
      const withoutAll = form.roles.filter((r) => r !== 'ALL');
      roles = withoutAll.includes(role)
        ? withoutAll.filter((r) => r !== role)
        : [...withoutAll, role];
    }
    setForm({ ...form, roles });
  };

  const save = async () => {
    if (!form || saving) return;
    setSaving(true);
    setFormError(null);
    const payload = {
      name: form.name,
      rarity: form.rarity || null,
      slot: form.slot || null,
      targetRoles: form.roles,
      defaultStartPrice: form.price.trim() === '' ? null : Number(form.price),
    };
    try {
      if (form.id) {
        await api(`/items/${form.id}`, {
          method: 'PUT',
          body: JSON.stringify({ ...payload, comment: form.comment.trim() }),
        });
      } else {
        await api('/items', { method: 'POST', body: JSON.stringify(payload) });
      }
      setForm(null);
      reload();
    } catch (err) {
      setFormError(errorMessage(err, 'Не удалось сохранить предмет'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!itemToDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api(`/items/${itemToDelete.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ comment: deleteComment.trim() }),
      });
      setItemToDelete(null);
      reload();
    } catch (err) {
      setDeleteError(errorMessage(err, 'Не удалось удалить предмет'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Page width="wide">
      <PageHeader title="Аукцион" subtitle="Открытый аукцион лута: справочник предметов и торги." />

      <PanelTabs
        items={TABS}
        value={tab}
        onChange={(key) => {
          setTab(key);
          // справочник перечитывается при каждом возвращении на вкладку
          if (key === 'items') reload();
        }}
        label="Разделы аукциона"
      >
        {(key) =>
          key === 'lots' ? (
            <AuctionLots
              viewerMemberId={user.memberId}
              viewerRole={viewerRole}
              canCreateLot={canCreateLot}
              canDecideLot={canDecideLot}
              canConfirmHandoff={canConfirmHandoff}
            />
          ) : key === 'log' ? (
            <LootLog />
          ) : (
            <Card id="items-catalog" focusAnchor>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <SectionTitle>Справочник предметов</SectionTitle>
                <div className="flex flex-wrap items-center gap-3">
                  <Input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Поиск по названию"
                    aria-label="Поиск по названию"
                  />
                  {canManage && <Button onClick={openCreate}>Добавить предмет</Button>}
                </div>
              </div>
              <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Field label="Редкость">
                  <Select
                    className="w-full"
                    value={rarityFilter}
                    onChange={(e) => setRarityFilter(e.target.value)}
                  >
                    <option value="">Любая</option>
                    {ITEM_RARITIES.map((rarity) => (
                      <option key={rarity} value={rarity}>
                        {rarity}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Слот">
                  <Select
                    className="w-full"
                    value={slotFilter}
                    onChange={(e) => setSlotFilter(e.target.value)}
                  >
                    <option value="">Любой</option>
                    {ITEM_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>
                        {slot}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Архибосс">
                  <Select
                    className="w-full"
                    value={archbossFilter}
                    onChange={(e) => setArchbossFilter(e.target.value)}
                  >
                    <option value="">Любая отметка</option>
                    <option value="true">Да</option>
                    <option value="false">Нет</option>
                  </Select>
                </Field>
                <Field label="Кому нужна">
                  <Select
                    className="w-full"
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value)}
                  >
                    <option value="">Любая роль</option>
                    {ITEM_TARGET_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {ITEM_TARGET_ROLE_LABELS[role]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {error && (
                <LoadError message="Не удалось загрузить справочник предметов" onRetry={reload} />
              )}
              {loading ? (
                <p role="status">Загрузка…</p>
              ) : error ? null : (
                <>
                  <Table>
                    <thead>
                      <tr>
                        <Table.Th>Название</Table.Th>
                        {canManage && <Table.Th>Действия</Table.Th>}
                        <Table.Th>Редкость</Table.Th>
                        <Table.Th>Архибосс</Table.Th>
                        <Table.Th>Слот</Table.Th>
                        <Table.Th>Кому нужна</Table.Th>
                        <Table.Th>Стартовая цена</Table.Th>
                        <Table.Th>Лотов</Table.Th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((item) => (
                        <tr key={item.id}>
                          <Table.Td className="font-medium">
                            <ItemTooltip itemId={item.id}>
                              {item.iconPath && (
                                <img
                                  src={item.iconPath}
                                  alt=""
                                  width={20}
                                  height={20}
                                  className="mr-1.5 inline size-5 object-contain align-text-bottom"
                                />
                              )}
                              {item.name}
                            </ItemTooltip>
                          </Table.Td>
                          {canManage && (
                            <Table.Td>
                              <Button onClick={() => openEdit(item)}>Изменить</Button>{' '}
                              {item.lotsCount > 0 ? (
                                <Muted>Удаление недоступно из-за связи с лотами</Muted>
                              ) : (
                                <Button
                                  onClick={() => {
                                    setDeleteComment('');
                                    setDeleteError(null);
                                    setItemToDelete(item);
                                  }}
                                >
                                  Удалить
                                </Button>
                              )}
                            </Table.Td>
                          )}
                          <Table.Td>{item.rarity ?? <Muted>—</Muted>}</Table.Td>
                          <Table.Td>
                            {item.isArchboss ? (
                              <Badge tone="accent">Архибосс</Badge>
                            ) : (
                              <Muted>—</Muted>
                            )}
                          </Table.Td>
                          <Table.Td>{item.slot ?? <Muted>—</Muted>}</Table.Td>
                          <Table.Td>
                            <Badge tone={item.targetRoles.includes('ALL') ? 'neutral' : 'accent'}>
                              {formatTargetRoles(item.targetRoles)}
                            </Badge>
                          </Table.Td>
                          <Table.Td className="tabular-nums">
                            {item.defaultStartPrice ?? <Muted>0</Muted>}
                          </Table.Td>
                          <Table.Td className="tabular-nums">{item.lotsCount}</Table.Td>
                        </tr>
                      ))}
                      {visible.length === 0 && (
                        <tr>
                          <Table.Td colSpan={canManage ? 8 : 7}>
                            <Muted>
                              {filters.size ? 'Ничего не найдено' : 'Справочник пока пуст'}
                            </Muted>
                          </Table.Td>
                        </tr>
                      )}
                    </tbody>
                  </Table>
                  <Pagination
                    {...catalog.pagination}
                    label="Предметы справочника"
                    hideOnSinglePage
                    anchorId="items-catalog"
                  />
                </>
              )}
            </Card>
          )
        }
      </PanelTabs>

      {canManage && itemToDelete && (
        <ConfirmDialog
          title="Удалить предмет?"
          confirmLabel={deleting ? 'Удаление…' : 'Удалить предмет'}
          confirmDisabled={deleteComment.trim().length < 3}
          busy={deleting}
          error={deleteError}
          onConfirm={() => void remove()}
          onCancel={() => setItemToDelete(null)}
        >
          <p>«{itemToDelete.name}» исчезнет из справочника и из желаемых предметов игроков.</p>
          <Field label="Причина удаления">
            <Input
              className="w-full"
              value={deleteComment}
              onChange={(e) => setDeleteComment(e.target.value)}
              minLength={3}
              maxLength={500}
              disabled={deleting}
            />
          </Field>
        </ConfirmDialog>
      )}

      {canManage && form && (
        <Modal
          title={form.id ? 'Изменить предмет' : 'Новый предмет'}
          onClose={() => !saving && setForm(null)}
          wide
        >
          <div className="flex flex-col gap-3">
            <Field label="Название">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                maxLength={80}
                autoFocus
              />
            </Field>
            <Field label="Редкость">
              <Select
                value={form.rarity}
                onChange={(e) => setForm({ ...form, rarity: e.target.value })}
              >
                <option value="">не указана</option>
                {ITEM_RARITIES.filter((rarity) => !isCatalogOnlyRarity(rarity)).map((rarity) => (
                  <option key={rarity} value={rarity}>
                    {rarity}
                  </option>
                ))}
                {form.rarity &&
                  (isCatalogOnlyRarity(form.rarity) ||
                    !ITEM_RARITIES.includes(form.rarity as never)) && (
                    <option value={form.rarity}>{form.rarity}</option>
                  )}
              </Select>
            </Field>
            <Field label="Слот">
              <Select
                aria-label="Слот"
                value={form.slot}
                onChange={(e) => setForm({ ...form, slot: e.target.value })}
              >
                <option value="">не указан</option>
                {ITEM_SLOTS.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
                {form.slot && !ITEM_SLOTS.some((slot) => slot === form.slot) && (
                  <option value={form.slot} disabled>
                    {form.slot} (сохранённый слот)
                  </option>
                )}
              </Select>
            </Field>
            <Field label="Рекомендованная стартовая цена">
              <Input
                type="number"
                min={0}
                step={1}
                value={form.price}
                placeholder="0"
                onChange={(e) => setForm({ ...form, price: e.target.value })}
              />
            </Field>
            <Field label="Кому нужна">
              <div className="flex flex-wrap gap-3">
                {ITEM_TARGET_ROLES.map((role) => (
                  <label key={role} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={form.roles.includes(role)}
                      onChange={() => toggleRole(role)}
                    />
                    {ITEM_TARGET_ROLE_LABELS[role]}
                  </label>
                ))}
              </div>
            </Field>
            {form.id && (
              <Field label="Причина изменения">
                <Input
                  className="w-full"
                  value={form.comment}
                  onChange={(e) => setForm({ ...form, comment: e.target.value })}
                  minLength={3}
                  maxLength={500}
                />
              </Field>
            )}
            {form.roles.length === 0 && <ErrorText>Выберите, кому нужен предмет</ErrorText>}
            {formError && <ErrorText>{formError}</ErrorText>}
            <div className="mt-2 flex justify-end gap-2">
              <Button disabled={saving} onClick={() => setForm(null)}>
                Отмена
              </Button>
              <Button
                disabled={
                  saving ||
                  form.roles.length === 0 ||
                  form.name.trim() === '' ||
                  (form.id !== null && form.comment.trim().length < 3)
                }
                onClick={() => void save()}
              >
                {saving ? 'Сохранение…' : 'Сохранить'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </Page>
  );
}
