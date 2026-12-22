import {
  ArrowLeft,
  ChartNoAxesColumn,
  Castle,
  Coins,
  Crown,
  Flame,
  Swords,
  Table2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  championFor,
  demoCatalog,
  gameImage,
  hasBundledPortrait,
  type Catalog,
} from "./catalog";
import { getMatchRanks, profileUrl, tiers, type Rank } from "./game";
import type { LinkHandler } from "./Analytics";
import { useOpScores } from "./useOpScores";
import type {
  AccountIdentity,
  AccountMatch,
  MatchParticipant,
  OpScore,
} from "./game";

export function MatchPortrait({
  player,
  catalog,
}: {
  player: AccountMatch | MatchParticipant;
  catalog: Catalog;
}) {
  const champion = championFor(catalog, player);
  return (
    champion && (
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
    )
  );
}

export function MatchItems({
  player,
  catalog,
  itemPatch,
}: {
  player: AccountMatch | MatchParticipant;
  catalog: Catalog;
  itemPatch: string;
}) {
  return (
    <span className="account-items">
      {[...player.items, ...(player.trinket ? [player.trinket] : [])].map(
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
                const fallback = gameImage(catalog.patch, "item", file, false);
                if (currentTarget.src !== fallback)
                  currentTarget.src = fallback;
              }}
            />
          );
        },
      )}
    </span>
  );
}

const count = new Intl.NumberFormat("ru-RU");

function value(n: number | null) {
  return n == null ? "—" : count.format(n);
}

function teamName(team: number | null) {
  if (team === 100) return "Синяя команда";
  if (team === 200) return "Красная команда";
  return team ? `Команда ${team}` : "Участники";
}

function groupTeams(players: MatchParticipant[]) {
  const teams = new Map<number | null, MatchParticipant[]>();
  for (const player of players) {
    const team = teams.get(player.teamId);
    if (team) team.push(player);
    else teams.set(player.teamId, [player]);
  }
  return Array.from(teams).sort(
    ([, a], [, b]) =>
      Number(b.some((p) => p.isMe)) - Number(a.some((p) => p.isMe)),
  );
}

const metrics = {
  damage: "Урон по чемпионам",
  damageTaken: "Полученный урон",
  gold: "Золото",
  cs: "Фарм",
  visionScore: "Обзор",
  kills: "Убийства",
  assists: "Содействия",
};

type Metric = keyof typeof metrics;

