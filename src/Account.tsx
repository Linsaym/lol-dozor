import {
  ChevronRight,
  ExternalLink,
  History,
  Trophy,
  UserRound,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { LinkHandler } from "./Analytics";
import { championFor, type Catalog } from "./catalog";
import { useHistoryScores } from "./useOpScores";
import {
  ScoreBadge,
  MatchDetails,
  MatchItems,
  MatchPortrait,
} from "./MatchDetails";
import {
  accountPlatforms,
  desktop,
  errorText,
  getAccountProfile,
  getPostDetails,
  type PostGame,
  issueText,
  percentage,
  profileUrl,
  sameAccount,
  tiers,
  type AccountIdentity,
  type AccountMatch,
  type MatchParticipant,
  type OpScore,
  type AccountProfile,
  type KeyStatus,
  type Rank,
} from "./game";
import "./Account.css";

const preferenceKey = "dozor.account";

function parseIdentity(
  riotId: string,
  platform: string,
): AccountIdentity | null {
  const [gameName, tagLine, ...extra] = riotId
    .split("#")
    .map((part) => part.trim());
  if (
    extra.length ||
    !gameName ||
    !tagLine ||
    Array.from(gameName).length > 64 ||
    Array.from(tagLine).length > 32 ||
    [gameName, tagLine].some(
      (part) => /[/\\?%\p{Cc}]/u.test(part) || part === "." || part === "..",
    ) ||
    !accountPlatforms.some((option) => option.platform === platform)
  ) {
    return null;
  }
  return { platform, gameName, tagLine };
}

export function savedAccount(): AccountIdentity | null {
  try {
    const stored = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
    if (
      typeof stored?.gameName === "string" &&
      typeof stored.tagLine === "string" &&
      typeof stored.platform === "string"
    ) {
      return parseIdentity(
        `${stored.gameName}#${stored.tagLine}`,
        stored.platform,
      );
    }
  } catch {
    return null;
  }
  return null;
}

let recentProfile:
  { key: string; profile: AccountProfile; until: number } | undefined;

export function AccountSettings({
  identity,
  detectedAccount,
  defaultPlatform,
  onSave,
}: {
  identity: AccountIdentity | null;
  detectedAccount: AccountIdentity | null;
  defaultPlatform: string;
  onSave: (identity: AccountIdentity | null) => void;
}) {
  const [riotId, setRiotId] = useState(
    identity ? `${identity.gameName}#${identity.tagLine}` : "",
  );
  const [chosenPlatform, setPlatform] = useState(identity?.platform);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const platform =
    chosenPlatform ??
    (accountPlatforms.some((option) => option.platform === defaultPlatform)
      ? defaultPlatform
      : "ru");

  function save(next: AccountIdentity | null) {
    try {
      if (next) localStorage.setItem(preferenceKey, JSON.stringify(next));
      else localStorage.removeItem(preferenceKey);
      setRiotId(next ? `${next.gameName}#${next.tagLine}` : "");
      setPlatform(next?.platform);
      onSave(next);
      setNotice({ text: next ? "Аккаунт сохранён." : "Аккаунт удалён." });
    } catch {
      setNotice({
        text: "Не удалось сохранить настройки аккаунта.",
        error: true,
      });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = parseIdentity(riotId, platform);
    if (next) save(next);
    else setNotice({ text: "Введите Riot ID в формате Имя#Тег.", error: true });
  }

  return (
    <section className="panel preferences" aria-labelledby="account-settings">
      <div className="settings-heading">
        <span className="feature-icon">
          <UserRound size={21} />
        </span>
        <div>
          <h2 id="account-settings">Аккаунт League of Legends</h2>
          <p>Укажите Riot ID и сервер, на котором играете.</p>
        </div>
      </div>
      <form className="account-form" onSubmit={submit}>
        <label>
          Riot ID
          <input
            value={riotId}
            placeholder="Имя#Тег"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setRiotId(event.currentTarget.value);
              setNotice(undefined);
            }}
          />
        </label>
        <label>
          Сервер
          <select
            value={platform}
            onChange={(event) => {
              setPlatform(event.currentTarget.value);
              setNotice(undefined);
            }}
          >
            {accountPlatforms.map((option) => (
              <option key={option.platform} value={option.platform}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button primary"
          type="submit"
          disabled={!riotId.trim()}
        >
          Сохранить аккаунт
        </button>
        {detectedAccount &&
          accountPlatforms.some(
            (option) => option.platform === detectedAccount.platform,
          ) &&
          !sameAccount(identity, detectedAccount) && (
            <button
              className="button secondary"
              type="button"
              onClick={() => save(detectedAccount)}
            >
              Использовать текущий аккаунт
            </button>
          )}
        {identity && (
          <button
            className="button secondary"
            type="button"
            onClick={() => save(null)}
          >
            Убрать аккаунт
          </button>
        )}
      </form>
      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`feedback ${notice.error ? "warning-text" : "positive"}`}
        >
          {notice.text}
        </p>
      )}
    </section>
  );
}

