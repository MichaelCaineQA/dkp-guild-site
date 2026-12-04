'use client';

import { useEffect, useState } from 'react';
import { AUDIT_ENTITY_LABELS, can, type AuditRow } from '@dkp/shared';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { pageParams, usePagedQuery } from '../../lib/pagination';
import {
  Card,
  ErrorText,
  Field,
  Input,
  LoadError,
  Page,
  PageHeader,
  Pagination,
  Select,
  AuditFeed,
} from '../../components/ui';

export default function AuditPage() {
  const { user, loading: sessionLoading } = useSession();
  const allowed =
    !!user &&
    can({ rank: user.rank, isAdmin: user.isAdmin, memberId: user.memberId }, 'members.view_roster');
  const [members, setMembers] = useState<Array<{ id: string; nickname: string }>>([]);
  const [limit, setLimit] = useState(50);
  const [actor, setActor] = useState('');
  const [entity, setEntity] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filterError, setFilterError] = useState('');

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    api<Array<{ id: string; nickname: string }>>('/members')
      .then((roster) => {
        if (active) setMembers(roster);
      })
      .catch(() => {
        if (active) setFilterError('Не удалось загрузить список авторов');
      });
    return () => {
      active = false;
    };
  }, [allowed]);

  // Период задан неверно — запрос не отправляем, ошибка показывается у фильтров.
  const periodInvalid = !!(from && to && new Date(from) > new Date(to));
  // Страницы журнала (#389): общая навигация, смена фильтра или размера
  // страницы открывает первую, повтор перезагружает ту же страницу.
  const entries = usePagedQuery<AuditRow>({
    url: (page) =>
      allowed && !periodInvalid
        ? `/audit?${pageParams(page, {
            system: actor === '__system__' ? 'true' : null,
            actorMemberId: actor && actor !== '__system__' ? actor : null,
            entityType: entity || null,
            from: from ? new Date(from).toISOString() : null,
            to: to ? new Date(to).toISOString() : null,
          })}`
        : null,
    limit,
    resetKey: `${actor}|${entity}|${from}|${to}`,
  });

  if (sessionLoading) return <Page>Загрузка…</Page>;
  if (!allowed)
    return (
      <Page>
        <PageHeader
          title="Аудит-лог"
          subtitle="Журнал доступен офицерам, главе и администратору."
        />
      </Page>
    );
  return (
    <Page width="wide">
      <PageHeader
        title="Аудит-лог"
        subtitle="Действия пользователей и комментарии. Время показано в вашей таймзоне."
      />
      <Card className="mb-4">
        <div className="flex flex-wrap gap-3">
          <Field label="Кто">
            <Select value={actor} onChange={(e) => setActor(e.target.value)}>
              <option value="">Все авторы</option>
              <option value="__system__">Система</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.nickname}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Сущность">
            <Select value={entity} onChange={(e) => setEntity(e.target.value)}>
              <option value="">Все сущности</option>
              {Object.entries(AUDIT_ENTITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Записей на странице">
            <Select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
              {[10, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="С">
            <Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="По">
            <Input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
      </Card>
      {filterError && <ErrorText>{filterError}</ErrorText>}
      {/* Неверный период — только ошибка у фильтров: пустой журнал не показываем. */}
      {periodInvalid ? (
        <div role="alert">
          <ErrorText>Начало периода должно быть не позже конца</ErrorText>
        </div>
      ) : (
        <Card id="audit-log" focusAnchor>
          {entries.error ? (
            <LoadError message="Не удалось загрузить аудит-лог" onRetry={entries.reload} />
          ) : entries.loading ? (
            <p role="status">Загрузка журнала…</p>
          ) : (
            <>
              {entries.entries.length === 0 ? (
                <p>Записей по выбранным фильтрам нет</p>
              ) : (
                <AuditFeed entries={entries.entries} />
              )}
              <Pagination {...entries.pagination} label="Аудит-лог" anchorId="audit-log" />
            </>
          )}
        </Card>
      )}
    </Page>
  );
}