function MatchCharts({
  playerName,
  players,
  catalog,
}: {
  playerName: (name: string) => React.ReactNode;
  players: MatchParticipant[];
  catalog: Catalog;
}) {
  const [metric, setMetric] = useState<Metric>("damage");
  const sorted = [...players].sort(
    (a, b) => (b[metric] ?? -1) - (a[metric] ?? -1),
  );
  const maximum = Math.max(1, sorted[0]?.[metric] ?? 0);
  return (
    <section className="panel match-charts" aria-label="Сравнение игроков">
      <div className="match-metrics">
        {Object.entries(metrics).map(([field, label]) => (
          <button
            type="button"
            key={field}
            aria-pressed={metric === field}
            onClick={() => setMetric(field as Metric)}
          >
            {label}
          </button>
        ))}
      </div>
      <ol key={metric} aria-label={metrics[metric]}>
        {sorted.map((player, index) => {
          const name =
            player.name ||
            championFor(catalog, player)?.name ||
            "Чемпион неизвестен";
          const amount = player[metric];
          return (
            <li
              key={index}
              data-team={player.teamId}
              className={player.isMe ? "match-profile" : undefined}
            >
              <MatchPortrait player={player} catalog={catalog} />
              <strong title={name}>
                {player.name ? playerName(player.name) : name}
              </strong>
              <span className="damage-meter" title={teamName(player.teamId)}>
                <span
                  style={{ width: `${(100 * (amount ?? 0)) / maximum}%` }}
                />
              </span>
              <b>{value(amount)}</b>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function TeamSummary({ match }: { match: AccountMatch }) {
  const ownTeam = match.participants?.find((p) => p.isMe)?.teamId;
  const teams = [...(match.teams ?? [])].sort(
    (a, b) => Number(b.teamId === ownTeam) - Number(a.teamId === ownTeam),
  );
  if (teams.length !== 2) return null;
  const fields = [
    ["kills", "Убийства", Swords],
    ["gold", "Золото", Coins],
    ["towers", "Башни", Castle],
    ["dragons", "Драконы", Flame],
    ["barons", "Бароны", Crown],
  ] as const;
  const available = fields.filter(([key]) => teams.some((t) => t[key] != null));
  if (!available.length) return null;
  return (
    <section className="team-summary" aria-label="Сводка команд">
      {teams.map((team) => (
        <div key={team.teamId} className="panel" data-team={team.teamId}>
          <h2>{teamName(team.teamId)}</h2>
          <dl>
            {available.map(([key, label, Icon]) => (
              <div key={key}>
                <dt>
                  <Icon size={14} />
                  {label}
                </dt>
                <dd>{value(team[key])}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

export function ScoreBadge({
  player,
  scores,
}: {
  player: MatchParticipant;
  scores: Map<MatchParticipant, OpScore>;
}) {
  const row = scores.get(player);
  if (!row) return null;
  const best =
    row.rank === 1 ||
    (scores.size === 10 &&
      ![...scores.values()].some(
        (other) => other.team === row.team && other.rank < row.rank,
      ));
  const award =
    best && player.win != null ? (player.win ? "MVP" : "ACE") : null;
  const place = row.rank + (["", "st", "nd", "rd"][row.rank] ?? "th");
  return (
    <span className="op-score" title={`OP.GG · ${row.rank}-е место из 10`}>
      {row.score.toFixed(2)}
      <b data-award={award}>{award ?? place}</b>
    </span>
  );
}

function SoloRank({ rank }: { rank?: Rank | null }) {
  if (rank === undefined) return <span title="Ранг недоступен">—</span>;
  if (!rank) return <span>Без ранга</span>;
  const division = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(rank.tier)
    ? ""
    : rank.division;
  return (
    <span className="match-rank" title={`Соло/дуо · ${rank.lp} LP`}>
      {Object.prototype.hasOwnProperty.call(tiers, rank.tier) && (
        <img
          alt=""
          src={`/ranks/${rank.tier.toLowerCase()}.webp`}
          width="26"
          height="26"
        />
      )}
      <span>
        {tiers[rank.tier] ?? rank.tier} {division}
      </span>
    </span>
  );
}

export function MatchDetails({
  onLink,
  match,
  catalog,
  itemPatch,
  queue,
  date,
  onBack,
  identity,
  lpDelta,
}: {
  match: AccountMatch;
  catalog: Catalog;
  itemPatch: string;
  queue: string;
  date: string | null;
  onBack?: () => void;
  onLink: LinkHandler;
  identity: AccountIdentity | null;
  lpDelta?: number | null;
}) {
  const [charts, setCharts] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!onBack) return;
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) onBack?.();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onBack]);
  function playerName(name: string) {
    const separator = name.lastIndexOf("#");
    if (separator < 1) return name;
    const platform = identity?.platform ?? match.id.split("_")[0].toLowerCase();
    const url = profileUrl(
      platform,
      name.slice(0, separator),
      name.slice(separator + 1),
      "overview",
    );
    return url ? (
      <a
        className="match-player-link"
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={onLink}
      >
        {name}
      </a>
    ) : (
      name
    );
  }
  const duration = match.durationSeconds;
  const players = match.participants ?? [];
  const requestId = match.rankRequest;
  const [result, setResult] = useState<{
    requestId: number;
    ranks: Record<number, Rank | null>;
  }>();
  useEffect(() => {
    if (!requestId) return;
    let active = true;
    void getMatchRanks(requestId)
      .catch(() => ({}))
      .then((ranks) => {
        if (active) setResult({ requestId, ranks });
      });
    return () => {
      active = false;
    };
  }, [requestId]);
  const me = players.find((p) => p.isMe);
  const { personalScores, done, retry, message } = useOpScores(
    identity,
    match,
    !onBack,
  );
  const scores = personalScores?.size === 10 ? personalScores : null;
  const maxDamage = Math.max(1, ...players.map((p) => p.damage ?? 0));
  return (
    <article className="match-details numeric">
      {onBack && (
        <button
          ref={back}
          type="button"
          className="text-button"
          onClick={onBack}
        >
          <ArrowLeft size={16} />
          Назад к истории
        </button>
      )}
      <header className="match-heading" data-win={match.win}>
        <MatchPortrait player={match} catalog={catalog} />
        <div>
          <h1 className={match.win ? "positive" : "account-loss"}>
            {match.win ? "Победа" : "Поражение"}
            {lpDelta != null && (
              <span className="match-lp">
                {lpDelta > 0 ? "+" : ""}
                {lpDelta} LP
              </span>
            )}
          </h1>
          <p className="muted">
            {[
              queue,
              duration
                ? `${Math.floor(duration / 60)} мин ${duration % 60} с`
                : null,
              date,
              match.patch && `Патч ${match.patch}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {me && personalScores && (
          <div className="personal-score">
            <small>
              OP Score · {personalScores.get(me)?.rank}-е место из 10
            </small>
            <ScoreBadge player={me} scores={personalScores} />
          </div>
        )}
        <div className="match-personal">
          <strong>
            {championFor(catalog, match)?.name ?? "Чемпион неизвестен"} ·{" "}
            {match.kills} / {match.deaths} / {match.assists}
          </strong>
          <MatchItems player={match} catalog={catalog} itemPatch={itemPatch} />
        </div>
      </header>
      <TeamSummary match={match} />
      {players.length > 1 && (
        <div className="match-views" role="group" aria-label="Статистика матча">
          <button
            type="button"
            aria-pressed={!charts}
            onClick={() => setCharts(false)}
          >
            <Table2 size={16} />
            Таблица
          </button>
          <button
            type="button"
            aria-pressed={charts}
            onClick={() => setCharts(true)}
          >
            <ChartNoAxesColumn size={16} />
            Графики
          </button>
          {players.length === 10 && identity && !scores && done && (
            <button className="score-refresh" type="button" onClick={retry}>
              {message ?? "Оценки OP.GG недоступны"} · Обновить
            </button>
          )}
        </div>
      )}
      {players.length === 1 &&
        identity &&
        !onBack &&
        done &&
        !personalScores && (
          <button type="button" className="text-button" onClick={retry}>
            Оценка OP.GG недоступна · Обновить
          </button>
        )}
      {players.length < 2 && (
        <p className="muted">
          {players.length
            ? "Доступна только статистика выбранного игрока."
            : "Подробная статистика недоступна."}
        </p>
      )}
      {charts ? (
        <MatchCharts
          playerName={playerName}
          players={players}
          catalog={catalog}
        />
      ) : (
        groupTeams(players).map(([id, team]) => {
          const win = team.find((p) => p.win != null)?.win;
          return (
            <table
              className="match-team"
              data-scores={!!scores}
              key={id ?? "unknown"}
              data-team={id}
            >
              <caption>
                {teamName(id)}
                {win != null && (
                  <span className={win ? "positive" : "account-loss"}>
                    {win ? "Победа" : "Поражение"}
                  </span>
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Игрок</th>
                  <th scope="col" title="Текущий ранг Соло/дуо">
                    Ранг
                  </th>
                  <th scope="col" title="Убийства / смерти / содействия">
                    K / D / A
                  </th>
                  {scores && <th scope="col">OP Score</th>}
                  <th scope="col">Урон по чемпионам</th>
                  <th scope="col">Получено урона</th>
                  <th scope="col">Золото</th>
                  <th scope="col" title="Убитые миньоны и нейтральные монстры">
                    CS
                  </th>
                  <th scope="col">Обзор</th>
                  <th scope="col">Итоговые предметы</th>
                </tr>
              </thead>
              <tbody>
                {team.map((player, index) => {
                  const champion =
                    championFor(catalog, player)?.name ?? "Чемпион неизвестен";
                  return (
                    <tr
                      key={index}
                      className={player.isMe ? "match-profile" : undefined}
                    >
                      <th scope="row">
                        <div className="account-champion">
                          <MatchPortrait player={player} catalog={catalog} />
                          <div>
                            <strong title={player.name || champion}>
                              {player.name ? playerName(player.name) : champion}
                            </strong>
                            <small className="muted">
                              {player.name && champion}
                              {player.level != null &&
                                `${player.name ? " · " : ""}Ур. ${player.level}`}
                            </small>
                          </div>
                        </div>
                      </th>
                      <td data-label="Ранг Соло/дуо">
                        {requestId && result?.requestId !== requestId ? (
                          "…"
                        ) : (
                          <SoloRank
                            rank={result?.ranks[players.indexOf(player)]}
                          />
                        )}
                      </td>
                      <td data-label="K / D / A">
                        {player.kills ?? "—"} / {player.deaths ?? "—"} /{" "}
                        {player.assists ?? "—"}
                      </td>
                      {scores && (
                        <td data-label="OP Score">
                          <ScoreBadge player={player} scores={scores} />
                        </td>
                      )}
                      <td data-label="Урон по чемпионам">
                        {value(player.damage)}
                        {player.damage != null && (
                          <span className="damage-meter">
                            <span
                              style={{
                                width: `${(100 * player.damage) / maxDamage}%`,
                              }}
                            />
                          </span>
                        )}
                      </td>
                      <td data-label="Получено урона">
                        {value(player.damageTaken)}
                      </td>
                      <td data-label="Золото">{value(player.gold)}</td>
                      <td data-label="CS">{value(player.cs)}</td>
                      <td data-label="Обзор">{value(player.visionScore)}</td>
                      <td data-label="Итоговые предметы">
                        {player.items.length || player.trinket ? (
                          <MatchItems
                            player={player}
                            catalog={catalog}
                            itemPatch={itemPatch}
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          );
        })
      )}
    </article>
  );
}
