import type { Champion } from "./catalog";
import { draftProfiles, type Trait } from "./draft-data";

export interface Build {
  ids: number[];
  ids_names: string[];
  play: number;
  win: number;
}

// Only match items actually observed for this champion in the OP.GG response.
const rules: { trait: Trait; title: string; items: number[] }[] = [
  {
    trait: "sustain",
    title: "Снижение лечения",
    items: [3165, 3033, 3075, 6609, 3916, 3123, 3076],
  },
  {
    trait: "frontline",
    title: "Против плотной передней линии",
    items: [3071, 3036, 3033, 6694, 3153, 6653, 3135, 3137, 6631],
  },
  {
    trait: "dive",
    title: "Защита от врыва",
    items: [3157, 3026, 3053, 6333, 3814, 3102, 3190],
  },
  { trait: "shields", title: "Против щитов", items: [6695] },
  {
    trait: "poke",
    title: "Защита от дальних атак",
    items: [3102, 3814, 2504, 3083, 3190],
  },
  {
    trait: "setup",
    title: "Защита от контроля",
    items: [3102, 3814, 3222, 3139],
  },
];

export function teamBuild(
  enemies: Champion[],
  core: Build[],
  alternatives: Build[],
) {
  const threats = rules
    .flatMap((rule) => {
      const champions = enemies.filter((c) =>
        draftProfiles[c.id]?.slice(1).includes(rule.trait),
      );
      return champions.length ? [{ ...rule, champions }] : [];
    })
    .sort((a, b) => b.champions.length - a.champions.length);
  const score = (build: Build) =>
    threats.reduce(
      (sum, t) =>
        sum +
        (build.ids.some((id) => t.items.includes(id)) ? t.champions.length : 0),
      0,
    );
  const ranked = core
    .slice()
    .sort((a, b) => score(b) - score(a) || b.play - a.play);
  const preferred = ranked.find(
    (b) => b.play >= 30 && b.play >= (core[0]?.play ?? 0) * 0.1 && score(b) > 0,
  );
  const ordered = preferred
    ? [preferred, ...core.filter((b) => b !== preferred)]
    : core;
  const used = new Set<number>();
  const suggestions = threats
    .flatMap(({ items, title, champions }) => {
      const inCore = ordered[0]?.ids.find(
        (id) => items.includes(id) && !used.has(id),
      );
      const option = alternatives
        .filter(
          (b) =>
            b.play >= 20 &&
            b.ids.length === 1 &&
            items.includes(b.ids[0]) &&
            !used.has(b.ids[0]),
        )
        .sort((a, b) => b.play - a.play)[0];
      const id = inCore ?? option?.ids[0];
      if (!id) return [];
      used.add(id);
      const build = inCore ? ordered[0] : option;
      return [
        {
          id,
          name: build.ids_names[build.ids.indexOf(id)] ?? String(id),
          title,
          champions,
          inCore: !!inCore,
        },
      ];
    })
    .slice(0, 3);
  return { ordered: ordered.slice(0, 2), suggestions, adapted: !!preferred };
}