const queues: Record<number, string> = {
  400: "Обычная · Драфт",
  420: "Ранговая · Соло/дуо",
  430: "Обычная · Слепой выбор",
  440: "Ранговая · Гибкая",
  450: "ARAM",
  480: "Быстрая игра",
  490: "Быстрая игра",
  1700: "Арена",
  1710: "Арена",
  2400: "ARAM: Хаос",
};

const matchDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const farmRate = new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function RankCard({
  title,
  rank,
  issue,
}: {
  title: string;
  rank: Rank | null;
  issue: AccountProfile["rankIssue"];
}) {
  const tier =
    rank && Object.prototype.hasOwnProperty.call(tiers, rank.tier)
      ? rank.tier
      : null;
  return (
    <div className="panel account-rank" data-tier={tier ?? undefined}>
      {tier && (
        <div className="account-emblem">
          <img
            src={`/ranks/${tier.toLowerCase()}.webp`}
            alt=""
            width={80}
            height={80}
          />
        </div>
      )}
      <div>
        <h3>{title}</h3>
        {rank ? (
          <>
            <p className="account-tier">
              {tier ? tiers[tier] : rank.tier}
              {["MASTER", "GRANDMASTER", "CHALLENGER"].includes(rank.tier)
                ? ""
                : ` ${rank.division}`}
              <span>{rank.lp} LP</span>
            </p>
            <p className="muted">
              Победы <b className="positive">{rank.wins}</b> · Поражения{" "}
              <b className="account-loss">{rank.losses}</b> · Винрейт{" "}
              <b className="account-winrate">
                {percentage(rank.wins, rank.wins + rank.losses)}
              </b>
            </p>
          </>
        ) : (
          <p className="muted">{issue ? "Ранг недоступен" : "Без ранга"}</p>
        )}
      </div>
    </div>
  );
}

function itemVersion(match: AccountMatch, catalog: Catalog) {
  return match.patch && !catalog.patch.startsWith(`${match.patch}.`)
    ? `${match.patch}.1`
    : catalog.patch;
}

function MatchRow({
  scores,
  match,
  catalog,
  onOpen,
}: {
  match: AccountMatch;
  scores?: Map<MatchParticipant, OpScore> | null;
  catalog: Catalog;
  onOpen: (id: string) => void;
}) {
  const champion = championFor(catalog, match);
  const date = match.startedAt ? new Date(match.startedAt) : null;
  const duration = match.durationSeconds;
  const me = match.participants?.find((p) => p.isMe);
  const participation = match.kills + match.assists;
  const itemPatch = itemVersion(match, catalog);

  return (
    <li className={match.win ? "account-match-win" : "account-match-loss"}>
      <button
        type="button"
        className="account-match"
        id={`match-${match.id}`}
        aria-label={`Статистика матча · ${champion?.name ?? match.champion} · ${date ? matchDate.format(date) : match.id}`}
        onClick={() => onOpen(match.id)}
      >
        <span className="account-champion">
          <MatchPortrait player={match} catalog={catalog} />
          <span>
            <strong>
              {champion?.name ?? (match.champion || "Чемпион неизвестен")}
            </strong>
            <small className="muted">
              {queues[match.queueId] ?? "Другой режим"}
            </small>
          </span>
        </span>
        <span className="account-kda">
          <span className="account-match-stat">
            <strong className="account-result">
              {match.win ? "Победа" : "Поражение"}
            </strong>
            <small className="numeric" title="Убийства / смерти / содействия">
              {match.kills} / {match.deaths} / {match.assists}
            </small>
          </span>
          {me && scores && <ScoreBadge player={me} scores={scores} />}
        </span>
        <span
          className="account-match-stat numeric"
          title="Убитые миньоны и нейтральные монстры"
        >
          <strong>{match.cs ?? "—"} CS</strong>
          {match.cs != null && duration ? (
            <small className="muted">
              {farmRate.format((match.cs * 60) / duration)} CS/мин
            </small>
          ) : null}
        </span>
        <span className="account-match-stat numeric">
          <strong>
            {match.teamKills && participation <= match.teamKills
              ? percentage(participation, match.teamKills)
              : "—"}
          </strong>
          <small className="muted">Участие в убийствах</small>
        </span>
        <MatchItems player={match} catalog={catalog} itemPatch={itemPatch} />
        <span className="account-match-stat account-match-time numeric">
          {duration ? (
            <strong>
              {Math.floor(duration / 60)} мин {duration % 60} с
            </strong>
          ) : null}
          {date && (
            <time className="muted" dateTime={date.toISOString()}>
              {matchDate.format(date)}
            </time>
          )}
        </span>
        <ChevronRight className="match-toggle" size={18} />
      </button>
    </li>
  );
}

