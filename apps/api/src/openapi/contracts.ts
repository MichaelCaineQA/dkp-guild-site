import type { ReferenceObject, SchemaObject } from '@nestjs/swagger';
import { array, object, ref, str } from './schemas';

interface Contract {
  summary: string;
  response?: SchemaObject | ReferenceObject;
  body?: string;
  bodyType?: string;
  responseTypes?: string[];
  query?: string;
  access?: string;
  public?: boolean;
  description?: string;
  status?: number;
  errors?: number[];
}
const list = (name: string) => array(ref(name));
const member = 'Член гильдии или администратор.';
const officer = 'Офицер, глава или администратор.';
const leader = 'Глава или администратор.';
const eventManagers = 'Глава, Админ, любой Офицер или назначенный РЛ этого ивента.';
const lotManagers = `${eventManagers} Для лота вне ивента — Глава или Админ.`;
const telegramOwner = 'Только активный участник в собственной сессии.';
const c = (
  summary: string,
  response: string | SchemaObject,
  extra: Omit<Contract, 'summary' | 'response'> = {},
): Contract => ({
  summary,
  response: typeof response === 'string' ? ref(response) : response,
  access: member,
  ...extra,
});

/** Ключи привязаны к методам контроллеров; пути и HTTP-статусы сканирует Nest. */
export const contracts: Record<string, Contract> = {
  DiscordDmProfile_get: c('Состояние личных уведомлений Discord', 'DiscordDmProfile', {
    access: 'Только активный участник в собственной сессии.',
    errors: [403],
  }),
  DiscordDmProfile_setPreferences: c('Изменить личные подписки Discord', 'Ok', {
    body: 'DiscordDmPreferences',
    access: 'Только активный участник со входом через Discord в собственной сессии.',
    errors: [400, 403, 503],
  }),
  DiscordDmProfile_sendTest: c(
    'Поставить проверочное личное сообщение Discord в очередь',
    object({ id: str }),
    {
      access: 'Только активный участник со входом через Discord в собственной сессии.',
      errors: [403, 503],
    },
  ),
  TelegramProfile_get: c('Состояние личного Telegram', 'TelegramProfile', {
    access: telegramOwner,
    errors: [403],
  }),
  TelegramProfile_issueLink: c('Создать одноразовую ссылку Telegram', 'TelegramLink', {
    access: telegramOwner,
    errors: [403, 409, 503],
  }),
  TelegramProfile_confirm: c('Подтвердить Telegram кодом из личного чата', 'Ok', {
    body: 'TelegramConfirmation',
    access: telegramOwner,
    errors: [400, 403, 409, 503],
  }),
  TelegramProfile_unlink: c('Отключить Telegram и отменить ожидающие привязки', 'Ok', {
    body: 'TelegramReason',
    access: telegramOwner,
    errors: [400, 403],
  }),
  TelegramProfile_setPreferences: c('Изменить подписки Telegram', 'Ok', {
    body: 'TelegramPreferences',
    access: telegramOwner,
    errors: [400, 403, 409, 503],
  }),
  TelegramProfile_sendTest: c(
    'Поставить проверочное сообщение Telegram в очередь',
    object({ id: str }),
    {
      access: telegramOwner,
      errors: [403, 409, 503],
    },
  ),
  TelegramWebhook_receive: c('Принять команду подключения от Telegram', 'Ok', {
    body: 'TelegramUpdate',
    access: 'Telegram Bot API с заголовком X-Telegram-Bot-Api-Secret-Token.',
    public: true,
    errors: [403],
  }),
  Statistics_attendance: c('Посещаемость и обзор', 'AttendanceReport', {
    query: 'StatisticsQuery',
    errors: [400],
    description:
      'NO_HISTORICAL_DATA означает недостаточную историю; показатели включают возможных участников и требуют осторожной интерпретации. ' +
      'weeks[].finishedEvents — разные завершённые ивенты недели (сумма сходится с overview.finishedEvents), ' +
      'totals.events — пары игрок–ивент, знаменатель посещаемости.',
  }),
  Statistics_activity: c('Активность по типам, режимам, неделям и времени', 'ActivityReport', {
    query: 'StatisticsQuery',
    errors: [400],
    description:
      'Фактическое участие завершённых ивентов: одна принятая отметка — одно посещённое событие, ' +
      'две отметки посещение не удваивают, процент сохраняет половины формулы посещаемости. ' +
      'Пик — бакеты дней недели (0 — понедельник) и часов Москвы с явными нулями. ' +
      'byType/byMode/недели используют те же агрегаты; events — число разных ивентов, участники его не умножают. ' +
      'NO_HISTORICAL_DATA означает недостаточную историю; историческая команда — в деталях участий.',
  }),
  Statistics_dkp: c('ДКП: движения, полный баланс и операции без ивента', 'DkpStatisticsReport', {
    query: 'StatisticsQuery',
    errors: [400],
    description:
      'Движения периода по факту записи журнала (DkpEntry.createdAt); суммы — факты журнала, не пересчёт по настройкам. ' +
      'earned — CHECKIN_EARN+RAID_LEAD_BONUS+MANUAL_EARN, spent — AUCTION_SPEND (отрицательные), adjustments — чистая ADJUSTMENT со знаком, decayed — списания WEEKLY_DECAY, если были. ' +
      'Команда связанного ивента определяется на дату ивента, поздняя корректировка входит в период своей записи. ' +
      'members[].balance — полный баланс по всей истории до balanceAsOf (текущий период — момент отчёта); ' +
      'balanceIgnoresFilters перечисляет фильтры запроса, не влияющие на него, — UI и CSV обязаны подписать исключение. ' +
      'withoutEvent — отдельная категория «Без ивента» (лоты хранилища, админ-начисления): без типа, режима и команды, ' +
      'фильтрами не ограничивается и в итоги отфильтрованных движений не подмешивается. ' +
      'Раскрытия details сходятся с агрегатами; NO_HISTORICAL_DATA — недостаточная история принадлежности.',
  }),
  Statistics_loot: c('Лут: выпадения, выдачи и исторические получатели', 'LootStatisticsReport', {
    query: 'StatisticsQuery',
    errors: [400],
    description:
      'Два разных факта (план 2.8): dropped — период по дате выпадения, нераспределённые выпадения остаются там и покупкой не считаются; ' +
      'awarded — только LootAward (создание/отмена/закрытие лота без выдачи получением не считаются), период по дате фактической выдачи. ' +
      'Итоги двух представлений могут расходиться датами и фактами. finalPrice — фактическое списание журнала с применёнными наценкой и скидкой, без пересчёта по текущим ценам и ролям. ' +
      'Команда получателя — на дату связанного ивента (переводы позже выдачу не переносят), у дропа — область ивента на его дату. ' +
      'Дропы и выдачи хранилища (eventId=null, #137) — отдельная категория withoutEvent без типа, режима и команды; фильтрами она не ограничивается и в выборку топа не входит. ' +
      'top — топ предметов обзора: знаменатель — все выпадения выборки, остаток свёрнут в строку REST «Остальное», сумма долей ровно 100. ' +
      'lotStatus в деталях объясняет отсутствие выдачи (открыт, отменён, закрыт без победителя). NO_HISTORICAL_DATA — недостаточная история принадлежности.',
  }),
  Statistics_gearScore: c('Свежесть GS: исторический срез скринов', 'GearScoreStatisticsReport', {
    query: 'StatisticsQuery',
    errors: [400],
    access: leader,
    description:
      'Защищённый блок обзора (план 2.8): доступен только Главе/Админу — лидерство КП/пака и назначение РЛ его не расширяют (2.5); ' +
      'остальные участники получают 403, значения и наличие записей GS через общие отчёты не раскрываются. ' +
      'fresh/stale/missing — категории последней записи со скрином по правилу профиля (строго старше порога — устаревший); ' +
      'asOf — момент среза: конец периода, текущий период — момент отчёта (generatedAt), записи после среза прошлый отчёт не меняют; ' +
      'staleDays — применённый порог profile.gearScoreStaleDays на момент отчёта. ' +
      'Команда участника — историческая, на срез; фильтры КП/пак действуют по ней, ' +
      'недостаточная история — NO_HISTORICAL_DATA и не означает отсутствия скрина. ' +
      'snapshotIgnoresFilters перечисляет фильтры запроса без влияния на срез (у среза нет фактов ивентов); UI и CSV обязаны подписать исключение.',
  }),
  Statistics_filterOptions: c(
    'Фильтры статистики: КП и паки, включая исторические связки',
    'StatisticsFilterOptions',
    {
      description:
        'Паки каждой КП — текущие и входившие в неё ранее (PackMembershipHistory): ' +
        'за период до перевода можно совместно выбрать прежнюю КП и пак; отчёты и CSV принимают оба исторических ID.',
    },
  ),
  Statistics_get: c('Получить основу статистики', 'StatisticsReport', {
    query: 'StatisticsQuery',
    errors: [400],
    description:
      'NO_HISTORICAL_DATA означает «Нет исторических данных»; неизвестные кандидаты не исключаются из фильтра. ' +
      'factsWithoutEvent — отдельная категория без привязки к ивенту, типу, режиму или исторической команде; она не ограничивается этими фильтрами.',
  }),
  Statistics_exportAttendanceCsv: c('Экспорт посещаемости в CSV', str, {
    query: 'StatisticsQuery',
    errors: [400],
    responseTypes: ['text/csv'],
    description:
      'Файл CSV («;», UTF-8 c BOM) всей серверной выборки, не видимой страницы. ' +
      'Параметр cut: members/packs/kps/guild — таблица разреза, details — пары игрок–ивент с отметками. ' +
      'Мета-строки «#» несут период, фильтры, часовой пояс Москвы и дату среза; пустой процент — нет ивентов для расчёта.',
  }),
  Statistics_exportActivityCsv: c('Экспорт активности в CSV', str, {
    query: 'StatisticsQuery',
    errors: [400],
    responseTypes: ['text/csv'],
    description:
      'Файл CSV активности. Параметр table: types/modes/weeks/peak-weekday/peak-hour/members/member-details/events. ' +
      'Пик — посещённые участия по дням недели и часам начала (Москва).',
  }),
  Statistics_exportDkpCsv: c('Экспорт ДКП в CSV', str, {
    query: 'StatisticsQuery',
    errors: [400],
    responseTypes: ['text/csv'],
    description:
      'Файл CSV ДКП. Параметр table: weeks/members/packs/kps/movements/without-event/without-event-movements. ' +
      'Полный баланс подписан датой среза и предупреждением об игнорировании фильтров типа/режима; ' +
      '«Без ивента» — отдельная категория вне итога выбранного типа.',
  }),
  Statistics_exportLootCsv: c('Экспорт лута в CSV', str, {
    query: 'StatisticsQuery',
    errors: [400],
    responseTypes: ['text/csv'],
    description:
      'Файл CSV лута. Параметр table: dropped/dropped-details/awarded/awarded-members/awarded-packs/awarded-kps/without-event-dropped/without-event-awarded. ' +
      'Выпадение и получение — разные факты; фактические цены журнала не пересчитываются.',
  }),
  Statistics_exportOverviewCsv: c('Экспорт таблиц обзора в CSV', str, {
    query: 'StatisticsQuery',
    errors: [400],
    responseTypes: ['text/csv'],
    description:
      'Файл CSV обзора. Параметр table: top (рейтинг посещаемости)/types (типы активности)/items (топ предметов с «Остальным»)/gear-score. ' +
      'gear-score — защищённая выгрузка: только Глава/Админ, остальные получают 403; значений GS нет, только категории свежести.',
  }),
  App_getGuildName: {
    summary: 'Получить публичное название гильдии',
    response: object({ name: { ...str, nullable: true } }),
    public: true,
  },
  Org_roster: c(
    'Структура и состав групп',
    object({
      groups: array(
        object({
          id: str,
          name: str,
          leaderId: { ...str, nullable: true },
          packs: array(
            object({ id: str, name: str, kpId: str, leaderId: { ...str, nullable: true } }),
          ),
        }),
      ),
      members: array(
        object(
          {
            id: str,
            nickname: str,
            kp: { type: 'object', nullable: true, additionalProperties: true },
            pack: { type: 'object', nullable: true, additionalProperties: true },
            gearScore: { type: 'number', nullable: true },
            gearScoreStale: { type: 'boolean' },
            screenshotIds: array(str),
          },
          ['id', 'nickname', 'kp', 'pack'],
        ),
      ),
    }),
    {
      description: 'GS доступен по правам выбранной вкладки.',
    },
  ),
  Org_createKp: c('Создать КП', 'OrgKp', {
    body: 'OrgCreateKp',
    access: 'Глава, Админ, Офицер. Перенос существующих паков — Глава и Админ.',
    errors: [400, 403, 404, 409],
  }),
  Org_editKp: c('Изменить название КП', 'OrgKp', {
    body: 'OrgEditKp',
    access: 'Глава, Админ или лидер выбранной КП.',
    errors: [400, 403, 404, 409],
  }),
  Org_createPack: c('Создать пак', 'OrgPack', {
    body: 'OrgCreatePack',
    access: 'Глава, Админ, Офицер или лидер выбранной КП.',
    errors: [400, 403, 404, 409],
  }),
  Org_moveMember: c('Перевести участника или оставить без КП и пака', 'Ok', {
    body: 'OrgMoveMember',
    access:
      'Глава, Админ, Офицер. Лидер КП может принять свободного игрока или исключить участника своей КП.',
    errors: [400, 403, 404, 409],
  }),
  Org_movePack: c('Перевести пак', 'Ok', {
    body: 'OrgMovePack',
    access: leader,
    errors: [400, 403, 404, 409],
  }),
  Org_setKpLeader: c('Назначить лидера КП', 'Ok', {
    body: 'OrgLeader',
    access: leader,
    errors: [400, 403, 404, 409],
  }),
  Org_setPackLeader: c('Назначить лидера пака', 'Ok', {
    body: 'OrgLeader',
    access: 'Глава, администратор или лидер КП пака.',
    errors: [400, 403, 404, 409],
  }),
  Participation_roster: c('Получить состав события', list('EventRosterMember'), {
    errors: [404],
    description: 'Приглашённые по области события и их участие; GS доступен только Главе и Админу.',
  }),
  Participation_get: c('Получить своё участие в событии', 'Participation', {
    access: 'Участник с привязанным Member.',
    errors: [404],
    description:
      'Только собственное участие. canDecline учитывает дедлайн из Setting и приглашённый состав; canAttend учитывает сроки отмены всех перекрывающих периодов. absences содержит только собственные заявки.',
  }),
  Participation_update: c('Изменить своё участие в событии', 'Ok', {
    body: 'ParticipationInput',
    access: 'Участник с привязанным Member.',
    errors: [400, 404, 409],
    description:
      'attending=false создаёт отсутствие с привязкой к ID события (сохраняется при переносе, не затрагивает одновременные события), причина необязательна (до 500 символов). attending=true требует absenceIds из подтверждённой карточки (при изменении списка — 409) и отменяет все собственные активные отсутствия, покрывающие начало события, целиком — клиент должен показать подтверждение с периодами. Дедлайн отказа — из Setting; отмена невозможна после начала любого события периода. Изменения и аудит атомарны, повторные одинаковые запросы идемпотентны.',
  }),
  Week_list: c('Получить события недели со счётчиками участников', list('WeekEvent'), {
    query: 'WeekQuery',
    errors: [400],
    description:
      'Интервал [from, to) в UTC, не более 8 суток (для недели в зоне игрока с переходом летнего времени). Отменённые исключены. invitedCount — текущий состав согласно GUILD/KP/PACK; attendingCount — этот состав за вычетом активных отсутствий на начало события. Пересечения не вычитаются дважды. GS и причины отсутствий не возвращаются.',
  }),
  Auctions_get: c('Получить лот по ссылке', 'AuctionListRow', { errors: [404] }),
  Auctions_list: c('Список лотов аукциона', 'AuctionListPage', {
    query: 'AuctionsQuery',
    errors: [400],
    description:
      'Вкладки экрана аукциона (план 6, п. 10) — страницей (limit/offset, #389): status=OPEN (по умолчанию) — по ближайшему окончанию, CLOSED и CANCELLED — новые сверху; последний ключ сортировки — id, строки не пропадают и не дублируются между страницами, total — число лотов вкладки. status=CLOSED — общая вкладка «Завершённые» (#388): лоты PENDING_HANDOFF (ожидающие выдачи, первыми) и CLOSED. Ставки видны всем членам гильдии и подгружаются только для лотов страницы; topBid — ведущая, myBid — только собственные ставки просматривающего, winner — победитель после окончания торгов с отметкой о передаче предмета. История и ставки лота — auctions/:id/bids и realtime (#97).',
  }),
  Auctions_lootLog: c('Лут-лог — история полученного лута', 'LootLogPage', {
    query: 'LootLogQuery',
    errors: [400],
    description:
      'Публичная история фактических выдач (план 2.4/2.9): предмет, получатель, событие и фактическая стоимость из append-only журнала ДКП. Отменённые лоты и лоты без выдачи не представлены; фильтры memberId/eventId/itemId работают по одному и в сочетании через И. eventId/eventName/eventStartsAt = null — лот вне ивента, «хранилище гильдии» (#137); фильтр по eventId такие строки не находит, по itemId — находит. lotStatus и handedOffAt (#388) отличают выданный предмет от ожидающего выдачи; у выдач до появления отметки время передачи неизвестно. GS и скриншоты не возвращаются.',
  }),
  Auctions_lotDefaults: c('Начальные значения лота вне ивента', 'LotDefaults', {
    access: officer,
    errors: [404],
    description:
      'Дефолты формы создания лота «хранилища гильдии» (#137): стартовая цена — рекомендованная цена справочника (иначе 0), остальное — из настроек аукциона (план 6, п. 1).',
  }),
  Auctions_createLot: c('Создать лот вне ивента — «хранилище гильдии»', 'AuctionLot', {
    access: officer,
    body: 'CreateStandaloneLot',
    errors: [400, 403, 404],
    description:
      'Лот без ивента и дропа ивента (план 2.4, #137): предмет выбирается явно из справочника, создаётся дроп с eventId=null и открытый лот с теми же снапшотами и таймерами, что у лота по дропу (план 6): живая раздача — таймер от первой ставки, длинный лот — от открытия. Пишется в аудит, новый лот сразу рассылается в общий канал списка. Продлить/отменить такой лот может только Глава/Админ — ивента и РЛ нет.',
  }),
  Dashboard_get: c('Получить четыре виджета главной', 'Dashboard', {
    description:
      'День — по Москве; максимум 5 событий. Команда — свой пак, GS только Главе/Админу. audit=null у рядового, иначе 10 последних записей. auction — виджет «Мой аукцион»: открытый лот с ближайшим окончанием среди ставок игрока (2.8), null — ставок нет.',
  }),
  Dashboard_wallet: c('Кошелёк — баланс и замороженные очки', 'MemberWallet', {
    access: 'Только член гильдии с привязанным Member.',
    errors: [403],
    description:
      'Карточка «Мой кошелёк» (план 2.8, 6 п. 5, issue #81). balance — фактическая сумма append-only журнала: ставки не списывают заранее. frozen — ожидаемые списания по открытым лотам, где игрок ведёт: для каждого лота только ведущая ставка, полная стоимость с уже применёнными наценкой и скидкой; перебитая ставка, отменённый и завершённый лот исключены. available = balance − frozen — предел полной стоимости новой ставки. lots — лоты заморозки по ближайшему окончанию; фактическое списание попадает в balance при завершении лота.',
  }),
  Dashboard_absences: c('Ближайшие отсутствия — виджет главной', list('Absence'), {
    description:
      'Виджет «Мои отсутствия» (план 2.8): не больше трёх активных заявок игрока — идущие сейчас первыми, дальше по началу периода. Отбор и срез — в базе (#389): виджет опрашивается каждые 15 секунд и не скачивает список заявок страницами. Период и название заявки на ивент — от ивента. Без привязанного Member — пустой список.',
  }),
  App_getHealth: c('Проверить состояние API и БД', 'Health', {
    public: true,
    description: 'При недоступности БД HTTP 200 и db=down.',
  }),
  App_getGuild: c(
    'Получить название гильдии',
    object({ name: str, hasCrest: { type: 'boolean' } }),
  ),
  GuildSettings_crest: c(
    'Получить герб гильдии',
    { type: 'string', format: 'binary' },
    { errors: [404], description: 'PNG или WebP; доступен участникам гильдии.' },
  ),
  GuildSettings_update: c(
    'Сохранить название и герб гильдии',
    object({ name: str, hasCrest: { type: 'boolean' } }),
    {
      body: 'GuildSettingsInput',
      bodyType: 'multipart/form-data',
      access: leader,
      errors: [400, 403, 404],
      description:
        'Название от 1 до 80 символов; необязательный PNG/WebP с прозрачностью, до 2 МБ и 1024×1024.',
    },
  ),
  App_getCombatRoles: c('Получить названия боевых ролей', 'CombatRoles', { public: true }),
  Auth_providers: c(
    'Проверить доступность входа через Discord',
    object({ discord: { type: 'boolean' } }),
    {
      public: true,
      description:
        'Возвращает только доступность OAuth без Client ID, секретов и callback. Пустая или частичная конфигурация отключает Discord, резервный вход администратора остаётся доступен.',
    },
  ),
  Auth_discordLogin: {
    summary: 'Войти через Discord',
    public: true,
    status: 302,
    description:
      'Открывайте адрес в браузере. Перенаправляет на Discord OAuth2. Если Discord не настроен, возвращает 503.',
    errors: [503],
  },
  Auth_discordCallback: {
    summary: 'Обработать возврат Discord OAuth2',
    public: true,
    status: 302,
    description:
      'Служебный callback Passport: устанавливает сессию и перенаправляет на WEB_URL. Не вызывается вручную.',
    errors: [401, 503],
  },
  Auth_me: c('Получить текущую сессию', 'Me', {
    access: 'Любой вошедший аккаунт, включая непривязанный Discord.',
  }),
  Auth_adminLogin: c('Войти резервным администратором', 'LoginResult', {
    public: true,
    body: 'AdminLogin',
    errors: [429],
    description:
      'Устанавливает httpOnly-cookie dkp.sid. Неверные данные: HTTP 200, ok=false. Лимит: 5 запросов за 15 минут с одного IP-адреса, включая успешные входы.',
  }),
  Auth_logout: c('Завершить сессию', 'Ok', {
    public: true,
    description: 'Удаляет сессию и cookie dkp.sid.',
  }),
  Auth_testLogin: c('Войти тестовым пользователем', 'TestLoginResult', {
    public: true,
    body: 'TestLogin',
    description:
      'Только при AUTH_TEST_MODE=true. Имя должно начинаться с test-. Неверное имя: HTTP 200, ok=false.',
    errors: [404],
  }),
  Auth_createLinkRequest: c('Подать заявку на привязку Discord', 'Ok', {
    body: 'CreateLinkRequest',
    description:
      'Создаёт или редактирует актуальную ожидающую анкету. Обязательны GS и ранее загруженные собственные скриншоты. До приёма доступа к разделам гильдии нет.',
    access: 'Вошедший Discord-аккаунт.',
    errors: [400, 409],
  }),
  Auth_listLinkRequests: c('Получить очередь заявок на привязку', list('LinkRequest'), {
    access: leader,
  }),
  Auth_approveLinkRequest: c('Подтвердить привязку Discord', 'Ok', {
    access: leader,
    errors: [404, 409],
    description:
      'Приём атомарно переносит анкету и подтверждение GS в профиль и пишет аудит. Старую неполную анкету игрок должен обновить; отклонения нет.',
  }),
  Auth_myLinkRequest: c('Получить собственную ожидающую анкету', 'MyLinkRequest', {
    access: 'Любой вошедший аккаунт. Только своя анкета; null, если её нет.',
  }),
  Auth_getLinkRequest: c('Получить профиль заявителя', 'LinkRequest', {
    access: leader,
    errors: [404],
  }),
  Screenshots_upload: c('Загрузить приватный скриншот', 'Id', {
    body: 'ScreenshotUpload',
    bodyType: 'multipart/form-data',
    access: 'Вошедший Discord-аккаунт.',
    errors: [400, 413],
    description:
      'Поле file: PNG, JPG/JPEG или WebP до 10 МБ включительно и 40 млн пикселей. Возвращённый id указывается в screenshotIds анкеты или записи GS. Изображение полностью декодируется до записи.',
  }),
  Screenshots_download: c(
    'Открыть приватный скриншот',
    { type: 'string', format: 'binary' },
    {
      responseTypes: ['image/png', 'image/jpeg', 'image/webp'],
      access: 'Владелец файла, Глава, Админ или лидер группы в контексте состава.',
      errors: [404],
      description:
        'Для остальных — 404. Cache-Control: private, no-store. Прямые ссылки проверяют те же права.',
    },
  ),
  Members_roster: c('Получить состав гильдии', list('RosterMember'), {
    query: 'RosterQuery',
    errors: [400],
  }),
  Members_getOne: c('Получить участника', 'RosterMember', { errors: [404] }),
  Members_blocked: c('Вкладка «Заблокированные» состава', list('BlockedMember'), {
    access: leader,
    description:
      'Покинувшие гильдию (issue #149): свежие блокировки сверху. Основной состав их не видит; данные (ДКП, класс, лут) сохранены.',
  }),
  Members_changeRank: c('Изменить ранг участника', 'Member', {
    access: leader,
    body: 'ChangeRank',
    errors: [404, 409],
    description: 'Назначаемый ранг — MEMBER или OFFICER. Комментарий обязателен.',
  }),
  Members_block: c('Заблокировать учётку покинувшего гильдию', 'BlockedMember', {
    access: leader,
    body: 'BlockMember',
    errors: [400, 404, 409],
    description:
      'Заблокированный видит экран «Гильдия закрыла свои врата для тебя», весь остальной API для него закрыт (кроме /auth/me и выхода). Все активные ставки на открытых лотах удаляются той же транзакцией, комнатам лотов уходит свежий срез. Главу и админа блокировать нельзя; ДКП, класс, роль и выкупленные лоты сохраняются. Комментарий обязателен, действие уходит в аудит.',
  }),
  Members_unblock: c('Разблокировать вернувшегося участника', 'RosterMember', {
    access: leader,
    body: 'BlockMember',
    errors: [400, 404, 409],
    description:
      'Возвращает доступ к сайту; ранг и история не менялись (issue #149). Комментарий обязателен, действие уходит в аудит.',
  }),
  Events_list: c('Получить расписание', list('Event'), { query: 'EventsQuery' }),
  Events_getOne: c('Получить ивент', 'EventDetail', { errors: [404] }),
  Events_create: c('Создать ивент', 'Id', {
    access:
      'Обязательный ивент — Офицер, Глава или Админ; добровольный — любой активный участник или резервный Админ.',
    body: 'CreateEvent',
    errors: [400, 403, 404, 409],
    description:
      'Конец позже начала. Плата ДКП фиксируется при запуске ивента. participation=VOLUNTARY создаёт добровольный ивент (#351): только единичный для всей гильдии, без платы ДКП. Создатель с профилем игрока становится организатором и РЛ; резервный Админ указывает raidLeadId активного игрока. Старт и завершение не открывают окна чек-ин кодов. Без поля participation создаётся обязательный ивент. Режим дальше не меняется.',
  }),
  Events_createSeries: c('Создать серию ивентов', 'CreatedSeries', {
    access: officer,
    body: 'CreateEventSeries',
    errors: [400, 404, 409],
    description:
      'repeat: DAILY, WEEKDAYS, WEEKLY, MONTHLY или YEARLY; interval задаёт шаг повторения. until — включительная граница начала или null для бессрочной серии. Первый ивент входит всегда. weekdays: 0=воскресенье, 6=суббота в календарном смещении offsetMinutes. monthPattern: DATE, ORDINAL или LAST по дате первого ивента. Время UTC и длительность сохраняются. created — количество экземпляров, созданных сразу. Серия доступна только обязательным ивентам.',
  }),
  Events_deleteSeries: c('Удалить серию ивентов', 'DeletedSeries', {
    access: 'Глава, Админ, Офицер или назначенный РЛ своего ивента.',
    errors: [404, 409],
    description:
      'Только если все ивенты серии в статусе PLANNED. Ивенты с лотами аукциона блокируют удаление (лоты живут независимо — раздел 2.4); дропы без лотов удаляются вместе с ивентами. Код чек-ина, отметки посещения или записи журнала ДКП хотя бы у одного ивента серии тоже блокируют удаление — серию отменяют, а не удаляют.',
  }),
  Events_deleteOne: c('Удалить запланированный ивент', 'Ok', {
    access: 'Глава, Админ, Офицер или назначенный РЛ своего ивента.',
    errors: [404, 409],
    description:
      'Только PLANNED. Ивент с лотом аукциона не удаляется (лоты живут независимо — раздел 2.4); дропы без лотов удаляются каскадом вместе с ивентом. Сгенерированный код чек-ина, отметки посещения или записи журнала ДКП блокируют удаление — ивент отменяют, а не удаляют.',
  }),
  Events_update: c('Изменить ивент', 'Id', {
    access: 'Глава, Админ, Офицер или назначенный РЛ своего ивента.',
    body: 'UpdateEvent',
    errors: [400, 404, 409],
    description:
      'editScope=SERIES применяет изменения ко всем запланированным экземплярам, включая будущие, если у пользователя есть право управлять ими. Время серии можно сдвинуть на seriesTimeShiftMinutes, длительность задать в seriesDurationMinutes. Без editScope редактируется один ивент. Плату ДКП можно менять до запуска. Глава, Админ и Офицер могут сменить РЛ у запланированного или идущего ивента. После завершения и отмены параметры доступны для просмотра.',
  }),
  Events_changeStatus: c('Изменить статус ивента', 'EventStatus', {
    access: 'Глава, Админ, Офицер или назначенный РЛ своего ивента.',
    body: 'ChangeEventStatus',
    errors: [404, 409],
    description:
      'PLANNED → RUNNING/CANCELLED. При CANCELLED с cancelScope=SERIES отменяются запланированные и идущие экземпляры, а будущие повторы прекращаются. Обязательный ивент: RUNNING → FINALIZING/CANCELLED — «Завершить ивент» той же транзакцией открывает окно финального кода и переводит ивент в «Подведение итогов» (запрос с FINISHED понимается так же: итоги ещё не подведены). «Завершён» такой ивент получает только «Подвести итоги» — POST /conduct/summary, в том числе без корректировок; отменить его после окончания рейда нельзя. Добровольный ивент без кодов и итогов: RUNNING → FINISHED/CANCELLED. «Начать ивент» (RUNNING) той же транзакцией открывает окно стартового кода: окно идёт от момента запроса на checkin.windowSec, расписание ивента на него не влияет. Сам код возвращают GET /checkin/code. Без этих переходов окно кода не открывается. При окончании рейда обязательного ивента назначенному РЛ начисляется 10% от его ДКП за отметки с округлением вверх. Поздняя отметка дополняет бонус до новой расчётной суммы.',
  }),
  Events_signup: c('Записаться на добровольный ивент', 'Ok', {
    access: 'Участник с привязанным Member.',
    errors: [400, 403, 404, 409],
    description:
      'Самозапись (#353): только добровольный ивент при открытом наборе и до фактического старта. Лимит мест общий с ручным составом; гонка за последнее место даёт место одному запросу, остальные получают 409. Повторная заявка — 409, второе место не занимает.',
  }),
  Events_leave: c('Отменить свою запись на ивент', 'Ok', {
    access: 'Участник с привязанным Member.',
    errors: [400, 403, 404, 409],
    description:
      'Выход из набора (#353) до фактического старта, включая запись, добавленную организатором; работает и при закрытом наборе. Место освобождается, заявка на отсутствие не создаётся.',
  }),
  Events_setSignupOpen: c('Открыть или закрыть набор ивента', 'Ok', {
    access: 'Глава, Админ, любой Офицер или организатор этого добровольного ивента.',
    body: 'EventSignupOpen',
    errors: [400, 403, 404, 409],
    description:
      'Только до фактического старта (#353). Закрытый набор блокирует самозапись, но не выход и не ручные изменения состава. Действие пишется в аудит.',
  }),
  Events_addSignup: c('Добавить участника в набор ивента', 'Ok', {
    access: 'Глава, Админ, любой Офицер или организатор этого добровольного ивента.',
    body: 'EventSignupAdd',
    errors: [400, 403, 404, 409],
    description:
      'Ручной состав (#353): активный участник добавляется до завершения или отмены ивента независимо от состояния набора. Делит общий лимит мест с самозаписью; дубль — 409. Действие пишется в аудит.',
  }),
  Events_removeSignup: c('Убрать участника из набора ивента', 'Ok', {
    access: 'Глава, Админ, любой Офицер или организатор этого добровольного ивента.',
    errors: [400, 403, 404, 409],
    description:
      'Ручной состав (#353): удаление до завершения или отмены ивента; место освобождается. Действие пишется в аудит.',
  }),
  CheckIn_playerView: c('Получить варианты чек-ин кода', 'PlayerCheckIn', {
    access: 'Участник с привязанным Member.',
    errors: [404, 409, 429],
    description:
      '30 запросов в минуту на аккаунт. Варианты доступны в активном окне — его открывает управляющий кнопками «Начать ивент» и «Завершить ивент». Финальное окно действует, пока открыто, при статусах ивента FINALIZING и FINISHED; отменённый ивент — 409.',
  }),
  CheckIn_submit: c('Отправить выбранный чек-ин код', 'CheckInResult', {
    access: 'Участник с привязанным Member.',
    body: 'SubmitCheckIn',
    errors: [404, 409, 429],
    description:
      'Одна попытка на фазу. Проверка, отметка, начисление и аудит атомарны; одновременные попытки не удваивают ДКП. Лимит: 10 запросов в минуту на аккаунт, отдельно от просмотра вариантов и ставок.',
  }),
  CheckIn_raidLeadView: c('Получить чек-ин код для управляющего ивентом', 'RaidLeadCheckIn', {
    access: eventManagers,
    errors: [404, 403, 409],
    description:
      'Код открытой фазы и границы её окна. Пока фазу не запускали, windowState=NOT_OPEN_YET (у ивента после рейда без кодов — CLOSED), код пустой, границы null. Границы окна возвращаются и после его закрытия; отметиться в закрытое окно нельзя.',
  }),
  Conduct_applySummary: c(
    'Подвести итоги: применить корректировки и завершить ивент',
    'EventSummaryApplied',
    {
      access: eventManagers,
      body: 'ApplyEventSummary',
      errors: [400, 404, 409],
      description:
        'CHECKIN, REVOKE_CHECKIN, EXCUSE и DKP применяются одной serializable-транзакцией с аудитом. Ивент в «Подведении итогов» (#399) тем же запросом становится FINISHED — в ответе finished=true; смена статуса, корректировки и квитанция атомарны, при любой ошибке ивент остаётся в «Подведении итогов». Пустой список действий — подтверждение итогов без правок — допустим только такому ивенту; у завершённого он даёт 409 «Итоги уже подведены», у прочих — 409. EXCUSE оформляет отсутствие на конкретный ивент с обязательной причиной, в том числе после завершения. CHECKIN с фазой BOTH добавляет недостающие отметки обеих фаз. REVOKE_CHECKIN снимает выбранную отметку и при ранее начисленных ДКП добавляет компенсирующую запись и пересчитывает бонус РЛ. Существующие записи журнала сохраняются. Отменённый ивент доступен только для чтения, включая повторное получение ранее выданной квитанции. requestId — UUID; точный повтор тем же автором возвращает repeated=true, finished=false без повторных начислений. При неизвестном результате повторять тот же requestId и payload; изменение payload/автора/ивента под тем же ID даёт 409. Не более 1000 действий за запрос (технический предел). Участники проверяются по текущему составу GUILD/KP/PACK.',
    },
  ),
  Conduct_checklist: c('Получить чек-лист посещения', list('ChecklistRow'), {
    access: eventManagers,
    errors: [404],
    description:
      'Текущий состав согласно GUILD/KP/PACK, без GS. attendanceStatus и automaticStatus вычисляются по действующим PASSED/MANUAL отметкам и оформленным отсутствиям. statusIsManual сохраняется для совместимости и всегда false. Уважительная без кодов не приносит очков. dkpEarned — сумма существующих записей ledger, а не расчёт по статусу.',
  }),
  Conduct_manualCheckIn: c('Подтвердить чек-ин вручную', 'Ok', {
    access: eventManagers,
    body: 'ManualCheckIn',
    description:
      'Отметка, доля ДКП из Setting и аудит атомарны. Повтор уже принятой фазы даёт 409, включая гонку с самостоятельным чек-ином.',
    errors: [404, 409],
  }),
  Conduct_manualDkp: c('Добавить ручное начисление или корректировку ДКП', 'Id', {
    access: eventManagers,
    body: 'ManualDkp',
    errors: [404, 409],
    description:
      'Новая запись append-only журнала и аудит сохраняются атомарно; существующие записи не меняются. Комментарий обязателен.',
  }),
  Absences_mine: c('Получить свои активные отсутствия', 'AbsencePage', {
    query: 'AbsencesQuery',
    access: 'Участник с привязанным Member.',
  }),
  Absences_candidates: c(
    'Получить участников для оформления отсутствия',
    list('AbsenceCandidate'),
    {
      access: 'Лидер КП или пака видит активных участников своей группы.',
    },
  ),
  Absences_list: c('Получить доступные активные отсутствия', 'AbsencePage', {
    query: 'AbsencesQuery',
    access: 'Глава и Админ видят все заявки; лидеры КП и паков — заявки своей группы.',
    description:
      'Страница (limit/offset, #389): новые сверху. Права применяются до среза — лидер без права absence.see получает только заявки игроков своих пака, КП или группы; причины чужих заявок не раскрываются (план 2.3).',
  }),
  Absences_forEvent: c('Получить отсутствия на момент ивента', list('EventAbsence'), {
    query: 'AbsencesQuery',
    description:
      'eventId укажите для включения отсутствий, привязанных к конкретному ивенту; отсутствие ID возвращает только календарные заявки. При отсутствии startsAt используется текущее время.',
  }),
  Absences_create: c('Оформить отсутствие', 'Id', {
    access: 'Участник с привязанным Member.',
    body: 'CreateAbsence',
    errors: [403, 409],
    description:
      'memberId необязателен: без него оформляется своё отсутствие; лидер КП или пака может выбрать активного участника своей группы. dateTo > dateFrom; интервал полуоткрытый. События, чей дедлайн на момент подачи истёк, не покрываются.',
  }),
  Absences_cancel: c('Отменить своё отсутствие', 'Ok', {
    errors: [404, 409],
    description: 'Только своё отсутствие до его начала.',
  }),
  Absences_markSeen: c('Отметить отсутствие как увиденное', 'Ok', {
    access: 'Глава, Админ, лидер КП или пака автора отсутствия.',
    errors: [404],
    description:
      'Не меняет статус отсутствия. Отметка и аудит атомарны; повторные/одновременные запросы идемпотентны. Доступно также резервному админу без Member. seenBy в обоих списках содержит ID участников и system-admin для резервного администратора.',
  }),
  Dkp_list: c('Получить журнал ДКП', 'DkpPage', {
    query: 'DkpQuery',
    description: 'Append-only журнал, баланс вычисляется суммой записей.',
  }),
  Dkp_balances: c('Получить балансы участников', list('Balance')),
  Dkp_grant: c('Начислить ДКП участнику', object({ id: str, repeated: { type: 'boolean' } }), {
    body: 'AdminDkpGrant',
    access: 'Глава и Админ, включая резервного админа без Member.',
    errors: [400, 403, 404, 409],
    description:
      'Положительное начисление и аудит создаются атомарно; requestId защищает повтор. Автор — в аудите и в createdById записи журнала.',
  }),
  Dkp_memberBalance: c('Получить баланс участника', 'Balance', { errors: [404] }),
  Audit_list: c('Получить журнал действий', 'AuditPage', {
    access: 'Офицер, Глава и Админ — полный журнал; участник — личные записи.',
    query: 'AuditQuery',
    description:
      'Личная область выбирается до фильтров и пагинации; групповые детали скрыты. Фильтры объединяются через И. system=true исключает отмеченные действия Админа. Новые записи первыми.',
    errors: [400],
  }),
  Audit_actions: c('Получить доступные действия аудита', array(str)),
  Profiles_addGearScore: c('Добавить свой GS со скриншотами', 'Ok', {
    body: 'AddGearScore',
    errors: [400, 403],
    description:
      'Только владелец профиля. Скриншоты должны принадлежать его аккаунту. История GS сохраняется.',
  }),
  Profiles_get: c('Получить профиль игрока', 'Profile', {
    errors: [404],
    description:
      'loot — полученный лут (план 2.5, #99): свежие выдачи с фактической стоимостью из журнала; lotStatus и handedOffAt отличают выданный предмет от ожидающего выдачи (#388); lootTotal — всего выдач, полная история — auctions/loot-log с фильтром по игроку.',
  }),
  Profiles_updateOwn: c('Изменить свою роль и оружие', 'Ok', {
    access: 'Только владелец профиля с привязанным Member.',
    body: 'UpdateOwnProfile',
    errors: [400, 404],
    description:
      'Комментарий обязателен при изменении роли или оружия; при смене только своего аватара он необязателен. Изменение фиксируется в аудите.',
  }),
  Rules_get: c('Получить страницу правил', 'RulesPage', { errors: [400, 404] }),
  Rules_history: c('Получить историю версий правил', 'RulesVersionPage', {
    query: 'RulesVersionsQuery',
    errors: [400, 404],
    description:
      'Страница истории (limit/offset, #389): версии по убыванию номера, total — число версий страницы.',
  }),
  Rules_version: c('Получить сохранённую версию правил', 'RulesVersion', { errors: [400, 404] }),
  Rules_update: c('Опубликовать новую версию правил', 'RulesPage', {
    access: leader,
    body: 'UpdateRules',
    errors: [400, 404, 409],
    description:
      'expectedVersion защищает от перезаписи параллельных изменений. Записывает историю и аудит.',
  }),
  Rules_restore: c('Восстановить правила из версии', 'RulesPage', {
    access: leader,
    body: 'RestoreRules',
    errors: [400, 404, 409],
    description: 'Создаёт новую версию; история сохраняется. expectedVersion обязателен.',
  }),
  DiscordSettings_get: c('Получить каналы Discord', 'DiscordSettings', { access: leader }),
  DiscordSettings_update: c('Изменить каналы Discord', 'DiscordSettings', {
    access: leader,
    body: 'DiscordSettingsUpdate',
    errors: [400, 502],
  }),
  DiscordSettings_test: c('Проверить доставку Discord', 'DiscordTest', {
    access: leader,
    errors: [400, 502],
    status: 201,
  }),
  DiscordSettings_testStatus: c('Статус проверки Discord', 'DiscordTestStatus', {
    access: leader,
    errors: [400],
  }),
  Settings_getAll: c('Получить настройки системы', 'Settings'),
  Settings_update: c('Изменить настройки системы', 'Settings', {
    access: leader,
    body: 'UpdateSettings',
    errors: [400],
    description:
      'Частичное обновление известных ключей. Весь запрос проверяется реестром до записи; изменения и аудит атомарны. Неизменённые значения не создают аудит.',
  }),
  Settings_getGameTime: c('Получить настройки игрового цикла', 'GuildGameTime', { errors: [404] }),
  Settings_updateGameTime: c('Изменить настройки игрового цикла', 'GuildGameTime', {
    access: leader,
    body: 'GameTimeSettings',
    errors: [400, 404],
    description:
      'Якорь и длительности сохраняются вместе с аудитом в транзакции. Повтор тех же значений не создаёт аудит.',
  }),
  EventTypes_list: c('Получить типы ивентов', list('EventType')),
  EventTypes_create: c('Создать тип ивента', 'EventType', {
    access: officer,
    body: 'EventTypeInput',
    errors: [409],
  }),
  EventTypes_rename: c('Переименовать тип ивента', 'EventType', {
    access: officer,
    body: 'EventTypeInput',
    errors: [404, 409],
  }),
  EventTypes_remove: c('Удалить тип ивента', 'Ok', { access: officer, errors: [404] }),
  Items_list: c('Получить справочник предметов', 'ItemPage', {
    query: 'ItemsQuery',
    errors: [400],
    description:
      'Справочник предметов аукциона (план 2.4). Поиск по части названия без учёта регистра и фильтры применяются до пагинации. targetRole проверяет наличие роли в поле «Кому нужна», total учитывает все фильтры.',
  }),
  Items_options: c('Полный список предметов для форм выбора', list('ItemOption'), {
    description:
      'Весь справочник по алфавиту без страниц и без числа лотов (#389): выбор предмета лота, дропа, желаемого предмета и фильтр лут-лога — страницы справочника не обрезают выбор.',
  }),
  Items_detail: c('Карточка предмета для тултипа', 'ItemDetail', {
    errors: [404],
    description:
      'Иконка, тир и игровые характеристики (tlStats) из импорта игрового каталога TL (решение 30) — источник для тултипа при наведении в лотах, лут-логе и справочнике. null у tlStats — предмет создан офицерами вручную. Читают все члены гильдии.',
  }),
  Items_create: c('Создать предмет', 'Item', {
    access: officer,
    body: 'ItemInput',
    errors: [400, 409],
    description: 'Изменение пишется в аудит (план 2.9).',
  }),
  Items_update: c('Изменить предмет', 'Item', {
    access: officer,
    body: 'UpdateItemInput',
    errors: [400, 404, 409],
  }),
  Items_remove: c('Удалить предмет', 'Ok', {
    access: officer,
    body: 'RemoveItemInput',
    errors: [400, 404, 409],
    description:
      'Предмет, связанный с дропом, не удаляется (409). После удаления предмет исчезает из желаемых предметов игроков.',
  }),
  Loot_list: c('Получить дроп и лоты ивента', list('LootDrop'), {
    access: eventManagers,
    errors: [403, 404],
    description:
      'Просмотр управляющим ивента на любом статусе, включая отменённый (план 2.6). Связанные лоты продолжают торги независимо от статуса ивента.',
  }),
  Loot_defaults: c('Получить начальные значения лота по предмету', 'LotDefaults', {
    access: eventManagers,
    errors: [404],
    description:
      'Стартовая цена — рекомендованная цена справочника (иначе 0), остальные значения — из настроек аукциона (план 6, п. 1).',
  }),
  Loot_createDrop: c('Зафиксировать дроп на ивенте', 'LootDrop', {
    access: eventManagers,
    body: 'CreateDrop',
    errors: [400, 403, 404, 409],
    description:
      'Фиксация выпавшего предмета из справочника с привязкой к ивенту; пишется в аудит. Доступно на запланированном или идущем ивенте (2.6).',
  }),
  Loot_createLot: c('Создать открытый лот по дропу', 'AuctionLot', {
    access: eventManagers,
    body: 'CreateLot',
    errors: [400, 403, 404, 409],
    description:
      'Живая раздача (FIRST_BID): таймер торгов запускается от первой ставки (endsAt=null до неё), без ставок лот закрывается по noBidTimeoutSec. Длинный лот (OPENING): отсчёт от открытия, endsAt = создание + длительность. Длительность задаётся значением и единицей (минуты/дни): живая раздача 30–600 сек, длинный лот до 14 дней. Наценка и разметка предмета фиксируются на лоте (план 6, п. 6). Повторный лот по тому же дропу — 409.',
  }),
  Bids_list: c('Получить открытую историю ставок лота', list('Bid'), {
    errors: [404],
    description:
      'Ставки видны всем членам гильдии (план 6: открытый аукцион). Порядок — по времени.',
  }),
  Bids_place: c('Сделать ставку', 'PlaceBidResult', {
    body: 'PlaceBid',
    errors: [400, 403, 404, 409, 429],
    description:
      'Первая ставка — не ниже стартовой цены, следующие — не ниже текущей плюс шаг; принимаются только на действующий лот в пределах серверного времени. Полная стоимость с наценкой (округление вверх) вместе с замороженными суммами по другим лотам не может превышать баланс журнала ДКП. Живая раздача запускает торговый таймер от первой ставки; ставка в окне анти-снайпа (включая точную границу) отсчитывает настроенное продление от времени ставки. Проверки атомарны (serializable), отклонённая ставка не оставляет побочных эффектов; принятая пишется в аудит. Лимит: 20 запросов в минуту на аккаунт по всем лотам.',
  }),
  AuctionManage_extend: c('Продлить лот', 'LotManageResult', {
    access: lotManagers,
    body: 'ExtendLot',
    errors: [400, 403, 404, 409],
    description:
      'Продление действующего лота с запущенным таймером: время прибавляется к текущему окончанию. Живая раздача до первой ставки (409) и истекающий лот (409 — закрывается обработчиком) не продлеваются. Причина обязательна и пишется в аудит с автором (план 6, п. 8, 2.9).',
  }),
  AuctionManage_cancel: c('Отменить лот', 'LotManageResult', {
    access: leader,
    body: 'CancelLot',
    errors: [400, 403, 404, 409],
    description:
      'Отмена только действующего лота — Главой/Админом, в том числе для лота ивента (#386): замороженные суммы ставок возвращаются автоматически (заморозка считается по открытым лотам), записей журнала нет. Отменённый лот доступен для просмотра и больше не меняется (план 6, п. 8 и 10).',
  }),
  AuctionManage_restart: c('Начать лот заново', 'LotManageResult', {
    access: leader,
    body: 'RestartLot',
    errors: [400, 403, 404, 409],
    description:
      'Перезапуск действующего лота с неистёкшими торгами — Главой/Админом (#386): тот же лот, предмет, связь с ивентом и зафиксированные условия торгов. Ставки прежнего раунда снимаются (заморозка освобождается), следующая ставка принимается от стартовой цены. Длинный лот отсчитывает исходную длительность от перезапуска, живая раздача снова ждёт первую ставку; продления и анти-снайп сбрасываются, дата создания не меняется. Победитель и списание не создаются. Снятие ставок, сброс таймеров и аудит атомарны.',
  }),
  AuctionManage_close: c('Завершить лот досрочно', 'LotManageResult', {
    access: leader,
    body: 'CloseLotEarly',
    errors: [400, 403, 404, 409],
    description:
      'Досрочное завершение действующего лота: победитель — автор ведущей ставки, списание как при обычном закрытии (одна запись AUCTION_SPEND); с победителем лот переходит в «Ожидает выдачи» (#388), без ставок — закрывается без победителя и расхода. Право — только Глава/Админ (план 6, п. 8).',
  }),
  AuctionManage_award: c('Назначить победителя вручную', 'LotManageResult', {
    access: leader,
    body: 'AssignWinner',
    errors: [400, 403, 404, 409],
    description:
      'Ручной победитель действующего лота (торги останавливаются) или смена победителя завершённого: получатель — любой игрок, цена произвольная, включая 0, без наценки; списание сразу, баланс может уйти в минус. При смене прежнему победителю возвращается уплаченная сумма новой записью журнала, получение переходит новому. Лот с победителем ждёт выдачи (#388): новый получатель ждёт своего подтверждения даже после передачи предмета прежнему, смена только цены у того же получателя отметку о выдаче сохраняет. Отменённый лот не меняется (409). Повтор запроса с тем же requestId — без новых записей (repeated=true).',
  }),
  AuctionManage_handoff: c('Подтвердить выдачу предмета', 'LotHandoffResult', {
    access: officer,
    body: 'ConfirmLotHandoff',
    errors: [400, 403, 404, 409],
    description:
      'Подтверждение фактической передачи предмета лота в ожидании выдачи (#388, решение 28) — Главой, Админом или любым Офицером, в том числе для лота вне ивента. В теле — получатель (winnerId): если победителя переназначили, подтверждение для прежнего отклоняется (409). Сохраняются автор и время выдачи, действие пишется в аудит, ДКП не меняются — списание выполнено при окончании торгов. Повтор (повторное нажатие или второй оператор) возвращает уже зафиксированный результат (repeated=true) без новых записей. 409 — торги идут, лот отменён, без победителя или уже завершён (в том числе до появления отметки: исторические данные не дополняются).',
  }),
};

