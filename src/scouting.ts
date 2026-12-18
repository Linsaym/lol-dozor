import type { Champion } from "./catalog";
import {
  normalizeRole,
  percentage,
  roles,
  type Player,
  type Position,
  type Rank,
  type ScoutHistory,
  type ScoutMatch,
} from "./game";

export interface Flag {
  label: string;
  detail: string;
  tone: "strength" | "weakness" | "attention";
}

export function rankForm(rank?: Rank | null) {
  if (!rank) return;
  const total = rank.wins + rank.losses;
  if (total < 20) return;
  if (rank.wins / total >= 0.6) return "strong";
  if (rank.wins / total <= 0.4) return "weak";
}

export function rateTone(wins: number, games: number) {
  if (games < 3) return "neutral";
  const rate = wins / games;
  if (rate >= 0.65) return "exceptional";
  if (rate >= 0.6) return "strong";
  if (rate >= 0.55) return "good";
  if (rate <= 0.4) return "weak";
  if (rate <= 0.45) return "poor";
  return "neutral";
}

function mean(values: number[]) {
  return values.length
    ? values.reduce((sum, n) => sum + n, 0) / values.length
    : undefined;
}

function positionSummary(games: ScoutMatch[]) {
  const counts = new Map<Position, number>();
  let known = 0;
  for (const game of games) {
    const role = normalizeRole(game.role);
    if (!role) continue;
    counts.set(role, (counts.get(role) ?? 0) + 1);
    known++;
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  const first = sorted[0];
  const main =
    known >= 5 && first && first[1] !== sorted[1]?.[1] ? first[0] : undefined;
  return {
    main,
    known,
    frequency: main ? percentage(first[1], known) : undefined,
    detail: sorted
      .map(([role, count]) => `${roles[role]} · ${count} из ${known}`)
      .join("\n"),
  };
}

function average(games: ScoutMatch[], stat: "kills" | "deaths" | "assists") {
  return (
    games.reduce((sum, game) => sum + game[stat], 0) / games.length
  ).toFixed(1);
}

export function scoutSummary(
  champion: Champion | undefined,
  role: Position | "",
  rank?: Rank | null,
  history?: ScoutHistory,
  now = Date.now(),
) {
  const games = history?.matches ?? [];
  const level = games[0]?.accountLevel;
  const same = games.filter(
    (game) =>
      champion &&
      (champion.key && game.championId
        ? game.championId === champion.key
        : game.champion.toLowerCase() === champion.id.toLowerCase()),
  );
  const wins = same.filter((game) => game.win).length;
  const kda = same.length
    ? [
        average(same, "kills"),
        average(same, "deaths"),
        average(same, "assists"),
      ]
    : null;
  const mastery = champion?.key
    ? history?.mastery?.find((row) => row.championId === champion.key)
    : undefined;
  const onRole = role
    ? games.filter((game) => normalizeRole(game.role) === role)
    : [];
  const comparable = onRole.filter((game) => game.aheadOfOpponent != null);
  const ahead = comparable.filter((game) => game.aheadOfOpponent).length;
  const positions = positionSummary(games);
  const recentWins = games.filter((game) => game.win).length;
  const gold = onRole.flatMap((game) => game.goldDiff ?? []);
  const sight = onRole.flatMap((game) =>
    game.visionDiff != null && game.durationSeconds
      ? [(game.visionDiff * 60) / game.durationSeconds]
      : [],
  );
  const damage = onRole.flatMap((game) => game.damageShare ?? []);
  const flags: Flag[] = [];
  const flag = (tone: Flag["tone"], label: string, detail: string) =>
    flags.push({ tone, label, detail });
  const total = rank ? rank.wins + rank.losses : 0;
  const form = rankForm(rank);
  const reliable = !history?.issue;
  const suspected = Boolean(
    reliable &&
    level &&
    level <= 60 &&
    rank &&
    total >= 20 &&
    rank.wins / total >= 0.65 &&
    comparable.length >= 5 &&
    ahead / comparable.length >= 0.7,
  );
  if (suspected && rank) {
    flag(
      "attention",
      "Возможный смурф",
      `Уровень ${level}, ${percentage(rank.wins, total)} побед за ${total} игр. Впереди по ${role === "UTILITY" ? "обзору" : "золоту"} в ${ahead} из ${comparable.length} сравнений. Косвенная оценка.`,
    );
  } else if (level && level <= 40) {
    flag(
      "attention",
      "Низкий уровень",
      `Уровень аккаунта в последней игре — ${level}.`,
    );
  }
  const unusual = Boolean(
    reliable && role && positions.known >= 8 && onRole.length <= 1,
  );
  if (unusual) {
    flag(
      "attention",
      "Непривычная роль",
      `На этой позиции ${onRole.length} из ${positions.known} игр.\n${positions.detail}`,
    );
  }
  let otp = false;
  if (mastery && history?.mastery) {
    const allPoints = history.mastery.reduce((sum, row) => sum + row.points, 0);
    const topThree =
      history.mastery.filter((row) => row.points > mastery.points).length < 3;
    if (
      reliable &&
      mastery.points >= 100000 &&
      mastery.points / allPoints >= 0.6 &&
      same.length >= 8
    ) {
      otp = true;
      flag(
        "attention",
        "OTP",
        `${percentage(mastery.points, allPoints)} всех очков мастерства и ${same.length} из ${games.length} последних игр на чемпионе.`,
      );
    } else if (mastery.points >= 50000 && topThree && same.length >= 5) {
      flag(
        "strength",
        "Мейнер",
        `Чемпион в тройке по очкам мастерства. На нём ${same.length} из ${games.length} последних игр.`,
      );
    } else if (mastery.points < 5000 && same.length <= 1) {
      flag(
        "weakness",
        "Мало опыта",
        `Всего ${mastery.points} очков мастерства на чемпионе.`,
      );
    }
  }
  if (reliable && games.length === 10) {
    if (recentWins >= 8 || recentWins <= 2)
      flag(
        recentWins >= 8 ? "strength" : "weakness",
        recentWins >= 8 ? "Отличная форма" : "Плохая форма",
        `Побед за последние 10 игр — ${recentWins}.`,
      );
  }
  if (reliable && games.length >= 3) {
    const firstLossOrWin = games.findIndex((game) => game.win !== games[0].win);
    const streak = firstLossOrWin < 0 ? games.length : firstLossOrWin;
    if (streak >= 3)
      flag(
        games[0].win ? "strength" : "weakness",
        games[0].win ? "Серия побед" : "Серия поражений",
        `Подряд в выборке — ${streak}.`,
      );
  }
  if (role === "UTILITY" && sight.length >= 5) {
    const better = sight.filter((diff) => diff > 0).length;
    const worse = sight.filter((diff) => diff < 0).length;
    if (Math.max(better, worse) / sight.length >= 0.75)
      flag(
        better > worse ? "strength" : "weakness",
        better > worse ? "Хороший обзор" : "Слабый обзор",
        `Обзор в минуту ${better > worse ? "выше" : "ниже"}, чем у поддержки противника, в ${Math.max(better, worse)} из ${sight.length} игр.`,
      );
  } else if (role && role !== "JUNGLE" && role !== "UTILITY") {
    const lanes = onRole.filter((game) => game.laneAdvantage != null);
    const leads = lanes.filter((game) => game.laneAdvantage).length;
    if (
      lanes.length >= 5 &&
      (leads / lanes.length >= 0.75 || leads / lanes.length <= 0.25)
    ) {
      flag(
        leads / lanes.length >= 0.75 ? "strength" : "weakness",
        leads / lanes.length >= 0.75 ? "Сильная линия" : "Уступает на линии",
        `Преимущество по золоту и опыту на линии в ${leads} из ${lanes.length} игр с однозначным сравнением.`,
      );
    }
  }
  const timed = onRole.filter(
    (game) => game.durationSeconds && game.durationSeconds >= 900,
  );
  const seconds = timed.reduce(
    (sum, game) => sum + (game.durationSeconds ?? 0),
    0,
  );
  const deaths = timed.reduce((sum, game) => sum + game.deaths, 0);
  if (timed.length >= 5 && (deaths * 1800) / seconds >= 8)
    flag(
      "weakness",
      "Часто умирает",
      `${((deaths * 1800) / seconds).toFixed(1)} смертей за 30 минут на позиции, игр — ${timed.length}.`,
    );
  if (
    timed.length >= 5 &&
    (deaths * 1800) / seconds <= 3 &&
    timed.filter((g) => g.deaths * 1800 <= 3 * g.durationSeconds!).length /
      timed.length >=
      0.7
  )
    flag(
      "strength",
      "Трудно убить",
      `${((deaths * 1800) / seconds).toFixed(1)} смертей за 30 минут на позиции, игр — ${timed.length}.`,
    );
  const damageRate = mean(damage);
  if (damage.length >= 5 && damageRate != null && damageRate >= 0.3)
    flag(
      "strength",
      "Главный керри",
      `В среднем ${percentage(damageRate, 1)} урона команды по чемпионам. Игр на позиции — ${damage.length}.`,
    );
  const participation = same.flatMap((game) =>
    game.teamKills ? [(game.kills + game.assists) / game.teamKills] : [],
  );
  const share = mean(participation);
  const vision = onRole.flatMap((game) =>
    game.visionScore != null && game.durationSeconds
      ? [(game.visionScore * 60) / game.durationSeconds]
      : [],
  );
  if (participation.length >= 4 && share !== undefined && share >= 0.65)
    flag(
      "strength",
      "В центре боёв",
      `В среднем участвует в ${percentage(share, 1)} убийств команды на чемпионе. Игр — ${participation.length}.`,
    );
  const solo = onRole.filter((game) => (game.soloKills ?? 0) >= 2).length;
  if (solo >= 4 && solo / onRole.length >= 0.6)
    flag(
      "strength",
      "Опасен 1 на 1",
      `Два и более одиночных убийства в ${solo} из ${onRole.length} игр на позиции.`,
    );
  if (reliable && games.length === 10 && total >= 30 && rank) {
    const change = recentWins * total - rank.wins * 10;
    if (Math.abs(change) >= 2 * total)
      flag(
        change > 0 ? "strength" : "weakness",
        change > 0 ? "Набирает форму" : "Теряет форму",
        `Винрейт за 10 игр — ${recentWins * 10}%, за сезон в очереди — ${percentage(rank.wins, total)}.`,
      );
  }
  const today = games.filter(
    (game) =>
      game.startedAt &&
      game.startedAt <= now &&
      now - game.startedAt < 12 * 3600000,
  ).length;
  if (today >= 6)
    flag(
      "attention",
      "Много игр за 12 ч",
      `За последние 12 часов в выборке ${today} игр.`,
    );
  if (reliable && same.length >= 4 && wins / same.length >= 0.75)
    flag(
      "strength",
      "Сильный пик",
      `На чемпионе выиграно ${wins} из ${same.length} последних игр.`,
    );
  if (form && rank)
    flag(
      form === "strong" ? "strength" : "weakness",
      form === "strong" ? "Высокий винрейт" : "Низкий винрейт",
      `${percentage(rank.wins, total)} побед в очереди за ${total} игр.`,
    );
  return {
    recentWins,
    games: games.length,
    positions,
    suspected,
    unusual,
    otp,
    canAssess: {
      suspected: reliable && !!level && total >= 20 && comparable.length >= 5,
      unusual: reliable && !!role && positions.known >= 8,
      otp: reliable && !!history?.mastery && games.length >= 8,
    },
    goldDiff: mean(gold),
    goldSamples: gold.length,
    visionDiff: mean(sight),
    vision: mean(vision),
    rankedRate: rank && total ? rank.wins / total : undefined,
    level,
    mastery,
    picks: same.length,
    wins,
    kda,
    participation: share,
    onRole: onRole.length,
    ahead,
    compared: comparable.length,
    flags,
  };
}

export type ScoutSummary = ReturnType<typeof scoutSummary>;

export function teamSummary(cards: ScoutSummary[]) {
  const ranks = cards.flatMap((s) => s.rankedRate ?? []);
  const rated = mean(ranks);
  const recent = cards.filter((s) => s.games > 0);
  const games = recent.reduce((sum, s) => sum + s.games, 0);
  const wins = recent.reduce((sum, s) => sum + s.recentWins, 0);
  const count = (key: "suspected" | "unusual" | "otp") =>
    recent.some((s) => s.canAssess[key])
      ? String(recent.filter((s) => s[key]).length)
      : "—";
  return {
    rated:
      rated == null
        ? "—"
        : (rated * 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) +
          "%",
    recent: percentage(wins, games),
    suspected: count("suspected"),
    unusual: count("unusual"),
    otp: count("otp"),
    coverage: `С рангом — ${ranks.length} из ${cards.length}. С историей — ${recent.length} из ${cards.length}, всего игр — ${games}.`,
    partial: recent.length < cards.length,
  };
}

export interface Pair {
  number: number;
  games: number;
  partner: string;
}

// Pairwise evidence only. A+B and B+C do not imply that A and C play together.
export function premades(
  players: Player[],
  histories: Record<string, ScoutHistory | undefined>,
) {
  const groups = new Map<string, Pair[]>();
  let number = 0;
  for (const [i, a] of players.entries()) {
    const matches = histories[a.slot]?.matches;
    if (!matches?.length) continue;
    const played = new Map(
      matches.filter((m) => m.id && m.teamId).map((m) => [m.id, m]),
    );
    for (const b of players.slice(i + 1)) {
      if (a.team !== b.team) continue;
      const shared = new Set<string>();
      for (const game of histories[b.slot]?.matches ?? []) {
        const previous = played.get(game.id);
        if (
          previous &&
          game.teamId === previous.teamId &&
          game.win === previous.win
        )
          shared.add(game.id);
      }
      if (shared.size < 3) continue;
      number++;
      for (const [player, partner] of [
        [a, b],
        [b, a],
      ]) {
        const pairs = groups.get(player.slot) ?? [];
        pairs.push({ number, games: shared.size, partner: partner.gameName });
        groups.set(player.slot, pairs);
      }
    }
  }
  return groups;
}