function AccountStats({
  identity,
  profile,
  catalog,
  onOpen,
}: {
  profile: AccountProfile;
  identity: AccountIdentity | null;
  catalog: Catalog;
  onOpen: (id: string) => void;
}) {
  const { matches, issue } = profile.history;
  const scores = useHistoryScores(identity, matches);
  const wins = matches.filter((match) => match.win).length;
  return (
    <>
      <section className="account-section" aria-labelledby="account-rank">
        <div className="section-title">
          <Trophy size={20} />
          <h2 id="account-rank">Ранговая статистика</h2>
        </div>
        <div className="account-ranks">
          <RankCard
            title="Соло/дуо"
            rank={profile.solo}
            issue={profile.rankIssue}
          />
          <RankCard
            title="Гибкая очередь"
            rank={profile.flex}
            issue={profile.rankIssue}
          />
        </div>
      </section>
      <section className="account-section" aria-labelledby="account-history">
        <div className="section-title">
          <History size={20} />
          <h2 id="account-history">История игр</h2>
        </div>
        {matches.length ? (
          <div className="panel account-history">
            <p className="account-summary muted">
              Матчи {matches.length} · Победы {wins} · Поражения{" "}
              {matches.length - wins} · Винрейт{" "}
              {percentage(wins, matches.length)}
            </p>
            <ol>
              {matches.map((match) => (
                <MatchRow
                  scores={scores[match.id]}
                  key={match.id}
                  match={match}
                  catalog={catalog}
                  onOpen={onOpen}
                />
              ))}
            </ol>
          </div>
        ) : (
          <p className="panel account-summary muted">
            {issue ? "История недоступна." : "В истории пока нет матчей."}
          </p>
        )}
      </section>
    </>
  );
}

