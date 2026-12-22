import { invoke } from "@tauri-apps/api/core";
import type { Position } from "./game";
import type { Rated, PairStat } from "./meta";
import type { Analysis, Entry } from "./meta-details";
export const lanes = {
  TOP: "top",
  JUNGLE: "jungle",
  MIDDLE: "mid",
  BOTTOM: "adc",
  UTILITY: "support",
} as const;
type Snapshot = { patch: string; expires: number; data: Analysis };
const pendingAnalysis = new Map<string, Promise<Analysis>>();

function storageKey(role: Position, champion: string) {
  return "dozor.analysis." + role + "." + champion;
}

export function restoreAnalysis(rows: Rated[], role: Position, patch: string) {
  const results: Record<string, Entry> = {};
  for (const {
    champion: { id },
  } of rows) {
    const data = cached(role, id, patch);
    if (data) results[id] = data;
  }
  return results;
}

export function loadAnalysis(
  role: Position,
  champion: string,
  patch: string,
  expires: number,
) {
  const key = storageKey(role, champion);
  const requestId = JSON.stringify([key, patch]);
  const pending = pendingAnalysis.get(requestId);
  if (pending) return pending;
  const query = { kind: "analysis", champion, position: lanes[role], patch };
  const request = invoke<Analysis>("opgg_draft", { query })
    .then((data) => {
      try {
        if (expires > Date.now())
          localStorage.setItem(key, JSON.stringify({ patch, expires, data }));
      } catch {
        // Keep showing the response even if storage is full.
      }
      return data;
    })
    .finally(() => pendingAnalysis.delete(requestId));
  pendingAnalysis.set(requestId, request);
  return request;
}

function cached(
  role: Position,
  champion: string,
  patch: string,
): Analysis | undefined {
  try {
    const saved: Snapshot = JSON.parse(
      localStorage.getItem(storageKey(role, champion)) ?? "null",
    );
    if (
      saved?.patch === patch &&
      saved.expires > Date.now() &&
      saved.data &&
      (saved.data.weak_counters === null ||
        Array.isArray(saved.data.weak_counters))
    )
      return saved.data;
  } catch {
    /* Ignore incomplete entries */
  }
}
export function draftAnalysis(role: Position, champion: string, patch: string) {
  return (
    cached(role, champion, patch) ??
    loadAnalysis(role, champion, patch, Date.now() + 86400000)
  );
}
export function partners(
  analysis: Analysis | undefined,
  position: keyof NonNullable<Analysis["synergies"]>,
): PairStat[] | undefined {
  const list = analysis?.synergies?.[position];
  if (!Array.isArray(list)) return;
  return list
    .filter((p) => p?.play > 0 && p.win >= 0 && p.win <= p.play)
    .map((p) => ({
      id: p.synergy_champion_id,
      games: p.play,
      rate: p.win / p.play,
    }));
}
export function cachedPairs(query: {
  kind: string;
  position: string;
  lane?: string;
  champion: string;
  patch: string;
}) {
  const roles = Object.keys(lanes) as Position[];
  const role = roles.find((r) => lanes[r] === (query.lane ?? query.position));
  const target = roles.find((r) => lanes[r] === query.position);
  if (!role || !target) return;
  const data = cached(role, query.champion, query.patch);
  if (query.kind === "synergy") return partners(data, lanes[target]);
  const list = data?.weak_counters;
  if (Array.isArray(list))
    return list
      .filter(
        (c) =>
          c?.play > 0 && c.counter_win_rate >= 0 && c.counter_win_rate <= 1,
      )
      .map((c) => ({
        id: c.champion_id,
        games: c.play,
        rate: c.counter_win_rate,
      }));
}
