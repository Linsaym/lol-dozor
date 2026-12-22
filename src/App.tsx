import { useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  FlaskConical,
  FolderOpen,
  Gamepad2,
  KeyRound,
  LayoutDashboard,
  ChartNoAxesColumn,
  ListOrdered,
  LockKeyhole,
  Radio,
  ScanLine,
  Settings2,
  Shield,
  Swords,
  Unplug,
  UserRound,
} from "lucide-react";
import Account, {
  FinishedGame,
  AccountSettings,
  savedAccount,
} from "./Account";
import Analytics, {
  MatchReport,
  Portrait,
  type LinkHandler,
} from "./Analytics";
import brandMask from "./assets/brand-mask.png";
import {
  demoCatalog,
  gameImage,
  hasBundledPortrait,
  useCatalog,
  type Catalog,
} from "./catalog";
import { demoMatch, demoStats } from "./demo";
import { Mains, type ProfileSource } from "./Mains";
import { ChampionPicker } from "./Draft";
import { MatchDraft } from "./MatchDraft";
import MetaPage from "./MetaPage";
import {
  checkKey,
  desktop,
  errorText,
  getKeyStatus,
  issueText,
  openReference,
  porofessorUrl,
  sameAccount,
  saveKey,
  setPreparation,
  showPreparationLog,
  type AccountIdentity,
  type KeyStatus,
  type Position,
  type PreparationSettings,
} from "./game";
import { useLeagueClient, useMatchStats } from "./live";
import WindowBar from "./WindowBar";
import "./App.css";

type Page = "overview" | "analytics" | "account" | "settings" | "meta";

const routes = [
  { page: "overview", label: "Обзор", icon: LayoutDashboard },
  { page: "analytics", label: "Текущий матч", icon: Swords },
  { page: "meta", label: "Мета", icon: ChartNoAxesColumn },
  { page: "account", label: "Аккаунт", icon: UserRound },
  { page: "settings", label: "Настройки", icon: Settings2 },
] as const;

const phases: Record<string, string> = {
  Disconnected: "Клиент не подключён",
  None: "Ожидание матча",
  Lobby: "Лобби",
  Matchmaking: "Поиск матча",
  ReadyCheck: "Подтверждение матча",
  ChampSelect: "Выбор чемпионов",
  GameStart: "Загрузка игры",
  InProgress: "Матч идёт",
  Reconnect: "Переподключение",
  WaitingForStats: "Подведение итогов",
  PreEndOfGame: "Матч завершён",
  EndOfGame: "Матч завершён",
};

function preference(key: string, fallback: boolean) {
  const value = localStorage.getItem(`dozor.${key}`);
  return value === null ? fallback : value === "true";
}

const priorityGroups = [
  {
    key: "picks",
    toggle: "autoPick",
    title: "Автовыбор чемпиона",
    labels: ["Основной чемпион", "Запасной чемпион", "Запасной чемпион 2"],
  },
  {
    key: "bans",
    toggle: "autoBan",
    title: "Автобан чемпиона",
    labels: ["Основной бан", "Запасной бан", "Запасной бан 2"],
  },
] as const;
const draftPrioritiesKey = "dozor.draftPriorities";
const emptyPriorities = [null, null, null] as const;
const disabledPreparation: PreparationSettings = {
  autoAccept: false,
  picks: emptyPriorities,
  bans: emptyPriorities,
};

type PreparationPreferences = PreparationSettings & {
  autoPick: boolean;
  autoBan: boolean;
};

function savedPreparation(): PreparationPreferences {
  const defaults = {
    ...disabledPreparation,
    autoAccept: preference("autoAccept", false),
    autoPick: preference("autoPick", false),
    autoBan: preference("autoBan", false),
  };
  try {
    const saved = JSON.parse(
      localStorage.getItem(draftPrioritiesKey) ?? "null",
    ) as {
      picks?: unknown;
      bans?: unknown;
    } | null;
    const readPriorities = (value: unknown) =>
      Array.isArray(value)
        ? emptyPriorities.map((_, slot) => {
            const id: unknown = value[slot];
            return typeof id === "number" && Number.isSafeInteger(id) && id > 0
              ? id
              : null;
          })
        : emptyPriorities;
    const picks = readPriorities(saved?.picks);
    const bans = readPriorities(saved?.bans);
    return {
      ...defaults,
      autoPick: preference(
        "autoPick",
        picks.some((id) => id !== null),
      ),
      autoBan: preference(
        "autoBan",
        bans.some((id) => id !== null),
      ),
      picks,
      bans,
    };
  } catch {
    return defaults;
  }
}

