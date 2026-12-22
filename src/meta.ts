import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Catalog, Champion } from "./catalog";
import { normalizeRole, type DraftState, type Position } from "./game";
import { draftProfiles } from "./draft-data";

import { lanes, cachedPairs } from "./analysis-cache";
export { lanes };
export type MetaRow = {
  name: string;
  games: number;
  wins: number;
  pick: number;
  ban: number;
  tier: number;
  rank: number;
  previous?: number | null;
};
export type Rated = MetaRow & { champion: Champion };
export type PairStat = { id: number; games: number; rate: number };
export type TeamStat = { ally: Champion; rows: PairStat[] };
export type Ally = { champion: Champion; role: Position | "" };
export function rateLabel(value: number) {
  return (
    (value * 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "%"
  );
}

function code(name: string) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  switch (key) {
    case "wukong":
      return "monkeyking";
    case "nunuandwillump":
    case "nunuwillump":
      return "nunu";
    case "renataglasc":
      return "renata";
    default:
      return key;
  }
}

export function linkMeta(catalog: Catalog, rows: MetaRow[]): Rated[] {
  const byName = new Map(
    catalog.champions.map((champ) => [code(champ.id), champ]),
  );
  return rows
    .flatMap((row) => {
      const champion = byName.get(code(row.name));
      return champion ? [{ ...row, champion }] : [];
    })
    .sort((a, b) => a.rank - b.rank);
}

export function recommendedBans(
  rows: Rated[],
  live?: DraftState,
  ally?: Champion,
  opponent?: Champion,
) {
  const skip = new Set([
    live?.myChampion,
    ally?.key,
    opponent?.key,
    ...(live?.allies.map((p) => p.champion) ?? []),
    ...(live?.banned ?? []),
    ...(live?.enemies ?? []),
  ]);
  const score = (r: Rated) =>
    (6 - r.tier) * 0.7 +
    10 * r.pick +
    5 * r.ban +
    20 * (r.wins / r.games - 0.5);
  return rows
    .filter((r) => !skip.has(r.champion.key))
    .sort((a, b) => score(b) - score(a) || a.rank - b.rank)
    .slice(0, 3);
}

export function draftTeam(
  catalog: Catalog,
  role: Position | "",
  live?: DraftState,
  selected?: Champion,
): Ally[] {
  if (!role) return [];
  const team: Ally[] = [];
  const selectedRole =
    selected && live?.allies.find((p) => p.champion === selected.key)?.role;
  if (selected)
    team.push({
      champion: selected,
      role:
        normalizeRole(selectedRole ?? "") ||
        draftProfiles[selected.id]?.[0].find((r) => r !== role) ||
        "",
    });
  for (const entry of live?.allies ?? []) {
    const position = normalizeRole(entry.role);
    if (
      !entry.locked ||
      (selected && position && team[0].role === position) ||
      team.some((a) => a.champion.key === entry.champion)
    )
      continue;
    const champion = catalog.champions.find((c) => c.key === entry.champion);
    if (champion) team.push({ champion, role: position });
  }
  return team;
}

const examples: Record<Position, string[]> = {
  TOP: ["Malphite", "Garen", "Aatrox", "Fiora", "Ornn", "Poppy", "Renekton"],
  JUNGLE: ["LeeSin", "Viego", "Vi", "JarvanIV", "Diana", "Amumu"],
  MIDDLE: ["Ahri", "Syndra", "Zed", "Yasuo", "Vex", "Annie"],
  BOTTOM: ["Jinx", "Kaisa", "Jhin", "Ezreal", "Xayah", "Caitlyn"],
  UTILITY: ["Thresh", "Nautilus", "Nami", "Lulu", "Braum", "Leona"],
};
function demoMeta(role: Position): MetaRow[] {
  return examples[role].map((name, i) => ({
    name,
    rank: i + 1,
    previous: [2, 4, 1, 3, null, 6, 9][i],
    tier: Math.min(i, 5),
    games: 20000,
    wins: 10500 - i * 140,
    pick: 0.14 - 0.01 * i,
    ban: [0.12, 0.07, 0.17, 0.06, 0.04, 0.1, 0.02][i],
  }));
}

const day = 86_400_000;
type CachedMeta = { rows: MetaRow[]; expires: number; patch: string };
const pendingMeta = new Map<string, Promise<CachedMeta>>();

