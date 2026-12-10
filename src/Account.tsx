import { ExternalLink, History, Trophy, UserRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { LinkHandler } from "./Analytics";
import {
  demoCatalog,
  gameImage,
  hasBundledPortrait,
  type Catalog,
} from "./catalog";
import {
  accountPlatforms,
  desktop,
  errorText,
  getAccountProfile,
  issueText,
  percentage,
  profileUrl,
  tiers,
  type AccountIdentity,
  type AccountMatch,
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

export function AccountSettings({
  identity,
  defaultPlatform,
  onSave,
}: {
  identity: AccountIdentity | null;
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

function MatchRow({
  match,
  catalog,
}: {
  match: AccountMatch;
  catalog: Catalog;
}) {
  const champion = catalog.champions.find(
    (entry) => entry.id.toLowerCase() === match.champion.toLowerCase(),
  );
  const date = match.startedAt ? new Date(match.startedAt) : null;
  const duration = match.durationSeconds;
  const participation = match.kills + match.assists;
  const itemPatch =
    match.patch && !catalog.patch.startsWith(`${match.patch}.`)
      ? `${match.patch}.1`
      : catalog.patch;

  return (
    <li
      className={`account-match ${match.win ? "account-match-win" : "account-match-loss"}`}
    >
      <div className="account-champion">
        {champion && (
          <img
            src={gameImage(
              catalog.patch,
              "champion",
              `${champion.id}.png`,
              catalog.patch === demoCatalog.patch &&
                hasBundledPortrait(champion.id),
            )}
            alt=""
            width={36}
            height={36}
            loading="lazy"
          />
        )}
        <div>
          <strong>
            {champion?.name ?? (match.champion || "Чемпион неизвестен")}
          </strong>
          <small className="muted">
            {queues[match.queueId] ?? "Другой режим"}
          </small>
        </div>
      </div>
      <div className="account-match-stat">
        <strong className="account-result">
          {match.win ? "Победа" : "Поражение"}
        </strong>
        <small className="numeric" title="Убийства / смерти / содействия">
          {match.kills} / {match.deaths} / {match.assists}
        </small>
      </div>
      <div
        className="account-match-stat numeric"
        title="Убитые миньоны и нейтральные монстры"
      >
        <strong>{match.cs ?? "—"} CS</strong>
        {match.cs != null && duration ? (
          <small className="muted">
            {farmRate.format((match.cs * 60) / duration)} CS/мин
          </small>
        ) : null}
      </div>
      <div className="account-match-stat numeric">
        <strong>
          {match.teamKills && participation <= match.teamKills
            ? percentage(participation, match.teamKills)
            : "—"}
        </strong>
        <small className="muted">Участие в убийствах</small>
      </div>
      <div className="account-items">
        {[...match.items, ...(match.trinket ? [match.trinket] : [])].map(
          (item, index) => {
            const label = catalog.items[item] ?? `Предмет ${item}`;
            const file = `${item}.png`;
            return (
              <img
                key={`${item}-${index}`}
                src={gameImage(itemPatch, "item", file, false)}
                alt={label}
                title={label}
                width={23}
                height={23}
                loading="lazy"
                onError={({ currentTarget }) => {
                  const fallback = gameImage(
                    catalog.patch,
                    "item",
                    file,
                    false,
                  );
                  if (currentTarget.src !== fallback)
                    currentTarget.src = fallback;
                }}
              />
            );
          },
        )}
      </div>
      <div className="account-match-stat account-match-time numeric">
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
      </div>
    </li>
  );
}

function AccountStats({
  profile,
  catalog,
}: {
  profile: AccountProfile;
  catalog: Catalog;
}) {
  const { matches, issue } = profile.history;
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
                <MatchRow key={match.id} match={match} catalog={catalog} />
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
  identity,
  keyStatus,
  catalog,
  onSettings,
  onLink,
}: {
  identity: AccountIdentity | null;
  keyStatus: KeyStatus;
  catalog: Catalog;
  onSettings: () => void;
  onLink: LinkHandler;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    request: string;
    profile?: AccountProfile;
    error?: string;
  }>();
  const { configured, revision } = keyStatus;
  const request = JSON.stringify([identity, revision, attempt]);
  const current = result?.request === request ? result : undefined;

  useEffect(() => {
    if (!desktop || !identity || !configured) return;
    let active = true;
    void getAccountProfile(identity, revision).then(
      (profile) => {
        if (active) setResult({ request, profile });
      },
      (error: unknown) => {
        if (active) setResult({ request, error: errorText(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [identity, configured, revision, request]);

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

  return (
    <div className="account-page">
      <header className="page-heading account-heading">
        <div>
          <h1>Аккаунт</h1>
          {identity && (
            <p>
              <strong>{identity.gameName}</strong> #{identity.tagLine} ·{" "}
              {server}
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
          <p>
            Укажите аккаунт в настройках, чтобы увидеть свои ранги и недавние
            матчи.
          </p>
          <button type="button" className="button primary" onClick={onSettings}>
            Открыть настройки
          </button>
        </div>
      ) : !desktop ? (
        <p className="notice" role="status">
          Статистика Riot API доступна в приложении Windows.
        </p>
      ) : !configured ? (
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
          {profile && <AccountStats profile={profile} catalog={catalog} />}
        </>
      )}
    </div>
  );
}
