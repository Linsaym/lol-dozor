import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Position } from "./game";
import { lanes, type Rated } from "./meta";
import { demoCatalog } from "./catalog";
import type { Build } from "./team-build";

type Counter = { champion_id: number; play: number; counter_win_rate: number };
type Partner = { synergy_champion_id: number; play: number; win: number };
export interface Analysis {
  weak_counters: Counter[] | null;
  synergies: Partial<Record<(typeof lanes)[Position], Partner[]>> | null;
  starter_items: Build | null;
  boots: Build | null;
  core_items: Build | null;
  fourth_items: Build[] | null;
  runes: {
    primary_page_name: string;
    primary_rune_names: string[];
    secondary_page_name: string;
    secondary_rune_names: string[];
  } | null;
  skills: { order: string[] } | null;
}
export type Entry = Analysis | "notFound" | "unavailable" | "rateLimited";

function demoBuild(ids: number[], play = 1400): Build {
  return {
    ids,
    ids_names: ids.map((id) => demoCatalog.items[id]),
    play,
    win: Math.round(play * 0.53),
  };
}

// The offline examples use the same schema as the network response, with fictional samples.
function example(row: Rated, rows: Rated[], role: Position): Analysis {
  const id = row.champion.id;
  const builds: Record<string, number[]> = {
    Ahri: [3118, 4645, 3157, 3089],
    Syndra: [3118, 4645, 3089, 3157],
    Annie: [3118, 6653, 3157, 3089],
    Vex: [3118, 4645, 3157, 3089],
    Zed: [3142, 3814, 6694, 3026],
    Yasuo: [3153, 6673, 3031, 6333],
    Malphite: [3068, 3075, 3143, 3065],
    Ornn: [3084, 3068, 3075, 3065],
    Poppy: [3068, 3075, 3143, 3065],
    Fiora: [3074, 3078, 6333, 3053],
    Aatrox: [6692, 6610, 3053, 6333],
    Garen: [3078, 3046, 3053, 3026],
    Jinx: [6672, 3085, 3031, 3046],
    Jhin: [6676, 3094, 3031, 3026],
    Kaisa: [6672, 3087, 3085, 3157],
    Ezreal: [3078, 3153, 6694, 3026],
    Xayah: [6676, 3046, 3031, 6673],
    Caitlyn: [6676, 3031, 3094, 3026],
    Diana: [3152, 4645, 3157, 3089],
    Amumu: [6653, 3068, 3075, 3065],
    Viego: [3153, 6610, 3053, 6333],
    Nami: [6617, 3504, 3107, 3190],
    Lulu: [3504, 6617, 3107, 3190],
  };
  const enchanter = ["Lulu", "Nami"].includes(id);
  const tank =
    ["Amumu", "Ornn", "Poppy", "Malphite"].includes(id) ||
    (role === "UTILITY" && !enchanter);
  const magic = ["Diana", "Ahri", "Annie", "Syndra", "Vex"].includes(id);
  const marksman = role === "BOTTOM";
  const core =
    builds[id] ??
    (role === "UTILITY" ? [3190, 3109, 3050, 3107] : [6692, 6610, 3071, 3053]);
  const start =
    role === "UTILITY"
      ? 3865
      : role === "JUNGLE"
        ? 1101
        : magic
          ? 1056
          : tank
            ? 1054
            : 1055;
  const boots =
    role === "UTILITY"
      ? 3158
      : magic
        ? 3020
        : marksman
          ? 3006
          : tank
            ? 3047
            : 3111;
  const runes =
    magic || id === "Zed"
      ? [
          "Доминирование",
          "Казнь электричеством",
          "Вкус крови",
          "Ужасные сувениры",
          "Абсолютный охотник",
        ]
      : enchanter
        ? [
            "Колдовство",
            "Призыв Пушинки",
            "Поток маны",
            "Превосходство",
            "Ожог",
          ]
        : tank
          ? [
              "Храбрость",
              "Дрожь земли",
              "Живой источник",
              "Костяная пластина",
              "Неустрашимость",
            ]
          : [
              "Точность",
              marksman ? "Смертельный темп" : "Завоеватель",
              "Триумф",
              "Легенда: рвение",
              "Последний рубеж",
            ];
  const partners = {
    TOP: [64, 234, 254],
    JUNGLE: [103, 134, 157],
    MIDDLE: [234, 64, 254],
    BOTTOM: [412, 111, 267],
    UTILITY: [222, 145, 202],
  }[role];
  const lane = {
    TOP: "jungle",
    JUNGLE: "mid",
    MIDDLE: "jungle",
    BOTTOM: "support",
    UTILITY: "adc",
  }[role];
  const index = rows.indexOf(row);
  return {
    weak_counters: [1, 2, 3].map((i) => ({
      champion_id: rows[(index + i) % rows.length].champion.key,
      play: 300 + i * 100,
      counter_win_rate: 0.56 - i * 0.01,
    })),
    synergies: {
      [role === "TOP" ? "adc" : "top"]: (role === "TOP"
        ? [222, 145, 202]
        : [54, 86, 266]
      ).map((id, i) => ({
        synergy_champion_id: id,
        win: 525 - i * 10,
        play: 1000,
      })),
      [lane]: partners.map((_, i) => ({
        synergy_champion_id: partners[(i + index) % 3],
        win: 550 - i * 10,
        play: 1000,
      })),
    },
    core_items: demoBuild(core.slice(0, 3)),
    boots: demoBuild([boots]),
    starter_items: demoBuild([start, 2003]),
    fourth_items: [demoBuild([core[3]], 600)],
    runes: {
      primary_page_name: runes[0],
      primary_rune_names: runes.slice(1),
      secondary_page_name: enchanter ? "Вдохновение" : "Колдовство",
      secondary_rune_names: enchanter
        ? ["Магическая обувь", "Космическое знание"]
        : ["Превосходство", "Надвигающаяся буря"],
    },
    skills: {
      order: (magic ? "WQEQQRQWQWRWWEE" : "QEWQQRQEQEREEWW").split(""),
    },
  };
}

