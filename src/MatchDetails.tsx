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
import type { AccountMatch, MatchParticipant } from "./game";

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
  players,
  catalog,
}: {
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
              <strong title={name}>{name}</strong>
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

export function MatchDetails({
  match,
  catalog,
  itemPatch,
  queue,
  date,
  onBack,
}: {
  match: AccountMatch;
  catalog: Catalog;
  itemPatch: string;
  queue: string;
  date: string | null;
  onBack: () => void;
}) {
  const [charts, setCharts] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) onBack();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onBack]);
  const duration = match.durationSeconds;
  const players = match.participants ?? [];
  const maxDamage = Math.max(1, ...players.map((p) => p.damage ?? 0));
  return (
    <article className="match-details numeric">
      <button ref={back} type="button" className="text-button" onClick={onBack}>
        <ArrowLeft size={16} />
        Назад к истории
      </button>
      <header className="match-heading">
        <MatchPortrait player={match} catalog={catalog} />
        <div>
          <h1 className={match.win ? "positive" : "account-loss"}>
            {match.win ? "Победа" : "Поражение"}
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
        </div>
      )}
      {players.length < 2 && (
        <p className="muted">
          {players.length
            ? "Доступна только статистика выбранного игрока."
            : "Подробная статистика недоступна."}
        </p>
      )}
      {charts ? (
        <MatchCharts players={players} catalog={catalog} />
      ) : (
        groupTeams(players).map(([id, team]) => {
          const win = team.find((p) => p.win != null)?.win;
          return (
            <table className="match-team" key={id ?? "unknown"} data-team={id}>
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
                  <th scope="col" title="Убийства / смерти / содействия">
                    K / D / A
                  </th>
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
                              {player.name || champion}
                            </strong>
                            <small className="muted">
                              {player.name && champion}
                              {player.level != null &&
                                `${player.name ? " · " : ""}Ур. ${player.level}`}
                            </small>
                          </div>
                        </div>
                      </th>
                      <td data-label="K / D / A">
                        {player.kills ?? "—"} / {player.deaths ?? "—"} /{" "}
                        {player.assists ?? "—"}
                      </td>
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