async function dailyMeta(role: Position, patch: string) {
  const storageKey = "dozor.meta." + role;
  try {
    const saved: CachedMeta = JSON.parse(
      localStorage.getItem(storageKey) ?? "null",
    );
    if (
      saved?.patch === patch &&
      saved.expires > Date.now() &&
      Array.isArray(saved.rows) &&
      saved.rows.length
    )
      return saved;
  } catch {
    /* Ignore damaged or unavailable storage. */
  }
  const key = storageKey + "/" + patch;
  const pending = pendingMeta.get(key);
  if (pending) return pending;
  const request = invoke<MetaRow[]>("opgg_draft", {
    query: { kind: "meta", position: lanes[role], patch },
  })
    .then((rows) => {
      const entry = { rows, patch, expires: Date.now() + day };
      if (rows.length) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(entry));
        } catch {
          /* Storage is optional. */
        }
      }
      return entry;
    })
    .finally(() => pendingMeta.delete(key));
  pendingMeta.set(key, request);
  return request;
}

export function useMeta(catalog: Catalog, role: Position | "", demo: boolean) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    rows: MetaRow[];
    expires?: number;
    failed: boolean;
  }>();
  const patch = catalog.patch;
  const key = JSON.stringify([patch, role, demo, attempt]);
  useEffect(() => {
    if (!role || demo) return;
    let active = true;
    let timer: number | undefined;
    void dailyMeta(role, patch).then(
      ({ rows, expires }) => {
        if (!active) return;
        setResult({ key, rows, expires, failed: false });
        timer = window.setTimeout(
          () => retry((a) => a + 1),
          expires - Date.now(),
        );
      },
      () => {
        if (active) setResult({ key, rows: [], failed: true });
      },
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, role, patch, demo]);
  const current = result?.key === key ? result : undefined;
  const rows = linkMeta(
    catalog,
    demo && role ? demoMeta(role) : (current?.rows ?? []),
  );
  return {
    rows,
    expires: current?.expires ?? 0,
    loading: Boolean(role && !demo && !current),
    failed: !!current?.failed || Boolean(current && !rows.length),
    retry: () => retry((a) => a + 1),
  };
}

type Evidence = {
  key: string;
  counters: PairStat[];
  pairs: Record<string, PairStat[]>;
  failed: boolean;
  loading: boolean;
};
export function useDraftStats(
  patch: string,
  role: Position | "",
  demo: boolean,
  opponent: Champion | undefined,
  team: Ally[],
) {
  const [result, setResult] = useState<Evidence>();
  const [attempt, retry] = useState(0);
  const tasks = role
    ? [
        ...(opponent
          ? [
              {
                kind: "counters",
                champion: opponent.id,
                position: lanes[role],
                patch,
              },
            ]
          : []),
        ...team.flatMap((a) =>
          a.role && a.role !== role
            ? [
                {
                  kind: "synergy",
                  champion: a.champion.id,
                  lane: lanes[a.role],
                  position: lanes[role],
                  patch,
                },
              ]
            : [],
        ),
      ]
    : [];
  const queries = JSON.stringify(tasks);
  const key = JSON.stringify([queries, demo, attempt]);
  useEffect(() => {
    if (demo || queries === "[]") return;
    let active = true;
    async function fetchPairs() {
      const work: typeof tasks = JSON.parse(queries);
      let state: Evidence = {
        key,
        counters: [],
        pairs: {},
        failed: false,
        loading: true,
      };
      for (const query of work) {
        if (!active) return;
        try {
          const rows =
            cachedPairs(query) ??
            (await invoke<PairStat[]>("opgg_draft", { query }));
          state =
            query.kind === "counters"
              ? { ...state, counters: rows }
              : { ...state, pairs: { ...state.pairs, [query.champion]: rows } };
        } catch (error) {
          state = { ...state, failed: true };
          if (error === "rateLimited" || error === "unavailable") break;
        }
        if (active) setResult(state);
      }
      if (active) setResult({ ...state, loading: false });
    }
    void fetchPairs();
    return () => {
      active = false;
    };
  }, [key, queries, demo]);
  const current = result?.key === key ? result : undefined;
  const counters = demo
    ? opponent?.id === "Renekton" && role === "TOP"
      ? [
          { id: 516, games: 800, rate: 0.55 },
          { id: 114, games: 960, rate: 0.53 },
        ]
      : []
    : (current?.counters ?? []);
  const synergies = team.map(({ champion: ally }) => ({
    ally,
    rows: demo
      ? ally.id === "Viego" && role === "TOP"
        ? [
            { id: 516, games: 620, rate: 0.54 },
            { id: 266, games: 820, rate: 0.51 },
          ]
        : []
      : (current?.pairs[ally.id] ?? []),
  }));
  return {
    counters,
    synergies,
    loading: !demo && tasks.length > 0 && (!current || current.loading),
    failed: !!current?.failed,
    retry: () => retry((a) => a + 1),
  };
}