export const extraSchemas = {
  DiscordDmProfile: object({
    available: { type: 'boolean' },
    outbid: { type: 'boolean' },
    won: { type: 'boolean' },
    blocked: { type: 'boolean' },
    delivered: { type: 'boolean' },
    testStatus: {
      type: 'string',
      enum: ['PENDING', 'SENT', 'FAILED', 'CANCELLED'],
      nullable: true,
    },
  }),
  DiscordDmPreferences: object({
    outbid: { type: 'boolean' },
    won: { type: 'boolean' },
    reason: { type: 'string', minLength: 1, maxLength: 300 },
  }),
  TelegramProfile: object({
    available: { type: 'boolean' },
    status: {
      type: 'string',
      enum: ['DISCONNECTED', 'LINK_PENDING', 'CONFIRMATION_PENDING', 'CONNECTED', 'BLOCKED'],
    },
    outbid: { type: 'boolean' },
    won: { type: 'boolean' },
    botUrl: { type: 'string', format: 'uri', nullable: true },
    testStatus: {
      type: 'string',
      enum: ['PENDING', 'SENT', 'FAILED', 'CANCELLED'],
      nullable: true,
    },
  }),
  TelegramLink: object({
    url: { type: 'string', format: 'uri' },
    expiresAt: { type: 'string', format: 'date-time' },
  }),
  TelegramReason: object({ reason: { type: 'string', minLength: 1, maxLength: 300 } }),
  TelegramConfirmation: object({
    code: { type: 'string', pattern: '^\\d{6}$' },
    reason: { type: 'string', minLength: 1, maxLength: 300 },
  }),
  TelegramPreferences: object({
    outbid: { type: 'boolean' },
    won: { type: 'boolean' },
    reason: { type: 'string', minLength: 1, maxLength: 300 },
  }),
  TelegramUpdate: { type: 'object', additionalProperties: true },
  OrgKp: object({
    id: str,
    name: str,
    guildId: str,
    leaderId: { ...str, nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
  }),
  OrgPack: object({
    id: str,
    name: str,
    kpId: str,
    leaderId: { ...str, nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
  }),
  GuildSettingsInput: object({ name: str, file: { type: 'string', format: 'binary' } }, ['name']),
  AbsencesQuery: object(
    {
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time' },
      eventId: str,
    },
    [],
  ),
};
