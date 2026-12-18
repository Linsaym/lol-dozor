import { expect, test } from "vitest";
import { demoStats, demoMatch } from "./demo";
import {
  rankForm,
  scoutSummary,
  premades,
  teamSummary,
  rateTone,
} from "./scouting";
import type { ScoutMatch } from "./game";

const champion = { id: "Renekton", name: "Ренектон", key: 58 };
const { matches, rank } = demoStats["demo-5"];
const sample = matches.map((game, i) => ({
  ...game,
  accountLevel: 120,
  win: i % 2 === 0,
  aheadOfOpponent: false,
}));

function labels(games: ScoutMatch[]) {
  return scoutSummary(champion, "TOP", null, { matches: games }).flags.map(
    (flag) => flag.label,
  );
}

test("one game on a champion can show KDA but cannot establish a trend", () => {
  const summary = scoutSummary(
    champion,
    "TOP",
    { ...rank!, wins: 1, losses: 0 },
    { matches: [sample[0]] },
  );
  expect(summary.kda).toEqual(["6.0", "3.0", "6.0"]);
  expect(summary.flags).toEqual([]);
  expect(rankForm({ ...rank!, wins: 19, losses: 0 })).toBeUndefined();
  expect(rankForm({ ...rank!, wins: 12, losses: 8 })).toBe("strong");
  expect(rankForm({ ...rank!, wins: 8, losses: 12 })).toBe("weak");
});

test("incomplete matches and unknown roles cannot establish smurf or streak flags", () => {
  const incomplete = scoutSummary(champion, "TOP", rank, {
    matches: matches.map((game) => ({ ...game, win: true })),
    issue: "unavailable",
  });
  expect(incomplete.flags.map((f) => f.label)).toEqual([
    "Низкий уровень",
    "Высокий винрейт",
  ]);
  const unknown = scoutSummary(champion, "TOP", rank, {
    matches: matches.map((game) => ({ ...game, role: "" })),
  });
  expect(unknown.compared).toBe(0);
  expect(unknown.flags.map((f) => f.label)).toEqual([
    "Низкий уровень",
    "Отличная форма",
    "Сильный пик",
    "Высокий винрейт",
  ]);
});

test("lane performance is distinct from final gold and requires at least five comparisons", () => {
  const lanes = sample.map((game) => ({ ...game, laneAdvantage: true }));
  expect(labels(sample)).toEqual([]);
  expect(labels(lanes.slice(0, 4))).toEqual([]);
  expect(labels(lanes)).toEqual(["Сильная линия"]);
  expect(
    labels(
      lanes.map((game) => ({
        ...game,
        laneAdvantage: false,
        aheadOfOpponent: true,
      })),
    ),
  ).toEqual(["Уступает на линии"]);
});

test("mastery on another champion does not count towards OTP", () => {
  const high = { championId: 58, level: 21, points: 200000 };
  const summary = (championId: number) =>
    scoutSummary(champion, "TOP", null, {
      matches: sample,
      mastery: [{ ...high, championId }],
    });
  expect(summary(266).mastery).toBeUndefined();
  expect(summary(266).flags).toEqual([]);
  expect(summary(58).flags.map((flag) => flag.label)).toEqual(["OTP"]);
});

test("a streak begins at the most recent game and recent activity excludes old games", () => {
  const now = 1800000000000;
  const games = sample.map((game, index) => ({
    ...game,
    win: index >= 3,
    startedAt: now - index * 2 * 3600000,
  }));
  const summary = scoutSummary(champion, "TOP", null, { matches: games }, now);
  expect(summary.flags.map((flag) => flag.label)).toEqual([
    "Серия поражений",
    "Много игр за 12 ч",
    "Сильный пик",
  ]);
  expect(summary.flags[2].detail).toContain("6 из 8");
  expect(summary.flags[1].detail).toContain("6 игр");
});

