import { useEffect, useState } from "react";
import {
  desktop,
  getSnapshot,
  getScoutHistory,
  getScoutRanks,
  getOpggRank,
  issueText,
  scoutQueue,
  type Issue,
  type Match,
  type KeyStatus,
  type Snapshot,
  type ScoutHistory,
  type ScoutRank,
} from "./game";

export function useLeagueClient() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let timeout: number | undefined;
    let lastSnapshot = "";
    async function poll() {
      let delay = 2500;
      try {
        const next = await getSnapshot();
        if (next.phase === "ChampSelect" || next.phase === "ReadyCheck") {
          delay = 900;
        }
        if (!disposed) {
          const serialized = JSON.stringify(next);
          if (serialized !== lastSnapshot) {
            lastSnapshot = serialized;
            setSnapshot(next);
          }
          setError(false);
        }
      } catch {
        if (!disposed) setError(true);
      } finally {
        if (!disposed) timeout = window.setTimeout(poll, delay);
      }
    }
    void poll();
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
    };
  }, []);
  return { snapshot, error };
}

function failure(issue: unknown): Issue {
  return typeof issue === "string" &&
    Object.prototype.hasOwnProperty.call(issueText, issue)
    ? (issue as Issue)
    : "unavailable";
}

interface Scouting {
  request: string;
  opgg?: boolean;
  ranks: Record<string, ScoutRank>;
  histories: Record<string, ScoutHistory>;
  issue?: Issue;
  finished: boolean;
}

export function useMatchStats(
  game: Match | null | undefined,
  platform: string,
  key: KeyStatus,
  allowOpgg: boolean,
) {
  const riot = key.configured && key.issue !== "invalidKey";
  const id = game?.id ?? "";
  const me = game?.players.find((player) => player.isMe);
  const visible =
    game?.scoutingReady && me
      ? game.players
          .filter((p) => p.gameName && p.tagLine)
          .sort(
            (a, b) =>
              Number(a.team === me.team) - Number(b.team === me.team) ||
              Number(b.role === me.role) - Number(a.role === me.role),
          )
      : [];
  const [attempt, setAttempt] = useState(0);
  const slots = JSON.stringify(visible.map((player) => player.slot));
  const request =
    desktop && (riot || allowOpgg) && id && visible.length
      ? JSON.stringify([
          platform,
          id,
          riot,
          allowOpgg,
          scoutQueue(game?.queueId),
          key.revision,
          attempt,
          visible.map((p) => [p.slot, p.gameName, p.tagLine]),
        ])
      : "";
  const [board, setBoard] = useState<Scouting>();
  useEffect(() => {
    if (!request) return;
    let disposed = false;
    async function scout() {
      const players: string[] = JSON.parse(slots);
      const partial: Record<string, ScoutRank> = {};
      let collecting = true;
      const ranks = riot
        ? await getScoutRanks(id, key.revision, ([slot, rank]) => {
            if (disposed || !collecting) return;
            partial[slot] = rank;
            setBoard({
              request,
              ranks: { ...partial },
              histories: {},
              finished: false,
            });
          }).finally(() => {
            collecting = false;
          })
        : {};
      if (disposed) return;
      const histories: Record<string, ScoutHistory> = {};
      if (
        allowOpgg &&
        (!riot || players.some((slot) => ranks[slot]?.issue === "invalidKey"))
      ) {
        const profiles: Record<string, ScoutRank> = {};
        for (const slot of players) {
          if (disposed) return;
          let stop = false;
          try {
            profiles[slot] = { rank: await getOpggRank(id, slot) };
          } catch (error) {
            const issue = failure(error);
            profiles[slot] = { rank: null, issue };
            stop =
              issue === "rateLimited" ||
              issue === "unsupportedRegion" ||
              issue === "unavailable";
          }
          if (disposed) return;
          setBoard({
            request,
            ranks: { ...profiles },
            histories,
            opgg: true,
            issue: stop ? (profiles[slot].issue ?? undefined) : undefined,
            finished: stop || slot === players[players.length - 1],
          });
          if (stop) return;
        }
        return;
      }
      const publish = (finished: boolean) => {
        setBoard({ request, ranks, histories: { ...histories }, finished });
      };
      publish(false);
      for (const full of [false, true]) {
        for (const slot of players) {
          if (disposed) return;
          const previous = histories[slot];
          if (!ranks[slot] || ranks[slot].issue || (full && !previous?.more))
            continue;
          try {
            const history = await getScoutHistory(id, slot, key.revision, full);
            if (disposed) return;
            histories[slot] = {
              ...history,
              mastery: history.mastery ?? previous?.mastery,
              matches:
                history.issue &&
                previous &&
                previous.matches.length > history.matches.length
                  ? previous.matches
                  : history.matches,
            };
          } catch (error) {
            if (disposed) return;
            histories[slot] = {
              matches: previous?.matches ?? [],
              mastery: previous?.mastery,
              issue: failure(error),
            };
          }
          const issue = histories[slot].issue;
          if (
            issue === "invalidKey" ||
            issue === "keyChanged" ||
            issue === "rateLimited"
          ) {
            publish(true);
            return;
          }
          publish(false);
        }
      }
      publish(true);
    }
    void scout().catch((error) => {
      if (!disposed)
        setBoard({
          request,
          ranks: {},
          histories: {},
          issue: failure(error),
          finished: true,
        });
    });
    return () => {
      disposed = true;
    };
  }, [request, slots, id, key.revision, riot, allowOpgg]);

  const active = board?.request === request ? board : undefined;
  return {
    request,
    opgg: active?.opgg ?? (!riot && allowOpgg),
    ranks: active?.ranks,
    issue:
      active?.issue ??
      (!allowOpgg && key.issue === "invalidKey" ? "invalidKey" : undefined),
    histories: active?.histories ?? {},
    loading: Boolean(request && !active?.finished),
    retry: () => setAttempt((value) => value + 1),
  };
}
