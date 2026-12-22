import { draftAnalysis, partners } from "./analysis-cache";
import type { Analysis } from "./meta-details";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { ChampionPicker } from "./Draft";
import { Portrait } from "./Analytics";
import type { Catalog, Champion } from "./catalog";
import { normalizeRole, roles, type Position, type DraftState } from "./game";
import { lanes, rateLabel, type PairStat } from "./meta";

import MetaPage, { MetaStatus } from "./MetaPage";
import "./MatchDraft.css";

type Props = { catalog: Catalog; draft: DraftState };
export function MatchDraft({ catalog, draft }: Props) {
  const assigned = normalizeRole(draft.role);
  const [role, setRole] = useState<Position>(assigned || "MIDDLE");
  const champion = catalog.champions.find((c) => c.key === draft.myChampion);
  if (!champion && !draft.banComplete)
    return (
      <MetaPage catalog={catalog} demo={false} role={role} onRole={setRole} />
    );
  const lane = assigned || role;
  return (
    <div className="match-draft draft-columns">
      {draft.banComplete && !draft.locked && (
        <Counters catalog={catalog} role={lane} draft={draft} />
      )}
      {champion && (
        <Recommendations
          key={[catalog.patch, lane, champion.id].join("/")}
          catalog={catalog}
          draft={draft}
          champion={champion}
          role={lane}
        />
      )}
    </div>
  );
}

function otherRoles(role: Position) {
  return (Object.keys(roles) as Position[]).filter((p) => p !== role);
}
function Recommendations({
  catalog,
  draft,
  champion,
  role,
}: Props & { champion: Champion; role: Position }) {
  const [data, setData] = useState<
    Partial<Record<Position, PairStat[] | null>>
  >({});
  const [loading, setLoading] = useState(true);
  const showBans = !draft.banComplete && !draft.locked;
  const key = champion.key;
  const [attempt, retry] = useState(0);
  const patch = catalog.patch;
  const id = champion.id;
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(
      () => {
        async function load() {
          let analysis: Analysis | undefined;
          let requested = false;
          for (const target of showBans
            ? [role, ...otherRoles(role)]
            : otherRoles(role)) {
            if (!active) return;
            const query =
              target === role
                ? {
                    kind: "laneOpponents",
                    champion: id,
                    id: key,
                    position: lanes[role],
                    patch,
                  }
                : {
                    kind: "synergy",
                    champion: id,
                    lane: lanes[role],
                    position: lanes[target],
                    patch,
                  };
            try {
              if (target !== role && !requested) {
                requested = true;
                try {
                  analysis = await draftAnalysis(role, id, patch);
                } catch (error) {
                  if (error === "rateLimited" || error === "unavailable")
                    throw error;
                }
                if (!active) return;
              }
              const rows =
                (target === role
                  ? undefined
                  : partners(analysis, lanes[target])) ??
                (await invoke<PairStat[]>("opgg_draft", { query }));
              if (active) setData((prev) => ({ ...prev, [target]: rows }));
            } catch (error) {
              if (active) setData((prev) => ({ ...prev, [target]: null }));
              if (error === "rateLimited" || error === "unavailable") break;
            }
          }
          if (active) setLoading(false);
        }
        void load();
      },
      draft.locked ? 0 : 500,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [id, key, role, patch, attempt, draft.locked, showBans]);
  function list(position: Position) {
    return (
      <PairList
        catalog={catalog}
        draft={draft}
        pairs={data[position]}
        loading={loading}
      />
    );
  }
  return (
    <>
      <header>
        <Portrait champion={champion} catalog={catalog} demo={false} />
        <div>
          <h1>
            {champion.name} · {roles[role]}
          </h1>
          <MetaStatus
            demo={false}
            loading={loading}
            failed={Object.entries(data).some(
              ([position, rows]) =>
                rows === null && (position !== role || showBans),
            )}
            retry={() => {
              setLoading(true);
              retry((a) => a + 1);
            }}
          />
        </div>
      </header>
      {showBans && (
        <section className="draft-bans">
          <h2>Кого забанить</h2>
          <p>Винрейт соперника на вашей позиции выше 50%</p>
          {list(role)}
        </section>
      )}
      <section>
        <h2>Лучшие союзники</h2>
        <p>Совместный винрейт выше 50% · из подборки OP.GG</p>
        {otherRoles(role).map((p) => (
          <div key={p}>
            <h3>{roles[p]}</h3>
            {list(p)}
          </div>
        ))}
      </section>
    </>
  );
}