test("premades require three distinct matches on the same side, in the same current team", () => {
  const [a, b, c, , , enemy] = demoMatch.players;
  const games = sample.slice(0, 6);
  const histories = {
    [a.slot]: { matches: games.slice(0, 3) },
    [b.slot]: { matches: games },
    [c.slot]: { matches: games.slice(3) },
    [enemy.slot]: { matches: games },
  };
  const pairs = premades([a, b, c, enemy], histories);
  expect(pairs.get(a.slot)).toEqual([
    { number: 1, games: 3, partner: b.gameName },
  ]);
  expect(pairs.get(b.slot)).toHaveLength(2);
  expect(pairs.get(c.slot)).toEqual([
    { number: 2, games: 3, partner: b.gameName },
  ]);
  expect(pairs.has(enemy.slot)).toBe(false);
  histories[b.slot].matches = [
    games[0],
    games[1],
    games[1],
    { ...games[2], teamId: 100 },
  ];
  expect(premades([a, b], histories).size).toBe(0);
});

test("averages only comparable role metrics with a valid denominator", () => {
  const games = [
    {
      ...sample[0],
      role: "SUPPORT",
      visionScore: 60,
      durationSeconds: 1800,
      visionDiff: -15,
      goldDiff: 500,
    },
    {
      ...sample[1],
      role: "UTILITY",
      visionScore: 50,
      durationSeconds: 0,
      visionDiff: 50,
      goldDiff: -300,
    },
    {
      ...sample[2],
      role: "UTILITY",
      visionScore: undefined,
      visionDiff: undefined,
      goldDiff: undefined,
    },
    sample[3],
  ];
  const stats = scoutSummary(champion, "UTILITY", null, { matches: games });
  expect(stats.vision).toBe(2);
  expect(stats.visionDiff).toBe(-0.5);
  expect(stats.goldDiff).toBe(100);
  expect(stats.goldSamples).toBe(2);
  expect(stats.positions.main).toBeUndefined();
  expect(
    scoutSummary(champion, "TOP", null, {
      matches: sample.map((g, i) => ({ ...g, role: i % 2 ? "MID" : "TOP" })),
    }).positions.main,
  ).toBeUndefined();
});

test("ten recent games can support several signals independently of the visible chip count", () => {
  const games = sample.map((g, i) => ({
    ...g,
    win: i < 8,
    deaths: 2,
    damageShare: 0.31,
    soloKills: 2,
  }));
  const card = scoutSummary(
    champion,
    "TOP",
    { ...rank!, wins: 60, losses: 40 },
    { matches: games },
  );
  expect(card.flags.map((flag) => flag.label)).toEqual(
    expect.arrayContaining([
      "Отличная форма",
      "Набирает форму",
      "Трудно убить",
      "Главный керри",
      "Опасен 1 на 1",
    ]),
  );
  const poor = scoutSummary(
    champion,
    "TOP",
    { ...rank!, wins: 40, losses: 60 },
    { matches: games.map((g) => ({ ...g, win: !g.win })) },
  );
  expect(poor.flags.map((flag) => flag.label)).toEqual(
    expect.arrayContaining(["Плохая форма", "Теряет форму"]),
  );
  expect(labels(games.slice(0, 5))).not.toContain("Отличная форма");
});

test("team rates omit missing players and use available game counts", () => {
  const empty = scoutSummary(champion, "TOP");
  expect(teamSummary([empty])).toMatchObject({
    rated: "—",
    recent: "—",
    suspected: "—",
  });
  const one = scoutSummary(
    champion,
    "TOP",
    { ...rank!, wins: 3, losses: 1 },
    { matches: [sample[0]] },
  );
  const two = scoutSummary(
    champion,
    "TOP",
    { ...rank!, wins: 10, losses: 10 },
    { matches: sample.slice(0, 4) },
  );
  expect(teamSummary([one, two, empty])).toMatchObject({
    rated: "62,5%",
    recent: "60%",
    partial: true,
  });
  expect([51, 57, 60, 65].map((w) => rateTone(w, 100))).toEqual([
    "neutral",
    "good",
    "strong",
    "exceptional",
  ]);
  expect(rateTone(0, 1)).toBe("neutral");
});
