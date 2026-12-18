import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Award,
  ChevronDown,
  CircleHelp,
  Clock3,
  Crosshair,
  ExternalLink,
  Play,
  Shield,
  Swords,
  UsersRound,
} from "lucide-react";
import {
  championFor,
  gameImage,
  useSpells,
  type Catalog,
  type Champion,
} from "./catalog";
import {
  normalizeRole,
  issueText,
  profileUrl,
  roles,
  tiers,
  youtubeUrl,
  type Match,
  type Player,
  type PlayerPerformance,
  type PostGame,
  scoutQueue,
  percentage,
  type Issue,
  type Rank,
  type ScoutHistory,
  type ScoutRank,
} from "./game";
import {
  premades,
  rateTone,
  teamSummary,
  scoutSummary,
  type ScoutSummary,
  type Pair,
  type Flag,
} from "./scouting";
import "./Lineups.css";
import { OpggGuide, opggError } from "./OpggGuide";

export type LinkHandler = MouseEventHandler<HTMLAnchorElement>;

interface AnalyticsProps {
  game: Match;
  ranks?: Record<string, ScoutRank>;
  histories: Record<string, ScoutHistory | undefined>;
  rankIssue?: Issue;
  onRetry: () => void;
  historyEnabled: boolean;
  opgg: boolean;
  onEnableOpgg: () => void;
  catalog: Catalog;
  platform: string;
  demo: boolean;
  onLink: LinkHandler;
  loading: boolean;
  onSettings: () => void;
  reference?: ReactNode;
}

export function Portrait({
  champion,
  catalog,
  demo,
}: {
  champion?: Champion;
  catalog: Catalog;
  demo: boolean;
}) {
  const [broken, setBroken] = useState("");
  const url = champion
    ? gameImage(catalog.patch, "champion", `${champion.id}.png`, demo)
    : "";
  return (
    <span className="portrait">
      {url && broken !== url ? (
        <img src={url} alt="" loading="lazy" onError={() => setBroken(url)} />
      ) : (
        <Shield size={17} />
      )}
    </span>
  );
}

function MatchItems({
  items,
  catalog,
  demo,
}: {
  items: number[];
  catalog: Catalog;
  demo: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="match-items" role="group" aria-label="Предметы">
      {items.map((item, index) => {
        const name = catalog.items[item] ?? `Предмет ${item}`;
        return (
          <img
            key={`${item}-${index}`}
            src={gameImage(catalog.patch, "item", `${item}.png`, demo)}
            alt={name}
            title={name}
            width={24}
            height={24}
          />
        );
      })}
    </div>
  );
}

function Score({ performance }: { performance: PlayerPerformance }) {
  const { kda, cs } = performance;
  return (
    <>
      {kda && (
        <div>
          <dt title="Убийства / смерти / содействия">K/D/A</dt>
          <dd>
            {kda.kills} / {kda.deaths} / {kda.assists}
          </dd>
        </div>
      )}
      {cs != null && (
        <div>
          <dt title="Убитые миньоны и нейтральные монстры">Фарм</dt>
          <dd>{cs} CS</dd>
        </div>
      )}
    </>
  );
}

const roleOrder = Object.keys(roles);

function roleIndex(role: string) {
  const position = normalizeRole(role);
  return position ? roleOrder.indexOf(position) : roleOrder.length;
}

function Ranked({ rank, message }: { rank?: Rank | null; message: string }) {
  if (!rank) return <div className="scout-rank muted">{message}</div>;
  const total = rank.wins + rank.losses;
  const rate = percentage(rank.wins, total);
  const tone = total >= 20 ? rateTone(rank.wins, total) : "neutral";
  return (
    <div className={`scout-rank numeric ${tone}`}>
      {Object.prototype.hasOwnProperty.call(tiers, rank.tier) && (
        <img
          src={`/ranks/${rank.tier.toLowerCase()}.webp`}
          width={46}
          height={46}
          alt=""
        />
      )}
      <div>
        <div className="scout-rank-line">
          <strong>
            {[tiers[rank.tier] ?? rank.tier, rank.division]
              .filter(Boolean)
              .join(" ")}
          </strong>
          <b title="Винрейт в рейтинговой очереди">{rate}</b>
        </div>
        <span className="rate-track" aria-hidden="true">
          <span style={{ width: total ? rate : "0%" }} />
        </span>
        <div className="scout-rank-line">
          <span>{rank.lp} LP</span>
          <span>
            {rank.wins} В / {rank.losses} П
          </span>
        </div>
      </div>
    </div>
  );
}

