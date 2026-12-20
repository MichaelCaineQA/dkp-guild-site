'use client';
import { GearScoreStale } from '../../../components/ui/gear-score-stale';

import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import {
  COMBAT_ROLES,
  COMBAT_ROLE_LABELS,
  can,
  canEditOwnProfile,
  updateOwnProfileSchema,
  type CombatRole,
  type ItemOption,
  type Weapon,
  type PlayerProfile,
  AVATARS,
  AVATAR_COLORS,
  type AvatarColor,
  type Avatar as AvatarId,
} from '@dkp/shared';
import { Avatar, avatarLabel, AVATAR_PALETTE } from '../../../components/avatar';
import { useSession } from '../../../components/session-context';
import { ScreenshotLinks } from '../../../components/onboarding';
import { api } from '../../../lib/api';
import { PrimeTime } from '../../../components/prime-time';
import { GearScoreEditor } from '../../../components/gear-score-editor';
import {
  Button,
  Card,
  DiscordDmProfileCard,
  ErrorText,
  Field,
  Input,
  ItemPicker,
  Notice,
  Page,
  PageHeader,
  ProfileDetails,
  ProfileHistory,
  ProfileLoot,
  SectionTitle,
  Select,
  Stack,
  WeaponPicker,
} from '../../../components/ui';