function Brand() {
  return (
    <div className="brand">
      <img
        className="brand-icon"
        src={brandMask}
        alt=""
        width={56}
        height={56}
      />
      <span>
        LoL <b>Dozor</b>
      </span>
    </div>
  );
}

function PreparationControls({
  catalog,
  settings,
  demo,
  onChange,
}: {
  catalog: Catalog;
  settings: PreparationPreferences;
  demo: boolean;
  onChange: (settings: PreparationPreferences) => void;
}) {
  const unavailable = !desktop || demo;
  const [picker, setPicker] = useState<{
    group: "picks" | "bans";
    slot: number;
    label: string;
  } | null>(null);
  const selected = picker ? settings[picker.group][picker.slot] : null;
  const selectedChampion = catalog.champions.find(
    ({ key }) => key === selected,
  );
  function choose(id: number | null) {
    if (!picker) return;
    const { group, slot } = picker;
    onChange({
      ...settings,
      [group]: settings[group].map((value, index) =>
        index === slot ? id : value,
      ),
    });
    setPicker(null);
  }
  return (
    <section className="preparation">
      <div className="section-heading">
        <div className="section-title">
          <ListOrdered size={20} />
          <h2>Подготовка к игре</h2>
        </div>
      </div>
      <div className="panel automation">
        <label className="auto-accept">
          <span className="feature-icon">
            <Gamepad2 size={19} />
          </span>
          <span>
            <strong>Автопринятие матча</strong>
            <small id="auto-accept-description">
              {!desktop
                ? "Доступно в приложении Windows"
                : demo
                  ? "Приостановлено в режиме демонстрации"
                  : "Подтверждать найденный матч автоматически"}
            </small>
          </span>
          <span className="toggle">
            <input
              type="checkbox"
              aria-label="Автопринятие матча"
              aria-describedby="auto-accept-description"
              checked={settings.autoAccept}
              disabled={unavailable}
              onChange={(event) =>
                onChange({
                  ...settings,
                  autoAccept: event.currentTarget.checked,
                })
              }
            />
            <span />
          </span>
        </label>
        <fieldset
          className="priorities"
          disabled={unavailable}
          aria-describedby={
            unavailable ? "auto-accept-description" : "priority-description"
          }
        >
          <legend className="sr-only">Приоритеты драфта</legend>
          {priorityGroups.map(({ key, toggle, title, labels }) => (
            <div className={`priority-group ${key}`} key={key}>
              <h3>
                <label className="priority-toggle">
                  {title}
                  <span className="toggle">
                    <input
                      type="checkbox"
                      checked={settings[toggle]}
                      onChange={(event) =>
                        onChange({
                          ...settings,
                          [toggle]: event.currentTarget.checked,
                        })
                      }
                    />
                    <span />
                  </span>
                </label>
              </h3>
              <div className="priority-fields">
                {labels.map((label, slot) => {
                  const id = settings[key][slot];
                  const champion = catalog.champions.find(
                    ({ key }) => key === id,
                  );
                  const name =
                    champion?.name ??
                    (id == null ? "Не выбрано" : `Чемпион #${id}`);
                  return (
                    <button
                      className="priority-slot"
                      key={label}
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={`${label}: ${name}`}
                      onClick={() => setPicker({ group: key, slot, label })}
                    >
                      <Portrait
                        champion={champion}
                        catalog={catalog}
                        demo={
                          champion != null && hasBundledPortrait(champion.id)
                        }
                      />
                      <span className="priority-slot-copy">
                        <small>{label}</small>
                        <strong>{name}</strong>
                      </span>
                      <ChevronDown size={16} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {!unavailable && (
            <p id="priority-description" className="priority-description">
              Dozor подтверждает первый доступный вариант в ваш ход.
            </p>
          )}
        </fieldset>
      </div>
      {picker && !unavailable && (
        <ChampionPicker
          title={picker.label}
          catalog={catalog}
          selected={new Set(selectedChampion ? [selectedChampion.id] : [])}
          multiple={false}
          onPick={(champion) => choose(champion.key)}
          onClose={() => setPicker(null)}
          onClear={selected != null ? () => choose(null) : undefined}
        />
      )}
    </section>
  );
}

function Overview({
  source,
  phase,
  connected,
  account,
  error,
  demo,
  catalog,
  preparation,
  hasMatch,
  hasResult,
  onAnalytics,
  onPreparation,
}: {
  source: ProfileSource;
  phase: string;
  connected: boolean;
  account: string;
  error: boolean;
  demo: boolean;
  catalog: Catalog;
  preparation: PreparationPreferences;
  hasMatch: boolean;
  hasResult: boolean;
  onAnalytics: () => void;
  onPreparation: (settings: PreparationPreferences) => void;
}) {
  return (
    <>
      <header className="match-hero overview-hero">
        <img
          src={gameImage(demoCatalog.patch, "splash", "Aatrox", true)}
          alt=""
        />
        <div className="hero-copy">
          <div className="eyebrow">
            <Radio size={15} /> LEAGUE OF LEGENDS
          </div>
          <h1>LoL Dozor</h1>
          <p>Статистика обеих команд на втором экране</p>
        </div>
      </header>
      <section className="overview-status">
        <div className="section-heading">
          <div className="section-title">
            <Activity size={21} />
            <h2>Состояние клиента</h2>
          </div>
        </div>
        <div className="panel connection">
          <span className={`feature-icon ${connected ? "connected" : ""}`}>
            {connected ? <Radio /> : <Unplug />}
          </span>
          <div>
            <h3>
              {error
                ? "Ошибка подключения"
                : connected
                  ? "League of Legends подключён"
                  : phase}
            </h3>
            <p>
              {error
                ? "Пробуем восстановить связь с настольным приложением."
                : connected
                  ? [account, phase].filter(Boolean).join(" · ")
                  : desktop
                    ? "Запустите League of Legends и войдите в клиент."
                    : "Подключение к League of Legends доступно в приложении Windows."}
            </p>
          </div>
          {hasMatch ? (
            <button
              className="button primary"
              type="button"
              onClick={onAnalytics}
            >
              К текущему матчу <ArrowRight size={17} />
            </button>
          ) : hasResult ? (
            <button
              type="button"
              className="button secondary"
              onClick={onAnalytics}
            >
              К итогам матча <ArrowRight size={17} />
            </button>
          ) : null}
        </div>
      </section>
      <Mains catalog={catalog} source={source} />
      <PreparationControls
        catalog={catalog}
        settings={preparation}
        demo={demo}
        onChange={onPreparation}
      />
    </>
  );
}

function Preferences({
  opggRanks,
  onOpggRanks,
  identity,
  detectedAccount,
  defaultPlatform,
  onSaveAccount,
  keyStatus,
  diagnostics,
  onDiagnostics,
  demo,
  updateKey,
  onLink,
}: {
  opggRanks: boolean;
  onOpggRanks: (enabled: boolean) => void;
  identity: AccountIdentity | null;
  detectedAccount: AccountIdentity | null;
  defaultPlatform: string;
  onSaveAccount: (identity: AccountIdentity | null) => void;
  keyStatus: KeyStatus;
  diagnostics: boolean;
  onDiagnostics: (enabled: boolean) => void;
  demo: boolean;
  updateKey: (next: KeyStatus) => void;
  onLink: LinkHandler;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const [logNotice, setLogNotice] = useState("");
  async function showLog() {
    setLogNotice("");
    try {
      await showPreparationLog();
    } catch (error) {
      setLogNotice(
        error === "notFound"
          ? "Журнал появится после включения диагностики в режиме клиента League."
          : "Не удалось показать файл журнала.",
      );
    }
  }
  async function handleKey(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setBusy(true);
    setNotice(undefined);
    try {
      if (event && key.trim()) {
        updateKey(await saveKey(key));
        setKey("");
      }
      updateKey(await checkKey());
      setNotice({
        error: false,
        text: "Ключ Riot API принят. Подключение работает.",
      });
    } catch (error) {
      setNotice({ error: true, text: errorText(error) });
      void getKeyStatus()
        .then(updateKey)
        .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header className="page-heading">
        <h1>Настройки</h1>
        <p>Аккаунт, подключение к Riot API и отображение аналитики</p>
      </header>
      <AccountSettings
        identity={identity}
        detectedAccount={detectedAccount}
        defaultPlatform={defaultPlatform}
        onSave={onSaveAccount}
      />
      <section className="panel preferences" aria-labelledby="riot-settings">
        <div className="settings-heading">
          <span className="feature-icon">
            <KeyRound size={21} />
          </span>
          <div>
            <h2 id="riot-settings">Riot Developer API</h2>
            <p>Ранги, винрейты и последние матчи игроков</p>
          </div>
          <span
            className={`badge ${keyStatus.configured && !keyStatus.issue ? "green" : ""}`}
          >
            {keyStatus.issue
              ? "Требует внимания"
              : keyStatus.configured
                ? "Ключ сохранён"
                : "Ключ не задан"}
          </span>
        </div>
        <form onSubmit={(event) => void handleKey(event)}>
          <label htmlFor="riot-key">Developer API Key</label>
          <div className="key-field">
            <input
              id="riot-key"
              type="password"
              placeholder={
                keyStatus.configured
                  ? "Вставьте новый ключ для замены"
                  : "RGAPI-…"
              }
              value={key}
              onChange={(event) => setKey(event.target.value)}
              maxLength={128}
              autoComplete="off"
              spellCheck={false}
              disabled={!desktop || busy}
            />
            <button
              className="button primary"
              type="submit"
              disabled={!desktop || busy || !key.trim()}
            >
              Сохранить и проверить
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => void handleKey()}
              disabled={!desktop || busy || !keyStatus.configured}
            >
              Проверить ключ
            </button>
          </div>
        </form>
        <div className="key-note">
          <span>
            <LockKeyhole size={15} /> Ключ хранится в зашифрованном виде в
            профиле Windows.
          </span>
          <a
            href="https://developer.riotgames.com/"
            rel="noreferrer"
            target="_blank"
            onClick={onLink}
          >
            Портал Riot <ArrowRight size={15} />
          </a>
        </div>
        <div aria-live="polite">
          {busy && (
            <p className="feedback">
              <ScanLine size={16} /> Проверяем подключение…
            </p>
          )}
          {(notice || keyStatus.issue) && !busy && (
            <p
              className={`feedback ${notice?.error || !notice ? "warning-text" : "positive"}`}
            >
              {notice && !notice.error ? (
                <Check size={16} />
              ) : (
                <CircleAlert size={16} />
              )}{" "}
              {notice?.text ?? (keyStatus.issue && issueText[keyStatus.issue])}
            </p>
          )}
          {!desktop && (
            <p className="feedback">
              <CircleAlert size={16} /> Ввод ключа доступен в приложении
              Windows.
            </p>
          )}
        </div>
      </section>
      <section className="panel preferences" aria-label="OP.GG">
        <label className="display-option">
          <span>
            <strong>Ранги через OP.GG</strong>
            <small>
              Если ключ Riot API отсутствует или недействителен, Dozor отправит
              в OP.GG регион и видимые Riot ID участников матча для загрузки
              рангов и винрейтов. В демонстрации запросы отключены.
            </small>
          </span>
          <span className="toggle">
            <input
              type="checkbox"
              aria-label="Ранги через OP.GG"
              checked={opggRanks}
              disabled={!desktop}
              onChange={(event) => onOpggRanks(event.currentTarget.checked)}
            />
            <span />
          </span>
        </label>
      </section>
      <section
        className="panel preferences"
        aria-labelledby="diagnostics-settings"
      >
        <div className="settings-heading">
          <span className="feature-icon">
            <ScanLine size={21} />
          </span>
          <div>
            <h2 id="diagnostics-settings">Диагностика подготовки к игре</h2>
            <p>Локальный журнал автовыбора, автобана и автопринятия</p>
          </div>
        </div>
        <label className="display-option">
          <span>
            <strong>Записывать журнал</strong>
            <small id="diagnostics-description">
              {!desktop
                ? "Доступно в приложении Windows"
                : demo
                  ? "Запись приостановлена в режиме демонстрации"
                  : "Записывает ход подготовки к игре и статусы запросов к клиенту League"}
            </small>
          </span>
          <span className="toggle">
            <input
              type="checkbox"
              aria-label="Записывать журнал"
              aria-describedby="diagnostics-description"
              checked={diagnostics}
              disabled={!desktop}
              onChange={(event) => onDiagnostics(event.currentTarget.checked)}
            />
            <span />
          </span>
        </label>
        <button
          className="button secondary diagnostics-log"
          type="button"
          disabled={!desktop}
          onClick={() => void showLog()}
        >
          <FolderOpen size={16} aria-hidden="true" /> Показать файл журнала
        </button>
        {logNotice && (
          <p className="feedback" role="status">
            {logNotice}
          </p>
        )}
      </section>
    </>
  );
}

export default function App() {
  const [identity, setIdentity] = useState(savedAccount);
  const [demoSetting, setDemoSetting] = useState(() =>
    preference("demo", !desktop),
  );
  const [diagnostics, setDiagnostics] = useState(() =>
    preference("preparationDiagnostics", false),
  );
  const [preparation, setPreparationSetting] = useState(savedPreparation);
  const [preparationError, setPreparationError] = useState(false);
  const [navigation, setNavigation] = useState<{
    page: Page;
    stage: string;
    matchId?: string;
  }>();
  const [key, setKey] = useState<KeyStatus>({ configured: false, revision: 0 });
  const [keyReady, setKeyReady] = useState(false);
  const [opggRanks, setOpggRanks] = useState(() =>
    preference("opggRanks", false),
  );
  function updateOpggRanks(enabled: boolean) {
    localStorage.setItem("dozor.opggRanks", String(enabled));
    setOpggRanks(enabled);
  }
  const [linkError, setLinkError] = useState(false);
  const { snapshot, error } = useLeagueClient();
  const { catalog, state: catalogState } = useCatalog();
  const demo = demoSetting;
  const detectedAccount = error ? null : (snapshot?.accountIdentity ?? null);
  const account = identity ?? (demo ? null : detectedAccount);
  const game = demo ? demoMatch : snapshot?.game;
  const gameId = game?.id ?? "";
  const matchLoading = !demo && snapshot?.phase === "GameStart";
  const ending =
    !demo &&
    ["WaitingForStats", "PreEndOfGame", "EndOfGame"].includes(
      snapshot?.phase ?? "",
    );
  const postGame = demo ? null : (snapshot?.postGame ?? null);
  const [metaRole, setMetaRole] = useState<Position>("MIDDLE");
  const selecting = !demo && snapshot?.phase === "ChampSelect";
  const stage = selecting
    ? "select"
    : game
      ? `match:${gameId}`
      : matchLoading
        ? "match:loading"
        : ending
          ? "postgame"
          : "idle";
  const page =
    navigation?.page === "settings" ||
    navigation?.page === "account" ||
    navigation?.stage === stage
      ? navigation.page
      : selecting || game || matchLoading || ending
        ? "analytics"
        : "overview";
  useEffect(() => {
    if (page !== "settings") window.scrollTo(0, 0);
  }, [page, stage]);
  const live = useMatchStats(
    demo ? null : game,
    snapshot?.platform ?? "",
    key,
    keyReady && opggRanks,
  );
  useEffect(() => {
    if (desktop)
      void getKeyStatus()
        .then((status) => {
          setKey(status);
          setKeyReady(true);
        })
        .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const { autoAccept, autoPick, autoBan, picks, bans } = preparation;
    const activePreparation = demo
      ? disabledPreparation
      : {
          autoAccept,
          picks: autoPick ? picks : emptyPriorities,
          bans: autoBan ? bans : emptyPriorities,
          ...(diagnostics ? { diagnostics: true } : {}),
        };
    let disposed = false;
    void setPreparation(activePreparation).then(
      () => {
        if (!disposed) setPreparationError(false);
      },
      () => {
        if (!disposed) setPreparationError(true);
      },
    );
    return () => {
      disposed = true;
    };
  }, [demo, preparation, diagnostics]);
  const visibleCatalog = demo ? demoCatalog : catalog;
  const phase = error
    ? "Ошибка связи"
    : snapshot
      ? (phases[snapshot.phase] ?? snapshot.phase)
      : desktop
        ? "Подключение к клиенту…"
        : "Клиент не подключён";
  const status = demo ? "Демо-матч" : phase;
  const jump = (next: Page) => {
    setNavigation({ page: next, stage });
    window.scrollTo(0, 0);
  };
  const switchMode = (enabled: boolean) => {
    setDemoSetting(enabled);
    localStorage.setItem("dozor.demo", String(enabled));
    setNavigation(undefined);
    window.scrollTo(0, 0);
  };
  const updatePreparation = (settings: PreparationPreferences) => {
    const { autoAccept, autoPick, autoBan, picks, bans } = settings;
    localStorage.setItem("dozor.autoAccept", String(autoAccept));
    localStorage.setItem("dozor.autoPick", String(autoPick));
    localStorage.setItem("dozor.autoBan", String(autoBan));
    localStorage.setItem(draftPrioritiesKey, JSON.stringify({ picks, bans }));
    setPreparationSetting(settings);
  };
  const handleLink: LinkHandler = (event) => {
    if (!desktop) return;
    event.preventDefault();
    setLinkError(false);
    void openReference(event.currentTarget.href).catch(() =>
      setLinkError(true),
    );
  };
  const matchAccount = detectedAccount ?? identity;
  const porofessor = !demo && matchAccount ? porofessorUrl(matchAccount) : null;
  const matchReference = porofessor && (
    <a
      className="button secondary"
      href={porofessor}
      target="_blank"
      rel="noreferrer"
      onClick={handleLink}
    >
      Открыть в Porofessor <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
  return (
    <div className={desktop ? "shell desktop" : "shell"}>
      {desktop && <WindowBar />}
      <aside className="sidebar">
        <Brand />
        <nav aria-label="Разделы">
          {routes.map(({ page: target, label, icon: Icon }) => (
            <button
              key={target}
              className={page === target ? "nav-active" : ""}
              type="button"
              aria-current={page === target ? "page" : undefined}
              title={label}
              onClick={() => jump(target)}
            >
              <Icon size={19} />
              <span>{label}</span>
              {page === target && (
                <ChevronRight className="nav-chevron" size={14} />
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="source">
            <h2>ИСТОЧНИК ДАННЫХ</h2>
            <button
              type="button"
              title="Клиент League of Legends"
              aria-pressed={!demo}
              onClick={() => switchMode(false)}
            >
              <Radio size={17} />
              <span>Клиент League</span>
            </button>
            <button
              type="button"
              title="Демонстрация"
              aria-pressed={demo}
              onClick={() => switchMode(true)}
            >
              <FlaskConical size={17} />
              <span>Демонстрация</span>
            </button>
          </div>
          <div className="sidebar-footer">
            <span
              className={`status-dot ${!demo && catalogState === "offline" ? "dim" : ""}`}
            />
            <span>
              <strong>
                Патч {visibleCatalog.patch.split(".").slice(0, 2).join(".")}
              </strong>
              <small>
                {demo
                  ? "Демо-данные"
                  : catalogState === "offline"
                    ? "Локальные данные"
                    : catalogState === "loading"
                      ? "Проверяем обновления"
                      : "Data Dragon"}
              </small>
            </span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <Shield size={16} />
            <span>League of Legends</span>
            <ChevronRight size={13} />
            <strong>
              {navigation?.matchId
                ? "Статистика матча"
                : routes.find((route) => route.page === page)?.label}
            </strong>
          </div>
          <span
            className={`live-badge ${demo ? "is-demo" : snapshot?.connected || game ? "is-live" : ""}`}
          >
            <span className="status-dot" />
            {status}
          </span>
        </header>
        <main>
          {preparationError && (
            <div role="alert" className="notice">
              <CircleAlert size={17} /> Не удалось применить настройки
              подготовки к игре.
            </div>
          )}
          {linkError && (
            <div role="alert" className="notice">
              <ExternalLink size={17} /> Не удалось открыть системный браузер.
              <button
                type="button"
                className="text-button"
                onClick={() => setLinkError(false)}
              >
                Закрыть
              </button>
            </div>
          )}
          {page === "settings" ? (
            <Preferences
              opggRanks={opggRanks}
              onOpggRanks={updateOpggRanks}
              identity={identity}
              detectedAccount={detectedAccount}
              defaultPlatform={snapshot?.platform ?? ""}
              onSaveAccount={setIdentity}
              keyStatus={key}
              updateKey={setKey}
              diagnostics={diagnostics}
              onDiagnostics={(enabled) => {
                localStorage.setItem(
                  "dozor.preparationDiagnostics",
                  String(enabled),
                );
                setDiagnostics(enabled);
              }}
              demo={demo}
              onLink={handleLink}
            />
          ) : page === "meta" ? (
            <MetaPage
              catalog={visibleCatalog}
              demo={demo}
              role={metaRole}
              onRole={setMetaRole}
            />
          ) : page === "account" ? (
            <Account
              matchId={navigation?.matchId}
              onMatch={(matchId) =>
                setNavigation({ page: "account", stage, matchId })
              }
              identity={account}
              local={sameAccount(account, detectedAccount)}
              lastGameId={postGame?.gameId}
              keyStatus={key}
              catalog={catalog}
              onSettings={() => jump("settings")}
              onLink={handleLink}
            />
          ) : page === "overview" ? (
            <Overview
              source={{
                identity: account,
                revision: key.revision,
                lastGameId: postGame?.gameId,
                local: sameAccount(account, detectedAccount),
              }}
              phase={phase}
              connected={Boolean(snapshot?.connected)}
              account={snapshot?.account ?? ""}
              error={error}
              demo={demo}
              catalog={catalog}
              preparation={preparation}
              hasMatch={Boolean(game)}
              hasResult={Boolean(postGame)}
              onAnalytics={() => jump("analytics")}
              onPreparation={updatePreparation}
            />
          ) : selecting ? (
            snapshot.draft ? (
              <MatchDraft
                key={snapshot.draftContext + "/" + snapshot.draft.role}
                draft={snapshot.draft}
                catalog={visibleCatalog}
              />
            ) : (
              <p role="status">Загружаем выбор чемпионов…</p>
            )
          ) : game ? (
            <Analytics
              key={demo ? "demo" : game.id}
              game={game}
              ranks={demo ? demoStats : live.ranks}
              rankIssue={demo ? undefined : live.issue}
              histories={demo ? demoStats : live.histories}
              historyEnabled={
                demo ||
                (key.configured && key.issue !== "invalidKey" && !live.opgg)
              }
              opgg={!demo && live.opgg}
              onEnableOpgg={() => updateOpggRanks(true)}
              catalog={visibleCatalog}
              platform={demo ? "ru" : (snapshot?.platform ?? "")}
              demo={demo}
              onLink={handleLink}
              loading={live.loading}
              onRetry={live.retry}
              onSettings={() => jump("settings")}
              reference={matchReference}
            />
          ) : postGame && !postGame.invalid && detectedAccount ? (
            <FinishedGame
              key={JSON.stringify([detectedAccount, postGame.gameId])}
              result={postGame}
              onLink={handleLink}
              identity={detectedAccount}
              catalog={catalog}
            />
          ) : ending || postGame ? (
            <MatchReport result={postGame} catalog={catalog} />
          ) : (
            <>
              <header className="page-heading">
                <h1>Текущий матч</h1>
                <p>{phase}</p>
              </header>
              <div className="panel waiting">
                <span className="feature-icon">
                  <AudioLines size={26} />
                </span>
                <h2>Ожидаем активный матч</h2>
                <p>
                  Составы команд появятся здесь, когда клиент передаст данные
                  игры.
                </p>
                {matchReference && (
                  <div className="match-actions">{matchReference}</div>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