function Comparison({
  allies,
  enemies,
  ranksOnly,
}: {
  allies: ScoutSummary[];
  enemies: ScoutSummary[];
  ranksOnly: boolean;
}) {
  const first = teamSummary(allies);
  const second = teamSummary(enemies);
  const rows = [
    ["rated", "Винрейт", "Средний винрейт игроков с рангом в очереди"],
    ["recent", "Форма", "Доля побед по загруженным историям игроков"],
    ["suspected", "Смурфы?", "Игроки с косвенными признаками смурфа"],
    ["unusual", "Вне роли", "Игроки на непривычной позиции"],
    ["otp", "OTP", "Игроки, которые часто выбирают одного чемпиона"],
  ] as const;
  return (
    <dl className="scout-comparison" aria-label="Сравнение команд">
      {(ranksOnly ? rows.slice(0, 1) : rows).map(([key, label, meaning]) => (
        <div
          key={key}
          title={`${meaning}.\nСоюзники. ${first.coverage}\nСоперники. ${second.coverage}`}
        >
          <dt>{label}</dt>
          <dd>
            <span
              className={
                first.partial && key !== "rated" ? "incomplete" : undefined
              }
              aria-label={`Союзники · ${first[key]}`}
            >
              {first[key]}
            </span>
            <span
              className={
                second.partial && key !== "rated" ? "incomplete" : undefined
              }
              aria-label={`Соперники · ${second[key]}`}
            >
              {second[key]}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Flags({ flags }: { flags: Flag[] }) {
  const list = useRef<HTMLDivElement>(null);
  const [cutoff, setCutoff] = useState(Infinity);
  const labels = flags.map((flag) => flag.label).join("|");
  useLayoutEffect(() => {
    const node = list.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const chips = Array.from(node.children) as HTMLElement[];
      const firstHidden = chips.findIndex(
        (chip) => chip.offsetTop >= node.clientHeight,
      );
      setCutoff(firstHidden < 0 ? Infinity : firstHidden);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [labels]);
  const extra = flags.slice(cutoff);
  return (
    <div className="scout-flags">
      <div ref={list} className="scout-chips">
        {flags.map(({ label, tone, detail }) => (
          <span key={label} className={tone} title={detail}>
            {label}
          </span>
        ))}
      </div>
      {!!extra.length && (
        <b title={extra.map((f) => `${f.label} · ${f.detail}`).join("\n")}>
          +{extra.length}
        </b>
      )}
    </div>
  );
}

function signed(value: number, precision = 0) {
  return value.toLocaleString("ru-RU", {
    signDisplay: "exceptZero",
    maximumFractionDigits: precision,
  });
}

function PlayerCard({
  player,
  summary,
  pairs,
  rival,
  result,
  history,
  ready,
  catalog,
  platform,
  demo,
  onLink,
  historyEnabled,
  opgg,
  loading,
}: Pick<
  AnalyticsProps,
  | "catalog"
  | "platform"
  | "demo"
  | "onLink"
  | "historyEnabled"
  | "loading"
  | "opgg"
> & {
  player: Player;
  summary: ScoutSummary;
  pairs?: Pair[];
  rival: boolean;
  result?: ScoutRank;
  history?: ScoutHistory;
  ready: boolean;
}) {
  const champion = championFor(catalog, player);
  const role = normalizeRole(player.role);
  const identified = ready && Boolean(player.gameName && player.tagLine);
  const riotId = player.gameName + "#" + player.tagLine;
  const url = identified
    ? profileUrl(platform, player.gameName, player.tagLine)
    : null;
  const rank = result?.rank;
  const matches = history?.matches ?? [];
  const {
    level,
    mastery,
    picks,
    wins,
    kda,
    positions,
    onRole,
    recentWins,
    goldDiff,
    goldSamples,
    visionDiff,
    flags,
    vision,
    participation,
  } = summary;
  const standout =
    (rank &&
      rank.wins + rank.losses >= 20 &&
      rank.wins / (rank.wins + rank.losses) >= 0.6) ||
    (matches.length === 10 && !history?.issue && recentWins >= 8);
  const classes = [
    "scout-card",
    player.isMe && "scout-self",
    rival && "scout-rival",
    summary.suspected ? "scout-suspect" : standout && "scout-standout",
  ]
    .filter(Boolean)
    .join(" ");
  const issue = result?.issue ?? history?.issue;
  let rankMessage = "—";
  if (identified && (historyEnabled || opgg)) {
    if (result?.issue || (!result && !loading)) rankMessage = "Ранг недоступен";
    else rankMessage = result ? "Без ранга" : "Загрузка ранга…";
  }
  let status = "Нет недавних игр";
  if (!ready) status = "Ждём начала игры";
  else if (!identified) status = "Профиль скрыт";
  else if (opgg) status = "OP.GG · только ранг";
  else if (!historyEnabled) status = "История требует ключ Riot API";
  else if (issue || (!history && !loading)) status = "История недоступна";
  else if (loading && (!history || history.more)) status = "Загружаем историю…";

  return (
    <li className={classes}>
      <div className="scout-id">
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            onClick={onLink}
            title={riotId}
            aria-label={riotId + " · LeagueOfGraphs"}
          >
            <span>
              {player.gameName}
              <span className="scout-tag">#{player.tagLine}</span>
            </span>
            <ArrowUpRight size={12} />
          </a>
        ) : (
          <strong>
            {identified ? riotId : ready ? "Игрок скрыт" : "Ожидаем состав"}
          </strong>
        )}
        {player.isMe && <b>Вы</b>}
        {rival && (
          <Crosshair
            size={16}
            className="rival-icon"
            aria-label="Ваш соперник на позиции"
          />
        )}
        {pairs?.length ? (
          <span
            className={`scout-pair pair-${pairs[0].number % 5}`}
            title={pairs
              .map(
                (pair) =>
                  `Возможная связка №${pair.number} с ${pair.partner} · совместных игр — ${pair.games}`,
              )
              .join("\n")}
          >
            <UsersRound size={14} />
            {pairs.map((p) => (
              <span key={p.number} className={`pair-${p.number % 5}`}>
                {p.number}
              </span>
            ))}
          </span>
        ) : null}
        {level && (
          <span
            className="scout-level"
            title="Уровень аккаунта в последней игре"
          >
            Ур. {level}
          </span>
        )}
      </div>
      <div className="scout-champion">
        <div className="scout-avatar">
          <Portrait champion={champion} catalog={catalog} demo={demo} />
          {mastery && (
            <span
              className="scout-mastery"
              title={`Мастерство ${mastery.level} · ${mastery.points.toLocaleString("ru-RU")} очков`}
              aria-label={`Мастерство ${mastery.level}`}
            >
              <Award size={14} />
              {mastery.level}
            </span>
          )}
        </div>
        <div
          className={`scout-pick ${picks < 3 ? "small-sample" : picks < 6 ? "medium-sample" : ""}`}
        >
          <div className="scout-pick-title">
            <strong>{champion?.name ?? "Чемпион неизвестен"}</strong>
            <span>{role ? roles[role] : "Роль неизвестна"}</span>
          </div>
          {kda ? (
            <>
              <p
                className="scout-pick-rate"
                title="Винрейт на чемпионе среди последних игр"
              >
                <b className={rateTone(wins, picks)}>
                  {percentage(wins, picks)}
                </b>{" "}
                · {wins} В / {picks - wins} П
              </p>
              <p
                className="scout-kda"
                title={`Средние убийства, смерти и содействия на чемпионе. Игр — ${picks}`}
              >
                <span>Ср. KDA</span> <b>{kda[0]}</b> / <b>{kda[1]}</b> /{" "}
                <b>{kda[2]}</b>
              </p>
            </>
          ) : (
            <p>{matches.length ? "Нет игр на пике в выборке" : "—"}</p>
          )}
        </div>
      </div>
      <Ranked rank={rank} message={rankMessage} />
      {matches.length ? (
        <div className="scout-form numeric">
          <p>
            Винрейт за {matches.length}{" "}
            {matches.length === 1
              ? "игру"
              : matches.length < 5
                ? "игры"
                : "игр"}
            <strong className={rateTone(recentWins, matches.length)}>
              {percentage(recentWins, matches.length)}
            </strong>
          </p>
          <div
            className="scout-results"
            role="group"
            aria-label="Последние игры, начиная с новой"
          >
            {matches.map((match) => {
              const pick = championFor(catalog, match);
              const label = [pick?.name, match.win ? "Победа" : "Поражение"]
                .filter(Boolean)
                .join(" · ");
              return (
                <span
                  key={match.id}
                  className={match.win ? "win" : "loss"}
                  title={label}
                  aria-label={label}
                >
                  <Portrait champion={pick} catalog={catalog} demo={demo} />
                </span>
              );
            })}
          </div>
          <p title={positions.detail || "В истории нет известных ролей"}>
            {positions.main
              ? positions.main === role
                ? "Основная роль"
                : "Обычно"
              : "На позиции"}
            <strong>
              {positions.main
                ? `${roles[positions.main]} ${positions.frequency}`
                : role && positions.known
                  ? `${onRole} из ${positions.known}`
                  : "—"}
            </strong>
          </p>
          {role === "UTILITY" ? (
            <p title="Средняя разница со счётом обзора поддержки противника за минуту">
              Разница обзора/мин{" "}
              <strong>
                {visionDiff != null ? signed(visionDiff, 2) : "—"}
              </strong>
            </p>
          ) : (
            <p
              title={`Средняя разница золота к концу игры с соперником на той же позиции. Сравнений — ${goldSamples}`}
            >
              Разница золота{" "}
              <strong
                className={
                  goldSamples < 3
                    ? "muted"
                    : goldDiff && goldDiff > 0
                      ? "positive"
                      : goldDiff && goldDiff < 0
                        ? "scout-loss"
                        : ""
                }
              >
                {goldDiff != null ? signed(goldDiff) : "—"}
              </strong>
            </p>
          )}
          {role === "UTILITY" && vision !== undefined ? (
            <p title="Средний счёт обзора за минуту в играх на поддержке">
              Обзор в минуту{" "}
              <strong>
                {vision.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}
              </strong>
            </p>
          ) : (
            participation !== undefined && (
              <p title="Средняя доля убийств команды с участием игрока на этом чемпионе">
                Участие в убийствах{" "}
                <strong>{percentage(participation, 1)}</strong>
              </p>
            )
          )}
        </div>
      ) : (
        <p className="scout-empty">{status}</p>
      )}
      <Flags
        flags={
          issue && matches.length
            ? [
                {
                  label: "Часть игр недоступна",
                  detail: issueText[issue],
                  tone: "attention",
                },
                ...flags,
              ]
            : flags
        }
      />
    </li>
  );
}

function Matchup({
  game,
  catalog,
  demo,
  onLink,
}: Pick<AnalyticsProps, "game" | "catalog" | "demo" | "onLink">) {
  const me = game.players.find((p) => p.isMe);
  const opponents = game.players.filter(
    (p) => p.team !== me?.team && Boolean(p.champion || p.championId),
  );
  const myRole = normalizeRole(me?.role ?? "");
  const sameRole = opponents.filter(
    (p) => myRole && normalizeRole(p.role) === myRole,
  );
  const inferred = sameRole.length === 1 ? sameRole[0] : undefined;
  const [selection, setSelection] = useState({ gameId: "", slot: "" });
  const opponent =
    (selection.gameId === game.id &&
      opponents.find((p) => p.slot === selection.slot)) ||
    inferred;
  const ours = championFor(catalog, me);
  const theirs = championFor(catalog, opponent || undefined);
  const {
    spells,
    loading: spellsLoading,
    offline,
  } = useSpells(catalog.patch, theirs?.id ?? "", demo);
  const youtube = ours && theirs ? youtubeUrl(ours.id, theirs.id) : null;
  return (
    <section className="matchup">
      <div className="section-heading">
        <div className="section-title">
          <Crosshair size={21} />
          <h2>Матчап на линии</h2>
        </div>
        {me && opponents.length > 0 && (
          <label className="opponent-picker">
            <span>Соперник</span>
            <select
              aria-label="Соперник"
              value={opponent ? opponent.slot : ""}
              onChange={(event) =>
                setSelection({ gameId: game.id, slot: event.target.value })
              }
            >
              <option value="" disabled>
                Выберите чемпиона
              </option>
              {opponents.map((p) => (
                <option key={p.slot} value={p.slot}>
                  {championFor(catalog, p)?.name ?? p.gameName}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </label>
        )}
      </div>
      {!ours || !theirs ? (
        <div className="panel matchup-empty">
          <CircleHelp size={22} />
          <p>
            {ours
              ? "Выберите чемпиона противника, чтобы открыть сравнение."
              : "Ждём, пока клиент определит вашего чемпиона."}
          </p>
        </div>
      ) : (
        <>
          <div className="duel panel">
            <div className="duel-art duel-art-left">
              <img
                src={gameImage(catalog.patch, "splash", ours.id, demo)}
                alt=""
              />
            </div>
            <div className="duel-art duel-art-right">
              <img
                src={gameImage(catalog.patch, "splash", theirs.id, demo)}
                alt=""
              />
            </div>
            <div className="duel-content">
              <div className="duel-champion">
                <Portrait champion={ours} catalog={catalog} demo={demo} />
                <div>
                  <small>ВАШ ЧЕМПИОН</small>
                  <strong>{ours.name}</strong>
                </div>
              </div>
              <span className="versus">
                <Swords size={19} />
                <span>VS</span>
              </span>
              <div className="duel-champion">
                <Portrait champion={theirs} catalog={catalog} demo={demo} />
                <div>
                  <small>СОПЕРНИК</small>
                  <strong>{theirs.name}</strong>
                </div>
              </div>
            </div>
            {youtube && (
              <a
                className="button secondary youtube"
                href={youtube}
                target="_blank"
                rel="noreferrer"
                onClick={onLink}
              >
                <Play size={15} /> МАТЧАП НА YOUTUBE <ExternalLink size={13} />
              </a>
            )}
          </div>
          <OpggGuide
            enemies={opponents.flatMap(
              (player) => championFor(catalog, player) ?? [],
            )}
            demo={demo}
            ours={ours}
            theirs={theirs}
            role={myRole}
            patch={catalog.patch}
          />
          <div className="panel abilities">
            <div className="abilities-heading">
              <h3>Способности · {theirs.name}</h3>
              <span>
                <Clock3 size={14} /> Перезарядка на 1-м ранге
              </span>
            </div>
            {offline && (
              <p className="muted">Сохранённые данные Data Dragon.</p>
            )}
            {spells ? (
              <div className="spells-grid">
                {spells.map((spell, index) => (
                  <article className="spell" key={spell.image}>
                    <div className="spell-head">
                      <span className="spell-icon">
                        <img
                          src={gameImage(
                            catalog.patch,
                            "spell",
                            spell.image,
                            demo,
                          )}
                          alt=""
                        />
                        <kbd>{"QWER"[index]}</kbd>
                      </span>
                      <div>
                        <strong>{spell.name}</strong>
                        <span className="spell-cd">
                          {spell.cooldown === null
                            ? "КД зависит от условий"
                            : `${spell.cooldown} сек.`}
                        </span>
                      </div>
                    </div>
                    <p>
                      {spell.description
                        .replace(/<br\s*\/?\s*>/gi, " ")
                        .replace(/<[^>]*>/g, "")}
                    </p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted">
                {spellsLoading
                  ? "Загружаем способности…"
                  : "Data Dragon не передал способности этого чемпиона."}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function MatchReport({
  result,
  catalog,
}: {
  result: PostGame | null;
  catalog: Catalog;
}) {
  const champion = catalog.champions.find(
    (entry) => entry.key === result?.championId,
  );
  const outcome = result?.invalid
    ? "Результат не засчитан"
    : result?.win === true
      ? "Победа"
      : result?.win === false
        ? "Поражение"
        : "Матч завершён";
  return (
    <>
      <header className="page-heading">
        <h1>Итоги матча</h1>
      </header>
      {result ? (
        <section className="panel match-report" aria-label="Ваш результат">
          <div className="match-report-heading">
            <Portrait champion={champion} catalog={catalog} demo={false} />
            <div>
              <h2
                className={
                  result.win && !result.invalid ? "positive" : undefined
                }
              >
                {outcome}
              </h2>
              {champion && <p>{champion.name}</p>}
            </div>
          </div>
          <dl className="match-scores numeric">
            <Score performance={result.performance} />
            {result.durationSeconds != null && (
              <div>
                <dt>Время игры</dt>
                <dd>{clock(result.durationSeconds)}</dd>
              </div>
            )}
            {result.lpDelta != null && (
              <div>
                <dt>Ранг</dt>
                <dd>
                  {result.lpDelta > 0 ? "+" : ""}
                  {result.lpDelta} LP
                </dd>
              </div>
            )}
            {result.gold != null && (
              <div>
                <dt>Золото</dt>
                <dd>{result.gold.toLocaleString("ru-RU")}</dd>
              </div>
            )}
            {result.damage != null && (
              <div>
                <dt>Урон по чемпионам</dt>
                <dd>{result.damage.toLocaleString("ru-RU")}</dd>
              </div>
            )}
          </dl>
          <MatchItems
            items={result.performance.items}
            catalog={catalog}
            demo={false}
          />
        </section>
      ) : (
        <p className="notice" role="status">
          Ждём послематчевую статистику от клиента League…
        </p>
      )}
    </>
  );
}

export default function Analytics(props: AnalyticsProps) {
  const {
    game,
    demo,
    reference,
    ranks,
    histories,
    historyEnabled,
    opgg,
    onEnableOpgg,
    rankIssue,
    onSettings,
    onRetry,
    loading,
  } = props;
  const [showMatchup, setShowMatchup] = useState(false);
  const me = game.players.find((p) => p.isMe);
  const players = me
    ? [...game.players].sort((a, b) => roleIndex(a.role) - roleIndex(b.role))
    : [];
  const teams = [
    {
      name: "Союзники",
      icon: Shield,
      side: "allies",
      players: players.filter((player) => player.team === me?.team),
    },
    {
      name: "Соперники",
      icon: Swords,
      side: "enemies",
      players: players.filter((player) => player.team !== me?.team),
    },
  ];
  const myRole = normalizeRole(me?.role ?? "");
  const rivals = teams[1].players.filter(
    (player) => myRole && normalizeRole(player.role) === myRole,
  );
  const pairs = premades(players, histories);
  const summaries = Object.fromEntries(
    players.map((p) => [
      p.slot,
      scoutSummary(
        championFor(props.catalog, p),
        normalizeRole(p.role),
        ranks?.[p.slot]?.rank,
        histories[p.slot],
      ),
    ]),
  );
  const queue = scoutQueue(game.queueId);
  const issue =
    !historyEnabled && !opgg
      ? (rankIssue ?? "missingKey")
      : (rankIssue ??
        players
          .map((p) => ranks?.[p.slot]?.issue ?? histories[p.slot]?.issue)
          .find(Boolean));
  const visible = players.filter((p) => p.gameName && p.tagLine);
  const loaded = visible.filter((p) => histories[p.slot]).length;
  return (
    <section className="lineups" aria-label="Статистика команд">
      <header className="scout-header">
        <div>
          <h1>Текущий матч</h1>
          <p>
            {demo && "Демонстрационный матч · "}
            {game.queue} · {game.map}
            {opgg && ` · Ранги OP.GG · ${queue}`}
          </p>
        </div>
        {ranks && me && (
          <Comparison
            ranksOnly={opgg}
            allies={teams[0].players.map((p) => summaries[p.slot])}
            enemies={teams[1].players.map((p) => summaries[p.slot])}
          />
        )}
        {loading && (
          <span className="scout-progress" role="status">
            {opgg
              ? `Ранги OP.GG · ${Object.keys(ranks ?? {}).length} из ${visible.length}`
              : !ranks
                ? "Загрузка рангов…"
                : loaded < visible.length
                  ? `История · ${loaded} из ${visible.length}`
                  : "Дополняем историю до 10 игр с учётом лимитов Riot…"}
          </span>
        )}
        {reference}
      </header>
      {issue && (
        <div className="scout-notice" role="status">
          {opgg ? opggError(issue) : <span>{issueText[issue]}</span>}
          {issue === "missingKey" || issue === "invalidKey" ? (
            <button className="text-button" type="button" onClick={onSettings}>
              Настройки
            </button>
          ) : (
            !loading && (
              <button className="text-button" type="button" onClick={onRetry}>
                Повторить
              </button>
            )
          )}
        </div>
      )}
      {!opgg && (issue === "missingKey" || issue === "invalidKey") && (
        <div className="scout-notice">
          <span>
            Для рангов без ключа Dozor будет отправлять в OP.GG регион и видимые
            Riot ID в каждом матче.
          </span>
          <button type="button" className="text-button" onClick={onEnableOpgg}>
            Включить ранги OP.GG
          </button>
        </div>
      )}
      {me ? (
        <div className="scout-teams">
          {teams.map(({ name, icon: Icon, side, players }) => (
            <section
              key={side}
              className={`scout-team ${side}`}
              aria-label={name}
            >
              <div className="scout-heading">
                <Icon size={17} />
                <h2>{name}</h2>
              </div>
              {players.length ? (
                <ul className="scout-list" aria-label={name}>
                  {players.map((player) => (
                    <PlayerCard
                      key={player.slot}
                      {...props}
                      player={player}
                      summary={summaries[player.slot]}
                      pairs={pairs.get(player.slot)}
                      rival={rivals.length === 1 && player === rivals[0]}
                      ready={game.scoutingReady}
                      result={ranks?.[player.slot]}
                      history={histories[player.slot]}
                    />
                  ))}
                </ul>
              ) : (
                <p className="notice">Ждём состав команды…</p>
              )}
            </section>
          ))}
        </div>
      ) : (
        <p className="notice" role="status">
          Ждём составы команд от клиента League…
        </p>
      )}
      {me && historyEnabled && (
        <details className="scout-method">
          <summary>Как читать статистику и метки</summary>
          <p>
            Смотрим до 10 последних игр {queue}. У портрета показаны мастерство,
            винрейт и средний KDA на этом чемпионе. У эмблемы ранга — винрейт в
            очереди. Результаты идут от новых к старым. Цвета в сводке
            соответствуют командам. Пока идёт загрузка, сводка учитывает только
            полученные данные. Звёздочка означает, что есть история лишь части
            команды. Одинаковый номер у ников отмечает игроков, которые провели
            минимум три игры в одной команде. Это предположение о совместной
            игре. Наведите на метку или номер, чтобы увидеть подробности.
          </p>
          <p>
            Метка «Возможный смурф» появляется при уровне аккаунта до 60
            включительно, винрейте от 65% за 20 и более игр в очереди и
            преимуществе в конце матча минимум в 70% сравнений. Сравниваем с
            соперником на той же позиции хотя бы в 5 играх. Для поддержки берём
            счёт обзора, для других ролей — золото. Это косвенная оценка.
          </p>
        </details>
      )}
      {me && teams[1].players.length > 0 && (
        <details
          className="scout-matchup"
          onToggle={(event) => setShowMatchup(event.currentTarget.open)}
        >
          <summary>Способности и матчап на линии</summary>
          {showMatchup && <Matchup key={game.id} {...props} />}
        </details>
      )}
    </section>
  );
}
