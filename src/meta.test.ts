import { expect, test } from "vitest";
import { demoCatalog } from "./catalog";
import { demoDraft } from "./demo";
import { draftOptions } from "./draft-recommendations";
import { draftTeam, linkMeta, recommendedBans } from "./meta";
import { teamBuild } from "./team-build";

const champion = (id: string) =>
  demoCatalog.champions.find((c) => c.id === id)!;
const meta = [
  "Wukong",
  "Nunu & Willump",
  "Renata Glasc",
  "Cho'Gath",
  "Ahri",
  "Lee Sin",
  "Aatrox",
  "Ornn",
].map((name, index) => ({
  name,
  rank: index + 1,
  tier: 2,
  games: 1000,
  wins: 515,
  ban: 0.03,
  pick: 0.1,
}));

test("links OP.GG names to champion IDs and protects allied intent, hovers, picks and bans", () => {
  const rows = linkMeta(demoCatalog, meta);
  expect(rows.map((r) => r.champion.id)).toEqual([
    "MonkeyKing",
    "Nunu",
    "Renata",
    "Chogath",
    "Ahri",
    "LeeSin",
    "Aatrox",
    "Ornn",
  ]);
  const live = {
    ...demoDraft,
    myChampion: champion("MonkeyKing").key,
    allies: [{ champion: champion("Nunu").key, locked: false, role: "JUNGLE" }],
    banned: [champion("Renata").key],
  };
  const bans = recommendedBans(rows, live, champion("Ahri"), champion("Ornn"));
  expect(bans.map((b) => b.champion.id)).toEqual(["Chogath", "Aatrox"]);
  expect(
    recommendedBans([
      ...rows,
      { ...rows[6], rank: 99, tier: 1, pick: 0.22, ban: 0.51 },
    ])[0].rank,
  ).toBe(99);
});

test("manual ally replaces the same role and team synergy ignores unconfirmed picks", () => {
  const live = {
    ...demoDraft,
    allies: [
      ...demoDraft.allies,
      { champion: champion("Vi").key, role: "JUNGLE", locked: false },
    ],
  };
  const team = draftTeam(demoCatalog, "TOP", live, champion("Jinx"));
  expect(team.map((t) => t.champion.id)).toEqual([
    "Jinx",
    "Viego",
    "Ahri",
    "Nautilus",
  ]);
  expect(team[0].role).toBe("BOTTOM");
  expect(draftTeam(demoCatalog, "TOP", live, champion("Kaisa"))).toHaveLength(
    4,
  );
});

test("counterpick ranking discounts tiny samples and uses more than one teammate", () => {
  const a = champion("Aatrox"),
    b = champion("Ornn");
  const options = draftOptions({
    champions: [a, b],
    opponent: champion("Zed"),
    role: "TOP",
    focus: "both",
    pool: new Set(),
    poolOnly: false,
    matchups: [
      { id: a.key, games: 4, rate: 1 },
      { id: b.key, games: 900, rate: 0.55 },
    ],
    team: [champion("Ahri"), champion("Viego")].map((ally) => ({
      ally,
      rows: [{ id: b.key, games: 800, rate: 0.54 }],
    })),
  });
  expect(options[0].champion).toBe(b);
  expect(options[0].links?.map((l) => l.ally.id)).toEqual(["Ahri", "Viego"]);
});

test("the same matchup adapts to other opponents and only offers observed items with sufficient games", () => {
  const build = (id: number, play: number) => ({
    ids: [id],
    ids_names: [String(id)],
    play,
    win: 10,
  });
  const core = [build(6692, 900), build(3071, 240), build(3157, 20)];
  const alternatives = [build(3026, 150), build(3165, 2)];
  const normal = teamBuild([champion("Jinx")], core, alternatives);
  expect(normal.ordered[0]).toBe(core[0]);
  expect(normal.suggestions).toEqual([]);
  const adjusted = teamBuild(
    [champion("Jinx"), champion("Renekton"), champion("LeeSin")],
    core,
    alternatives,
  );
  expect(adjusted.ordered[0]).toBe(core[1]);
  expect(adjusted.suggestions.map((s) => s.id)).toEqual([3071, 3026]);
  expect(core[0].ids).toEqual([6692]);
});
