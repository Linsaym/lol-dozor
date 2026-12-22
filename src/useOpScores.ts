import { useEffect, useState, useMemo } from "react";
import {
  getOpScores,
  getScoreHistory,
  type ScoreGame,
  type AccountIdentity,
  type AccountMatch,
  type MatchParticipant,
  type OpScore,
} from "./game";

function matchScores(players: MatchParticipant[], rows: OpScore[]) {
  const result = new Map<MatchParticipant, OpScore>();
  if (players.length !== 10 || rows.length !== 10) return null;
  for (const row of rows) {
    const found = players.filter(
      (p) =>
        p.teamId === row.team &&
        p.championId === row.champion &&
        p.kills === row.kills &&
        p.deaths === row.deaths &&
        p.assists === row.assists,
    );
    if (found.length !== 1 || result.has(found[0])) return null;
    result.set(found[0], row);
  }
  return result;
}

// Persist only match references and numeric scores. No player names or Riot IDs.
type Entry = { game: ScoreGame; rows?: OpScore[] };
type Cache = Record<string, Entry>;
const storageKey = "dozor.scores.v2";
function readCache(): Cache {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* Storage can be disabled. */
  }
  return {};
}
function save(entries: Cache) {
  const cache = { ...readCache() };
  for (const [id, entry] of Object.entries(entries)) {
    if (!entry.rows && cache[id]?.rows) continue;
    delete cache[id];
    cache[id] = entry;
  }
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify(Object.fromEntries(Object.entries(cache).slice(-200))),
    );
  } catch {
    /* Scores remain available for the current view. */
  }
}