export default function Account({
  matchId,
  onMatch,
  identity,
  local,
  lastGameId,
  keyStatus,
  catalog,
  onSettings,
  onLink,
}: {
  matchId?: string;
  onMatch: (id?: string) => void;
  identity: AccountIdentity | null;
  local: boolean;
  lastGameId?: number;
  keyStatus: KeyStatus;
  catalog: Catalog;
  onSettings: () => void;
  onLink: LinkHandler;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    request: string;
    profile?: AccountProfile;
    refreshing?: boolean;
    error?: string;
  }>();
  const { configured, revision } = keyStatus;
  const { platform, gameName, tagLine } = identity ?? {};
  const available = local || configured;
  const request = JSON.stringify([
    platform,
    gameName,
    tagLine,
    local,
    configured,
    revision,
    local ? lastGameId : null,
    attempt,
  ]);
  const cacheId = JSON.stringify([
    platform,
    gameName,
    tagLine,
    local,
    configured,
    revision,
    lastGameId,
  ]);
  const current = result?.request === request ? result : undefined;

  useEffect(() => {
    if (!desktop || !platform || !gameName || !tagLine || !available) return;
    let active = true;
    if (
      !attempt &&
      recentProfile?.key === cacheId &&
      recentProfile.until > Date.now()
    ) {
      const profile = recentProfile.profile;
      void Promise.resolve().then(() => {
        if (active) setResult({ request, profile });
      });
      return () => {
        active = false;
      };
    }
    const previous =
      recentProfile?.key === cacheId &&
      recentProfile.until + 14 * 60000 > Date.now()
        ? recentProfile.profile
        : undefined;
    const preview = (profile: AccountProfile) => {
      if (active) setResult({ request, profile, refreshing: true });
    };
    if (previous) void Promise.resolve().then(() => preview(previous));
    void getAccountProfile(
      { platform, gameName, tagLine },
      revision,
      preview,
      lastGameId,
    ).then(
      (profile) => {
        if (active) {
          if (!profile.rankIssue && !profile.history.issue)
            recentProfile = {
              key: cacheId,
              profile,
              until: Date.now() + 60000,
            };
          setResult({ request, profile });
        }
      },
      (error: unknown) => {
        if (active)
          setResult({ request, profile: previous, error: errorText(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [
    platform,
    gameName,
    tagLine,
    available,
    revision,
    request,
    cacheId,
    lastGameId,
    attempt,
  ]);

  const url =
    identity &&
    profileUrl(
      identity.platform,
      identity.gameName,
      identity.tagLine,
      "overview",
    );
  const server = accountPlatforms.find(
    (option) => option.platform === identity?.platform,
  )?.label;
  const profile = current?.profile;
  const issue = profile?.rankIssue ?? profile?.history.issue;
  const error = current?.error ?? (issue && issueText[issue]);
  const origin = useRef<{ id: string; top: number } | null>(null);
  const match = profile?.history.matches.find((game) => game.id === matchId);

  useEffect(() => {
    if (matchId && !match && (current || !available || !identity)) onMatch();
  }, [matchId, match, current, available, identity, onMatch]);

  useLayoutEffect(() => {
    if (match) {
      window.scrollTo(0, 0);
    } else if (profile && origin.current) {
      const { id, top } = origin.current;
      origin.current = null;
      document.getElementById(`match-${id}`)?.focus({ preventScroll: true });
      window.scrollTo(0, top);
    }
  }, [match, profile]);

  function openMatch(id: string) {
    origin.current = { id, top: window.scrollY };
    onMatch(id);
  }

  if (match) {
    return (
      <GameDetails
        onLink={onLink}
        match={match}
        catalog={catalog}
        identity={identity}
        onBack={() => onMatch()}
      />
    );
  }

  return (
    <div className="account-page">
      <header className="page-heading account-heading">
        <div>
          <h1>Аккаунт</h1>
          {identity && (
            <p>
              <strong>{identity.gameName}</strong> #{identity.tagLine} ·{" "}
              {server ?? identity.platform.toUpperCase()}
            </p>
          )}
        </div>
        {identity && (
          <div className="account-actions">
            {url && (
              <a
                className="button secondary"
                href={url}
                target="_blank"
                rel="noreferrer"
                onClick={onLink}
              >
                Открыть в League of Graphs <ExternalLink size={16} />
              </a>
            )}
            {profile && (
              <button
                type="button"
                className="text-button"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Обновить
              </button>
            )}
            <button type="button" className="text-button" onClick={onSettings}>
              Изменить аккаунт
            </button>
          </div>
        )}
      </header>
      {!identity ? (
        <div className="panel waiting">
          <span className="feature-icon">
            <UserRound size={24} />
          </span>
          <h2>Добавьте свой Riot ID</h2>
          <p>Войдите в League of Legends или укажите аккаунт в настройках.</p>
          <button type="button" className="button primary" onClick={onSettings}>
            Открыть настройки
          </button>
        </div>
      ) : !desktop ? (
        <p className="notice" role="status">
          Статистика аккаунта доступна в приложении Windows.
        </p>
      ) : !available ? (
        <div className="notice" role="status">
          <span>{issueText.missingKey}</span>
          <button type="button" className="text-button" onClick={onSettings}>
            Открыть настройки
          </button>
        </div>
      ) : !current ? (
        <p className="notice" role="status">
          Загружаем статистику и историю игр…
        </p>
      ) : (
        <>
          {current.refreshing && (
            <p className="muted" role="status">
              Обновляем статистику…
            </p>
          )}
          {error && (
            <div className="notice" role="status">
              <span>{error}</span>
              <button
                type="button"
                className="text-button"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Повторить
              </button>
            </div>
          )}
          {profile && (
            <AccountStats
              key={request}
              identity={current.refreshing ? null : identity}
              profile={profile}
              catalog={catalog}
              onOpen={openMatch}
            />
          )}
        </>
      )}
    </div>
  );
}

function GameDetails({
  onLink,
  match,
  catalog,
  identity,
  onBack,
  lpDelta,
}: {
  match: AccountMatch;
  catalog: Catalog;
  identity: AccountIdentity | null;
  onLink: LinkHandler;
  onBack?: () => void;
  lpDelta?: number | null;
}) {
  return (
    <MatchDetails
      onLink={onLink}
      match={match}
      catalog={catalog}
      itemPatch={itemVersion(match, catalog)}
      queue={queues[match.queueId] ?? "Другой режим"}
      date={match.startedAt ? matchDate.format(match.startedAt) : null}
      key={match.id}
      identity={identity}
      onBack={onBack}
      lpDelta={lpDelta}
    />
  );
}

export function FinishedGame({
  onLink,
  result,
  identity,
  catalog,
}: {
  onLink: LinkHandler;
  result: PostGame;
  identity: AccountIdentity;
  catalog: Catalog;
}) {
  const [details, setDetails] = useState<AccountMatch>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  const instant = identity.platform.toUpperCase() + "_" + result.gameId;
  const id = result.gameId;
  useEffect(() => {
    let active = true;
    let timer: number;
    async function load(attempt: number) {
      const match = await getPostDetails(id).catch(() => null);
      if (!active) return;
      if (match?.participants?.length && match.id.endsWith("_" + id))
        setDetails(match);
      else if (attempt < 3)
        timer = window.setTimeout(
          () => void load(attempt + 1),
          [2000, 6000, 15000][attempt],
        );
      else setFailed(true);
    }
    void load(0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [id, attempt]);
  const [initial, setInitial] = useState(() => instantMatch(result, instant));
  if (
    result.win != null &&
    (!initial ||
      (result.participants?.length ?? 0) > (initial.participants?.length ?? 0))
  )
    setInitial(instantMatch(result, instant));
  const match =
    details &&
    (details.participants?.length ?? 0) >= (initial?.participants?.length ?? 0)
      ? details
      : initial;
  return (
    <>
      {match && (
        <GameDetails
          onLink={onLink}
          match={match}
          catalog={catalog}
          identity={identity}
          lpDelta={result.lpDelta}
        />
      )}
      {!match && <p className="notice">Данные матча пока недоступны.</p>}
      {!details && failed && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Обновить данные из истории League
        </button>
      )}
    </>
  );
}

function instantMatch(result: PostGame, id: string): AccountMatch | undefined {
  if (result.win == null) return;
  const participants = result.participants?.length
    ? result.participants
    : [
        {
          isMe: true,
          teamId: null,
          name: "",
          champion: "",
          championId: result.championId ?? 0,
          level: null,
          win: result.win,
          kills: result.performance.kda?.kills ?? null,
          deaths: result.performance.kda?.deaths ?? null,
          assists: result.performance.kda?.assists ?? null,
          visionScore: null,
          cs: result.performance.cs,
          gold: result.gold,
          damage: result.damage,
          damageTaken: null,
          items: result.performance.items,
          trinket: null,
        },
      ];
  const me = participants.find((p) => p.isMe);
  return {
    id,
    participants,
    teams: result.teams,
    startedAt: result.startedAt ?? null,
    durationSeconds: result.durationSeconds,
    queueId: result.queueId ?? 0,
    win: result.win,
    championId: result.championId ?? me?.championId,
    champion: "",
    role: "",
    laneOpponent: "",
    patch: "",
    trinket: null,
    items: result.performance.items,
    cs: result.performance.cs,
    teamKills: null,
    kills: result.performance.kda?.kills ?? me?.kills ?? 0,
    deaths: result.performance.kda?.deaths ?? me?.deaths ?? 0,
    assists: result.performance.kda?.assists ?? me?.assists ?? 0,
  };
}