export default function ProfilePage() {
  const { memberId } = useParams<{ memberId: string }>();
  const { user, loading: sessionLoading } = useSession();
  const actor = { rank: user?.rank ?? null, memberId: user?.memberId, isAdmin: user?.isAdmin };
  const allowed = !!user && can(actor, 'profile.view');
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [items, setItems] = useState<ItemOption[] | null>(null);
  const [error, setError] = useState('');
  const [nickname, setNickname] = useState('');
  const [role, setRole] = useState<CombatRole | ''>('');
  const [preferredItem, setPreferredItem] = useState<string>('');
  const [preferredArchbossItem, setPreferredArchbossItem] = useState<string>('');
  const [avatar, setAvatar] = useState<AvatarId | null>(null);
  const [avatarColor, setAvatarColor] = useState<AvatarColor | null>(null);
  const [weapons, setWeapons] = useState<Array<Weapon | ''>>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  // Роль/оружия идут парой; ник — отдельное поле со своим признаком ник-грязный
  const otherFieldsChanged =
    !!profile &&
    (role !== (profile.combatRole ?? '') ||
      JSON.stringify(weapons) !== JSON.stringify(profile.weapons ?? []));

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setProfile(null);
    setItems(null);
    setError('');
    setMessage('');
    setComment('');
    setSaveError('');
    api<PlayerProfile>(`/profiles/${encodeURIComponent(memberId)}`)
      .then((data) => {
        if (active) {
          setProfile(data);
          setNickname(data.nickname);
          setAvatar(data.avatar ?? null);
          setAvatarColor(data.avatarColor ?? null);
          setRole(data.combatRole ?? '');
          setPreferredItem(data.preferredItem?.id ?? '');
          setPreferredArchbossItem(data.preferredArchbossItem?.id ?? '');
          setWeapons(data.weapons ?? []);
        }
      })
      .catch((err: { status?: number }) => {
        if (active)
          setError(
            err.status === 404
              ? 'Игрок не найден'
              : err.status === 403
                ? 'Нет доступа к профилю'
                : 'Не удалось загрузить профиль',
          );
      });
    // Полный список выбора желаемого предмета (2.4): страницы справочника
    // выбор не обрезают (#389).
    api<ItemOption[]>('/items/options')
      .then((data) => {
        if (active) setItems(data);
      })
      .catch(() => {
        if (active) setItems([]);
      });
    return () => {
      active = false;
    };
  }, [allowed, memberId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    // Предпочитаемый предмет отправляем только при изменении (2.4): снятие
    // выбора и повторный выбор — тоже смена по кулдауну (решение 18).
    const preferredDirty = preferredItem !== ((profile?.preferredItem?.id ?? '') as string);
    // Желаемое архибосс-оружие — второй список со своим кулдауном (#208).
    const preferredArchbossDirty =
      preferredArchbossItem !== ((profile?.preferredArchbossItem?.id ?? '') as string);
    const nicknameDirty = nickname.trim() !== (profile?.nickname ?? '');
    const input = updateOwnProfileSchema.safeParse({
      ...(nicknameDirty ? { nickname: nickname.trim() } : {}),
      ...(otherFieldsChanged ? { combatRole: role, weapons } : {}),
      ...(preferredDirty ? { preferredItemId: preferredItem || null } : {}),
      ...(preferredArchbossDirty ? { preferredArchbossItemId: preferredArchbossItem || null } : {}),
      avatar,
      avatarColor,
      ...(comment.trim() ? { comment } : {}),
    });
    setSaveError('');
    setMessage('');
    if (!input.success) {
      setSaveError('Выберите роль, два разных оружия и укажите комментарий от 3 до 500 символов');
      return;
    }
    if (
      (nicknameDirty || otherFieldsChanged || preferredDirty || preferredArchbossDirty) &&
      !input.data.comment
    ) {
      setSaveError('Укажите комментарий от 3 до 500 символов');
      return;
    }
    setBusy(true);
    try {
      await api(`/profiles/${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        body: JSON.stringify(input.data),
      });
      setProfile((current) =>
        current?.id === memberId
          ? {
              ...current,
              nickname: input.data.nickname ?? current.nickname,
              combatRole: input.data.combatRole ?? current.combatRole,
              weapons: input.data.weapons ?? current.weapons,
              preferredItem:
                input.data.preferredItemId === undefined
                  ? current.preferredItem
                  : ((items ?? []).find((item) => item.id === input.data.preferredItemId) ?? null),
              preferredArchbossItem:
                input.data.preferredArchbossItemId === undefined
                  ? current.preferredArchbossItem
                  : ((items ?? []).find((item) => item.id === input.data.preferredArchbossItemId) ??
                    null),
              avatar: input.data.avatar,
              avatarColor: input.data.avatarColor,
            }
          : current,
      );
      setComment('');
      window.dispatchEvent(new Event('profile:changed'));
      setMessage('Профиль сохранён');
    } catch (err) {
      const { status, body } = err as { status?: number; body?: { message?: string } };
      setSaveError(
        status === 403
          ? 'Можно менять только свой профиль'
          : status === 409 && body?.message
            ? body.message
            : 'Не удалось сохранить профиль. Попробуйте ещё раз.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (sessionLoading) return <Page>Загрузка…</Page>;
  if (!allowed)
    return (
      <Page>
        <PageHeader title="Профиль игрока" />
        <Notice>Профили доступны только членам гильдии после входа.</Notice>
      </Page>
    );
  if (error)
    return (
      <Page>
        <PageHeader title="Профиль игрока" />
        <div role="alert">
          <ErrorText>{error}</ErrorText>
        </div>
      </Page>
    );
  if (!profile || profile.id !== memberId) return <Page>Загрузка профиля…</Page>;

  return (
    <Page>
      <Stack>
        <PageHeader
          title={
            <>
              Профиль: {profile.nickname}
              <GearScoreStale stale={profile.gearScore?.stale} />
            </>
          }
        />
        <ProfileDetails profile={profile} />
        <PrimeTime
          key={profile.id}
          profile={profile}
          editable={canEditOwnProfile(actor, memberId)}
        />
        {profile.gearScore && (
          <Card>
            <SectionTitle>GS: {profile.gearScore.value}</SectionTitle>
            <p className="mb-3 text-sm text-secondary">
              Обновлён {new Date(profile.gearScore.createdAt).toLocaleDateString('ru-RU')}
            </p>
            <ScreenshotLinks ids={profile.gearScore.screenshotIds} />
          </Card>
        )}
        {canEditOwnProfile(actor, memberId) && (
          <GearScoreEditor
            memberId={memberId}
            onSaved={async () => {
              setProfile(await api<PlayerProfile>(`/profiles/${encodeURIComponent(memberId)}`));
            }}
          />
        )}
        {canEditOwnProfile(actor, memberId) && (
          <Card>
            <SectionTitle>Изменить профиль</SectionTitle>
            {(!profile.combatRole || (profile.weapons ?? []).length !== 2) && (
              <Notice>
                Заполните роль и два оружия. Старые данные сохранены, оружия автоматически не
                назначались.
              </Notice>
            )}
            <form onSubmit={save}>
              <fieldset disabled={busy}>
                <Stack>
                  <fieldset>
                    <legend className="mb-2 font-medium">Аватар</legend>
                    <p className="mb-3 text-sm text-secondary">
                      Выберите одну из {AVATARS.length} иконок
                    </p>
                    <div className="grid max-h-[28rem] grid-cols-2 gap-2 overflow-y-auto p-1 min-[360px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-6">
                      {AVATARS.map((value) => (
                        <label
                          key={value}
                          className={`relative flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 px-1 py-2 text-xs transition hover:bg-accent-soft has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent sm:px-2 ${avatar === value ? 'border-accent bg-accent-soft' : 'border-transparent'}`}
                        >
                          <input
                            type="radio"
                            className="sr-only"
                            name="avatar"
                            checked={avatar === value}
                            onChange={() => setAvatar(value)}
                            aria-label={avatarLabel(value)}
                          />
                          <Avatar
                            avatar={value}
                            avatarColor={avatarColor}
                            nickname={profile.nickname}
                            size="large"
                          />
                          {avatar === value && (
                            <span
                              aria-hidden="true"
                              className="absolute right-1 top-1 rounded-full bg-accent px-1 text-white"
                            >
                              ✓
                            </span>
                          )}
                          <span className="text-center [overflow-wrap:anywhere]">
                            {avatarLabel(value)}
                          </span>
                        </label>
                      ))}
                      <label
                        className={`flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 p-2 text-center text-xs has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${avatar === null ? 'border-accent bg-accent-soft' : 'border-transparent'}`}
                      >
                        <input
                          type="radio"
                          className="sr-only"
                          name="avatar"
                          checked={avatar === null}
                          onChange={() => setAvatar(null)}
                        />
                        <Avatar avatar={null} nickname={profile.nickname} size="large" />
                        По умолчанию
                      </label>
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend className="mb-2 font-medium">Цвет фона</legend>
                    <div className="flex flex-wrap gap-2">
                      {AVATAR_COLORS.map((value) => (
                        <label
                          key={value}
                          className={`relative cursor-pointer rounded-xl border-2 p-1 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${avatarColor === value ? 'border-accent' : 'border-transparent'}`}
                          title={AVATAR_PALETTE[value].label}
                        >
                          <input
                            type="radio"
                            className="sr-only"
                            name="avatarColor"
                            aria-label={AVATAR_PALETTE[value].label}
                            checked={avatarColor === value}
                            onChange={() => setAvatarColor(value)}
                          />
                          <span
                            className="flex h-10 w-10 items-center justify-center rounded-lg text-white"
                            style={{ backgroundColor: AVATAR_PALETTE[value].color }}
                          >
                            {avatarColor === value ? '✓' : ''}
                          </span>
                        </label>
                      ))}
                      <label className="flex cursor-pointer items-center gap-2 p-2 text-sm">
                        <input
                          type="radio"
                          name="avatarColor"
                          checked={avatarColor === null}
                          onChange={() => setAvatarColor(null)}
                        />
                        Автоматически
                      </label>
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      <Avatar
                        avatar={avatar}
                        avatarColor={avatarColor}
                        nickname={profile.nickname}
                        size="profile"
                      />
                      <span className="text-sm text-secondary">Предпросмотр</span>
                    </div>
                  </fieldset>
                  <Field label="Игровой ник">
                    <Input
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      minLength={2}
                      maxLength={40}
                      aria-label="Игровой ник"
                    />
                    <p className="text-sm text-secondary">
                      Ник уникален; смена фиксируется в аудите с вашим комментарием.
                    </p>
                  </Field>
                  <Field label="Роль">
                    <Select
                      required={otherFieldsChanged}
                      value={role}
                      onChange={(e) => setRole(e.target.value as CombatRole)}
                    >
                      <option value="" disabled>
                        Выберите роль
                      </option>
                      {COMBAT_ROLES.map((value) => (
                        <option key={value} value={value}>
                          {COMBAT_ROLE_LABELS[value]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <WeaponPicker
                    value={weapons}
                    onChange={setWeapons}
                    required={otherFieldsChanged}
                  />
                  <Field label="Желаемый предмет">
                    <ItemPicker
                      items={(items ?? []).filter((item) => !item.isArchboss)}
                      value={preferredItem}
                      selectedName={
                        preferredItem === profile.preferredItem?.id
                          ? profile.preferredItem.name
                          : undefined
                      }
                      onChange={setPreferredItem}
                      ariaLabel="Желаемый предмет"
                      placeholder="Поиск по названию"
                    />
                    <p className="text-sm text-secondary">
                      Даёт скидку при победе в лоте с этим предметом. Боевую роль и желаемые
                      предметы можно менять не чаще раза в 2 недели — у каждого поля свой отсчёт.
                    </p>
                  </Field>
                  <Field label="Желаемое архибосс-оружие">
                    <ItemPicker
                      items={(items ?? []).filter((item) => item.isArchboss)}
                      value={preferredArchbossItem}
                      selectedName={
                        preferredArchbossItem === profile.preferredArchbossItem?.id
                          ? profile.preferredArchbossItem.name
                          : undefined
                      }
                      onChange={setPreferredArchbossItem}
                      ariaLabel="Желаемое архибосс-оружие"
                      placeholder="Поиск по названию"
                    />
                    <p className="text-sm text-secondary">
                      Отдельное желание со своей скидкой и своим кулдауном смены; если
                      архибосс-оружия в справочнике ещё нет — список пуст.
                    </p>
                  </Field>
                  <Field label="Комментарий">
                    <Input
                      required={otherFieldsChanged}
                      minLength={3}
                      maxLength={500}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={
                      nickname.trim() === profile.nickname &&
                      role === (profile.combatRole ?? '') &&
                      avatar === (profile.avatar ?? null) &&
                      avatarColor === (profile.avatarColor ?? null) &&
                      preferredItem === (profile.preferredItem?.id ?? '') &&
                      preferredArchbossItem === (profile.preferredArchbossItem?.id ?? '') &&
                      JSON.stringify(weapons) === JSON.stringify(profile.weapons ?? [])
                    }
                  >
                    {busy ? 'Сохранение…' : 'Сохранить профиль'}
                  </Button>
                </Stack>
              </fieldset>
            </form>
            {saveError && (
              <div role="alert">
                <ErrorText>{saveError}</ErrorText>
              </div>
            )}
            {message && <p role="status">{message}</p>}
          </Card>
        )}
        {profile.id === user?.memberId && !user.blocked && !user.isAdmin && (
          <DiscordDmProfileCard key={`discord-${profile.id}`} />
        )}
        <ProfileLoot loot={profile.loot} total={profile.lootTotal} memberId={profile.id} />
        <ProfileHistory entries={profile.recentEntries} memberId={profile.id} />
      </Stack>
    </Page>
  );
}