// A postgame lookup also covers earlier games when the account page opens.
let recent: { key: string; games: ScoreGame[]; until: number } | undefined;
function candidatesFor(match: AccountMatch, games: ScoreGame[]) {
  if (!match.startedAt)
    return games.filter(
      (g) =>
        g.duration &&
        match.durationSeconds &&
        Math.abs(g.duration - match.durationSeconds) <= 5 &&
        Math.abs(Date.now() - Date.parse(g.createdAt)) < 6 * 3600000 &&
        personal(match, g),
    );
  const start = match.startedAt;
  // OP.GG created_at is the finish time. League supplies the start in ms.
  const finished = games.filter((g) => {
    const seconds = match.durationSeconds || g.duration;
    return (
      seconds &&
      Math.abs(Date.parse(g.createdAt) - (start + seconds * 1000)) < 120000 &&
      (!g.personal || personal(match, g))
    );
  });
  if (finished.length) return finished;
  const near = games.filter(
    (g) => Math.abs(Date.parse(g.createdAt) - start) < 120000,
  );
  if (near.length === 1 && (!near[0].personal || personal(match, near[0])))
    return near;
  // League may report creation or actual start. Require a unique statistical match.
  return games.filter(
    (g) =>
      g.duration &&
      match.durationSeconds &&
      Math.abs(g.duration - match.durationSeconds) <= 5 &&
      Math.abs(Date.parse(g.createdAt) - start) < 15 * 60000 &&
      personal(match, g),
  );
}
const histories = new Map<string, Promise<ScoreGame[]>>();
const details = new Map<string, Promise<OpScore[]>>();
const failedUntil = new Map<string, number>();
function once<T>(
  pending: Map<string, Promise<T>>,
  key: string,
  fetch: () => Promise<T>,
) {
  const active = pending.get(key);
  if (active) return active;
  const request = fetch().finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

function personal(match: AccountMatch, game: ScoreGame) {
  const me = match.participants?.find((p) => p.isMe);
  return matchesPlayer(me, game) ? me : null;
}

function matchesPlayer(me: MatchParticipant | undefined, game: ScoreGame) {
  const row = game.personal;
  return (
    me &&
    row &&
    me.championId === row.champion &&
    (me.teamId == null || me.teamId === row.team) &&
    me.kills === row.kills &&
    me.deaths === row.deaths &&
    me.assists === row.assists
  );
}

function mapped(match: AccountMatch, entry?: Entry) {
  if (!entry?.game || !match.participants) return null;
  if (Array.isArray(entry.rows)) {
    const scores = matchScores(match.participants, entry.rows);
    if (scores) return scores;
  }
  const me = personal(match, entry.game);
  return me && entry.game.personal
    ? new Map([[me, entry.game.personal]])
    : null;
}

function useScores(
  identity: AccountIdentity | null,
  matches: AccountMatch[],
  full: boolean,
  postGame = false,
) {
  const [entries, setEntries] = useState(readCache);
  const [revision, setRevision] = useState(0);
  const [completed, setCompleted] = useState<{
    matches: AccountMatch[];
    message?: string;
  }>();
  const { platform, gameName, tagLine } = identity ?? {};
  useEffect(() => {
    if (!platform || !gameName || !tagLine) return;
    const account = { platform, gameName, tagLine };
    const key = JSON.stringify(account);
    let active = true;
    let timer: number | undefined;
    async function load(attempt: number) {
      const cache = readCache();
      const eligible = matches.filter(
        (m) =>
          (m.startedAt || (full && m.durationSeconds)) &&
          (m.participants?.length === 10 ||
            (full && m.participants?.length === 1)),
      );
      const missing = eligible.filter(
        (m) =>
          (!cache[m.id]?.game ||
            (!cache[m.id].rows &&
              cache[m.id].game.personal &&
              !personal(m, cache[m.id].game))) &&
          (full || (failedUntil.get(m.id) ?? 0) < Date.now()),
      );
      if (missing.length) {
        const retryLatest = postGame && attempt > 0;
        const games = await once(
          histories,
          retryLatest ? key + ":latest" : key,
          async () => {
            if (retryLatest) return getScoreHistory(account, true);
            const previous = recent;
            if (
              attempt === 0 &&
              revision === 0 &&
              previous?.key === key &&
              previous.until > Date.now() &&
              missing.every(
                (m) => candidatesFor(m, previous.games).length === 1,
              )
            )
              return previous.games;
            const games = await getScoreHistory(account);
            recent = { key, games, until: Date.now() + 60000 };
            return games;
          },
        );
        // OP.GG can serve a newer snapshot for five games than for twenty.
        const newest = Math.max(
          0,
          ...games.map((g) => Date.parse(g.createdAt)),
        );
        const latest =
          !retryLatest &&
          active &&
          missing.some(
            (m) =>
              (!m.startedAt || m.startedAt > newest) &&
              !candidatesFor(m, games).length,
          )
            ? await once(histories, key + ":latest", () =>
                getScoreHistory(account, true),
              ).catch((error: unknown) => {
                if (error === "rateLimited") throw error;
                return [];
              })
            : [];
        const added: Cache = {};
        for (const m of missing) {
          const fresh = candidatesFor(m, latest);
          const candidates = fresh.length ? fresh : candidatesFor(m, games);
          const game = candidates.length === 1 ? candidates[0] : null;
          if (game && (!game.personal || personal(m, game))) {
            added[m.id] = { game };
          } else if (m.startedAt) failedUntil.set(m.id, Date.now() + 60000);
        }
        save(added);
        Object.assign(cache, added);
        if (active) setEntries(cache);
      }
      const match = eligible[0];
      if (!active || !full || !match || match.participants?.length !== 10)
        return;
      const entry: Entry | undefined = cache[match.id];
      if (!entry) return "Матч не найден в истории OP.GG";
      if (entry.rows && matchScores(match.participants, entry.rows)) return;
      const rows = await once(details, match.id, () =>
        getOpScores(account.platform, entry.game),
      );
      if (!matchScores(match.participants, rows))
        return "Статистика OP.GG не совпала с League";
      const result = { [match.id]: { ...entry, rows } };
      save(result);
      if (active) setEntries(result);
    }
    async function refresh(attempt: number) {
      let limited = false;
      const message = await load(attempt).catch((error: unknown) => {
        if (error === "rateLimited") {
          limited = true;
          return "OP.GG ограничил частоту запросов";
        }
        if (error === "notFound") return "OP.GG пока не выдал все оценки";
        return "Ошибка запроса к OP.GG";
      });
      if (!active || !full) return;
      setCompleted({ matches, message });
      const delay = [15000, 45000, 90000][attempt];
      if (postGame && delay && message && !limited) {
        timer = window.setTimeout(() => void refresh(attempt + 1), delay);
      }
    }
    void refresh(0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [platform, gameName, tagLine, matches, full, revision, postGame]);
  return {
    entries,
    done: completed?.matches === matches,
    message: completed?.message,
    retry: () => {
      for (const match of matches) failedUntil.delete(match.id);
      setCompleted(undefined);
      setRevision((n) => n + 1);
    },
  };
}

export function useHistoryScores(
  identity: AccountIdentity | null,
  matches: AccountMatch[],
) {
  const { entries } = useScores(identity, matches, false);
  return Object.fromEntries(
    matches.map((m) => [m.id, mapped(m, entries[m.id])]),
  );
}
export function useOpScores(
  identity: AccountIdentity | null,
  match: AccountMatch,
  postGame: boolean,
) {
  const matches = useMemo(() => [match], [match]);
  const { entries, done, retry, message } = useScores(
    identity,
    matches,
    true,
    postGame,
  );
  return {
    personalScores: mapped(match, entries[match.id]),
    done,
    retry,
    message,
  };
}