export function useAnalysis(
  rows: Rated[],
  selected: Rated | undefined,
  visible: Set<string>,
  role: Position,
  patch: string,
  demo: boolean,
) {
  const [results, setResults] = useState<Record<string, Entry>>({});
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const paused = failures >= 2;
  const active = selected?.champion.id;
  const next =
    active && !results[active]
      ? active
      : rows.find((r) => visible.has(r.champion.id) && !results[r.champion.id])
          ?.champion.id;
  useEffect(() => {
    if (!next || busy || demo || paused || !active) return;
    const timeout = window.setTimeout(
      () => {
        setBusy(true);
        const query = {
          kind: "analysis",
          champion: next,
          position: lanes[role],
          patch,
        };
        void invoke<Analysis>("opgg_draft", { query })
          .then(
            (data) => {
              setResults((current) => ({ ...current, [next]: data }));
              setFailures(0);
            },
            (error) => {
              const issue =
                error === "notFound" || error === "rateLimited"
                  ? error
                  : "unavailable";
              setResults((current) => ({ ...current, [next]: issue }));
              if (issue === "rateLimited") setFailures(2);
              else if (issue === "unavailable")
                setFailures((count) => count + 1);
            },
          )
          .finally(() => setBusy(false));
      },
      next === active ? 60 : 320,
    );
    return () => window.clearTimeout(timeout);
  }, [next, active, busy, demo, paused, patch, role]);
  function retry() {
    setFailures(0);
    setResults((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([, v]) => typeof v !== "string" || v === "notFound",
        ),
      ),
    );
  }
  function lookup(row: Rated): Entry | undefined {
    return demo ? example(row, rows, role) : results[row.champion.id];
  }
  return { lookup, retry, paused };
}