function PairList({
  catalog,
  draft,
  pairs,
  loading,
  counter = false,
}: Props & {
  pairs: PairStat[] | null | undefined;
  loading: boolean;
  counter?: boolean;
}) {
  const byId = new Map(catalog.champions.map((c) => [c.key, c]));
  const unavailable = new Set([
    ...(counter || !draft.myChampion ? [] : [draft.myChampion]),
    ...draft.banned,
    ...draft.enemies,
    ...draft.allies.filter((a) => a.locked).map((a) => a.champion),
  ]);
  const hovered = new Set(
    draft.allies.filter((a) => !a.locked).map((a) => a.champion),
  );

  if (!pairs)
    return (
      <p>
        {loading && pairs === undefined ? "Загрузка…" : "Нет данных по позиции"}
      </p>
    );
  const rows = pairs.flatMap((row) => {
    const champion = byId.get(row.id);
    return champion && row.rate > 0.5 ? [{ ...row, champion }] : [];
  });
  const available = rows
    .filter(
      (r) =>
        !unavailable.has(r.champion.key) &&
        (!counter ||
          !draft.pickable?.length ||
          draft.pickable.includes(r.champion.key)),
    )
    .sort((a, b) => b.rate - a.rate || b.games - a.games);
  return available.length ? (
    available.map(({ champion: c, games, rate }) => (
      <div className="draft-pair" key={c.key}>
        <Portrait champion={c} catalog={catalog} demo={false} />
        <strong>
          {c.name}
          {hovered.has(c.key) && <small>Препик союзника</small>}
        </strong>
        <span>{games.toLocaleString("ru-RU")} игр</span>
        <b>{rateLabel(rate)}</b>
      </div>
    ))
  ) : (
    <p className="muted">Нет подходящих чемпионов</p>
  );
}

function Counters({ catalog, draft, role }: Props & { role: Position }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const opponent = catalog.champions.find((c) => c.key === selected);
  return (
    <section>
      <h2>Кого пикнуть · {roles[role]}</h2>
      <button
        type="button"
        className="button secondary draft-opponent"
        onClick={() => setOpen(true)}
      >
        {opponent ? (
          <>
            <Portrait champion={opponent} catalog={catalog} demo={false} />
            {opponent.name} · Изменить соперника
          </>
        ) : (
          "Выберите соперника"
        )}
      </button>
      {open && (
        <ChampionPicker
          title="Выберите соперника"
          catalog={catalog}
          preferred={draft.enemies}
          multiple={false}
          selected={new Set(opponent ? [opponent.id] : [])}
          onPick={(c) => {
            setSelected(c.key);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
      {opponent ? (
        <CounterResults
          key={[catalog.patch, role, opponent.key].join("/")}
          catalog={catalog}
          draft={draft}
          role={role}
          opponent={opponent}
        />
      ) : (
        <p>
          Выберите чемпиона, чтобы увидеть контрпики на вашей позиции по данным
          OP.GG.
        </p>
      )}
    </section>
  );
}

function CounterResults({
  catalog,
  draft,
  role,
  opponent,
}: Props & { role: Position; opponent: Champion }) {
  const [pairs, setPairs] = useState<PairStat[] | null>();
  const [attempt, retry] = useState(0);
  const { id, key } = opponent;
  const patch = catalog.patch;
  useEffect(() => {
    let active = true;
    invoke<PairStat[]>("opgg_draft", {
      query: {
        kind: "laneOpponents",
        champion: id,
        id: key,
        position: lanes[role],
        patch,
      },
    }).then(
      (rows) => {
        if (active) setPairs(rows.filter((row) => row.id !== key));
      },
      () => {
        if (active) setPairs(null);
      },
    );
    return () => {
      active = false;
    };
  }, [id, key, role, patch, attempt]);
  return (
    <>
      <MetaStatus
        demo={false}
        loading={pairs === undefined}
        failed={pairs === null}
        retry={() => {
          setPairs(undefined);
          retry((a) => a + 1);
        }}
      />
      {pairs && (
        <>
          <p>Винрейт против выбранного соперника выше 50%</p>
          <PairList
            catalog={catalog}
            draft={draft}
            pairs={pairs}
            loading={false}
            counter
          />
        </>
      )}
    </>
  );
}
