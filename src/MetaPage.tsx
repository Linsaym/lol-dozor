import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Search,
  Shield,
  UsersRound,
  Swords,
  Layers3,
} from "lucide-react";
import { Portrait } from "./Analytics";
import { gameImage, type Catalog, type Champion } from "./catalog";
import { roles, type Position } from "./game";
import { lanes, rateLabel, useMeta, type Rated } from "./meta";
import { useAnalysis, type Analysis, type Entry } from "./meta-details";
import type { Build } from "./team-build";
import "./MetaPage.css";

export function MetaStatus({
  demo,
  loading,
  failed,
  retry,
}: {
  demo: boolean;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  return (
    <div className="draft-source" role="status">
      {demo
        ? "Демонстрационные данные"
        : loading
          ? "Загружаем статистику OP.GG…"
          : failed
            ? "Часть данных OP.GG недоступна."
            : "Статистика OP.GG"}
      {failed && !loading && (
        <button className="text-button" type="button" onClick={retry}>
          Повторить
        </button>
      )}
    </div>
  );
}

const positions = Object.keys(roles) as Position[];
const grades = ["S+", "S", "A", "B", "C", "D"];
type Source = { catalog: Catalog; demo: boolean };
const paths = {
  TOP: "M3 3h18l-4 4H7v10l-4 4z M10 10h4v4h-4z",
  JUNGLE:
    "M11 22C9 16 4 14 2 7l6 5C8 8 6 4 5 2c5 3 8 9 8 13l-2 7Zm3-5c1-5 4-9 8-11-1 6-4 9-8 12Zm-1-8c0-3 3-6 6-8l-4 9z",
  MIDDLE: "M3 17 17 3h5L3 22z M3 3h9L8 7H7v1l-4 4z M21 21h-9l4-4h1v-1l4-4z",
  BOTTOM: "M21 21H3l4-4h10V7l4-4z M10 10h4v4h-4z",
  UTILITY:
    "M8 3h8l-1 4H9z M1 6l8 3-2 6-2-4-4-2z M23 6l-8 3 2 6 2-4 4-2z M11 9h2l2 9-3 4-3-4z",
};
function Lane({ role }: { role: Position }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={21}
      height={21}
      fill="currentColor"
      aria-hidden="true"
    >
      {(role === "TOP" || role === "BOTTOM") && (
        <path opacity=".3" d="M3 3h18v18H3z M6 6v12h12V6z" fillRule="evenodd" />
      )}
      <path d={paths[role]} />
    </svg>
  );
}

function Tier({ tier }: { tier: number }) {
  return (
    <span
      className="meta-tier"
      data-tier={tier}
      title={`Тир ${grades[tier]} · OP.GG ${tier}`}
    >
      {grades[tier]}
    </span>
  );
}
function Trend({ row }: { row: Rated }) {
  const delta = row.previous ? row.previous - row.rank : null;
  const title =
    delta === null
      ? "Нет данных за прошлый патч"
      : delta === 0
        ? "Место не изменилось"
        : `В прошлом патче № ${row.previous} · ${delta > 0 ? "рост" : "падение"} на ${Math.abs(delta)}`;
  return (
    <span
      title={title}
      aria-label={title}
      className={`meta-trend ${delta ? (delta > 0 ? "rise" : "fall") : ""}`}
    >
      {delta === null ? (
        "—"
      ) : delta === 0 ? (
        "="
      ) : (
        <>
          {delta > 0 ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          {Math.abs(delta)}
        </>
      )}
    </span>
  );
}

function Leader({
  row,
  catalog,
  demo,
  selected,
  onPick,
}: Source & { row: Rated; selected: boolean; onPick: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={selected}
      className="meta-leader"
      onClick={onPick}
    >
      {!broken ? (
        <img
          className="meta-splash"
          src={gameImage(catalog.patch, "splash", row.champion.id, demo)}
          alt=""
          onError={() => setBroken(true)}
        />
      ) : (
        <Portrait catalog={catalog} demo={demo} champion={row.champion} />
      )}
      <span className="meta-leader-rank">
        № {row.rank}
        <Tier tier={row.tier} />
      </span>
      <strong>{row.champion.name}</strong>
      <span className="meta-leader-stats">
        <span>
          Винрейт<b>{rateLabel(row.wins / row.games)}</b>
        </span>
        <span>
          Пики<b>{rateLabel(row.pick)}</b>
        </span>
        <span>
          Баны<b>{rateLabel(row.ban)}</b>
        </span>
      </span>
    </button>
  );
}

const columns = [
  { label: "Тир", value: (r: Rated) => r.tier },
  { label: "Винрейт", value: (r: Rated) => r.wins / r.games },
  { label: "Пики", value: (r: Rated) => r.pick },
  { label: "Баны", value: (r: Rated) => r.ban },
  { label: "Игры", value: (r: Rated) => r.games },
];

function Meter({
  value,
  max,
  kind,
}: {
  value: number;
  max: number;
  kind: string;
}) {
  return (
    <td
      className={`meta-meter ${kind}`}
      title={
        kind === "wins"
          ? "Доля побед"
          : "Длина полосы относительно максимума на позиции"
      }
    >
      {rateLabel(value)}
      <div aria-hidden="true">
        <span style={{ width: `${(value / max) * 100}%` }} />
      </div>
    </td>
  );
}

function counterList(data: Analysis, byId: Map<number, Champion>) {
  return (data.weak_counters ?? [])
    .flatMap((c) => {
      const champion = byId.get(c.champion_id);
      return champion &&
        c.play > 0 &&
        c.counter_win_rate >= 0 &&
        c.counter_win_rate <= 1
        ? [{ champion, games: c.play, rate: c.counter_win_rate }]
        : [];
    })
    .slice(0, 3);
}

type Images = Source & { byId: Map<number, Champion> };
function Counters({
  entry,
  paused,
  ...images
}: Images & { entry?: Entry; paused: boolean }) {
  if (!entry && !paused)
    return (
      <span className="meta-loading" aria-label="Загружаем контрпики">
        <i />
        <i />
        <i />
      </span>
    );
  const pairs =
    typeof entry === "object" ? counterList(entry, images.byId) : [];
  if (!pairs.length)
    return (
      <span className="muted" title="Контрпики недоступны">
        —
      </span>
    );
  return (
    <div className="meta-counters">
      {pairs.map(({ champion, rate, games }) => (
        <span
          key={champion.id}
          aria-label={champion.name}
          title={`${champion.name} · ${rateLabel(rate)} побед · ${games} игр`}
        >
          <Portrait
            catalog={images.catalog}
            demo={images.demo}
            champion={champion}
          />
        </span>
      ))}
    </div>
  );
}

function Equipment({
  label,
  list,
  catalog,
  demo,
}: Source & { label: string; list: Build[] }) {
  return (
    <div className="meta-equipment">
      <small>{label}</small>
      <div>
        {list.length
          ? list.map((build, b) =>
              build.ids.map((id, i) => {
                const name =
                  build.ids_names[i] ?? catalog.items[id] ?? String(id);
                return (
                  <img
                    key={b + "-" + i}
                    src={gameImage(catalog.patch, "item", id + ".png", demo)}
                    alt={name}
                    title={`${name} · ${build.play} игр · ${rateLabel(build.win / build.play)} побед`}
                    width={32}
                    height={32}
                  />
                );
              }),
            )
          : "—"}
      </div>
    </div>
  );
}

function Partners({
  data,
  role,
  images,
}: {
  data: Analysis;
  role: Position;
  images: Images;
}) {
  const [chosen, setChosen] = useState<Position>();
  const possible = positions.filter(
    (p) => p !== role && data.synergies?.[lanes[p]]?.length,
  );
  const preferred: Record<Position, Position> = {
    TOP: "JUNGLE",
    JUNGLE: "MIDDLE",
    MIDDLE: "JUNGLE",
    BOTTOM: "UTILITY",
    UTILITY: "BOTTOM",
  };
  const current =
    chosen ??
    (possible.includes(preferred[role]) ? preferred[role] : possible[0]);
  const partners = (data.synergies?.[lanes[current]] ?? []).flatMap((p) => {
    const champion = images.byId.get(p.synergy_champion_id);
    return champion && p.play > 0 && p.win <= p.play
      ? [{ champion, games: p.play, rate: p.win / p.play }]
      : [];
  });
  return (
    <>
      <div className="meta-partner-title">
        <h3>
          <UsersRound size={15} />
          Связки
        </h3>
        <div role="group" aria-label="Позиция союзника">
          {possible.map((p) => (
            <button
              type="button"
              key={p}
              title={roles[p]}
              aria-label={roles[p]}
              aria-pressed={current === p}
              onClick={() => setChosen(p)}
            >
              <Lane role={p} />
            </button>
          ))}
        </div>
      </div>
      <PairList pairs={partners} images={images} />
    </>
  );
}

function PairList({
  pairs,
  images,
}: {
  pairs: ReturnType<typeof counterList>;
  images: Images;
}) {
  if (!pairs.length) return <small>Нет выборки</small>;
  return (
    <div className="meta-pairs">
      {pairs.map(({ champion, games, rate }) => (
        <div
          key={champion.id}
          title={`${champion.name} · ${games.toLocaleString("ru-RU")} игр`}
        >
          <Portrait
            champion={champion}
            catalog={images.catalog}
            demo={images.demo}
          />
          <span>
            <strong>{champion.name}</strong>
            <b>{rateLabel(rate)}</b>
          </span>
        </div>
      ))}
    </div>
  );
}

function ChampionInfo({
  data,
  role,
  images,
}: {
  data: Analysis;
  role: Position;
  images: Images;
}) {
  const { core_items: core, boots, starter_items: starter, runes } = data;
  const extra = (data.fourth_items ?? [])
    .filter((b) => b.ids.every((id) => !core?.ids.includes(id)))
    .slice(0, 3);
  const source = { catalog: images.catalog, demo: images.demo };
  return (
    <>
      <section>
        <h3>
          <Layers3 size={15} />
          Сборка{" "}
          {core && core.play > 0 && (
            <small>
              {rateLabel(core.win / core.play)} побед ·{" "}
              {core.play.toLocaleString("ru-RU")} игр
            </small>
          )}
        </h3>
        <div className="meta-build">
          <Equipment
            {...source}
            list={starter ? [starter] : []}
            label="Старт"
          />
          <Equipment {...source} list={boots ? [boots] : []} label="Обувь" />
          <Equipment {...source} list={core ? [core] : []} label="Основа" />
          {extra.length > 0 && (
            <Equipment {...source} list={extra} label="4-й на выбор" />
          )}
        </div>
      </section>
      <section>
        <h3>
          <Shield size={15} />
          Руны
        </h3>
        {runes ? (
          <>
            <p>
              <strong>{runes.primary_page_name}</strong> ·{" "}
              {runes.primary_rune_names.join(" · ")}
            </p>
            <p>
              <strong>{runes.secondary_page_name}</strong> ·{" "}
              {runes.secondary_rune_names.join(" · ")}
            </p>
          </>
        ) : (
          <small>Нет выборки</small>
        )}
        {data.skills?.order.length ? (
          <div className="meta-skills" aria-label="Прокачка по уровням">
            {data.skills.order.map((s, i) => (
              <kbd key={i} title={`Уровень ${i + 1}`}>
                {s}
              </kbd>
            ))}
          </div>
        ) : null}
      </section>
      <section>
        <h3>
          <Swords size={15} />
          Контрпики <small>Винрейт соперника</small>
        </h3>
        <PairList images={images} pairs={counterList(data, images.byId)} />
      </section>
      <section>
        <Partners data={data} role={role} images={images} />
      </section>
    </>
  );
}

function Details({
  row,
  entry,
  role,
  images,
  paused,
  retry,
}: {
  row: Rated;
  entry?: Entry;
  role: Position;
  images: Images;
  paused: boolean;
  retry: () => void;
}) {
  return (
    <aside
      className="meta-details panel"
      aria-label={`Подробности · ${row.champion.name}`}
    >
      <header>
        <Portrait
          champion={row.champion}
          catalog={images.catalog}
          demo={images.demo}
        />
        <div>
          <h2>
            {row.champion.name} <Tier tier={row.tier} />
          </h2>
          <small>
            {roles[role]} · № {row.rank} · {row.games.toLocaleString("ru-RU")}{" "}
            игр
          </small>
        </div>
        <b>
          {rateLabel(row.wins / row.games)}
          <small>Винрейт</small>
        </b>
      </header>
      {typeof entry === "object" ? (
        <ChampionInfo data={entry} role={role} images={images} />
      ) : (
        <section role="status">
          {entry === "notFound"
            ? "Нет данных на этой позиции."
            : entry === "rateLimited"
              ? "OP.GG ограничил запросы."
              : entry || paused
                ? "Статистика недоступна."
                : "Загружаем статистику…"}
          {(paused || entry === "unavailable") && (
            <button type="button" className="text-button" onClick={retry}>
              Повторить
            </button>
          )}
        </section>
      )}
    </aside>
  );
}

function Board({
  expires,
  role,
  rows,
  filter,
  catalog,
  demo,
}: Source & {
  expires: number;
  role: Position;
  rows: Rated[];
  filter: string;
}) {
  const [sort, setSort] = useState({ index: 0, desc: false });
  const [chosen, setChosen] = useState("");
  const [visible, setVisible] = useState(new Set<string>());
  const table = useRef<HTMLTableElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[^a-zа-яё0-9]/g, "");
  const needle = normalize(filter);
  const metric = columns[sort.index].value;
  const sorted = rows
    .filter((r) =>
      [r.champion.name, r.champion.id, r.name].some((s) =>
        normalize(s).includes(needle),
      ),
    )
    .sort(
      (a, b) =>
        (sort.desc ? -1 : 1) * (metric(a) - metric(b)) || a.rank - b.rank,
    );
  const selected = sorted.find((r) => r.champion.id === chosen) ?? sorted[0];
  const order = sorted.map((r) => r.champion.id).join(",");
  useEffect(() => {
    if (table.current?.parentElement) table.current.parentElement.scrollTop = 0;
    if (!table.current || !order || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver((entries) => {
      setVisible((previous) => {
        const next = new Set(previous);
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.champion!;
          if (entry.isIntersecting) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    });
    table.current
      .querySelectorAll("tr[data-champion]")
      .forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [order]);
  const analysis = useAnalysis(
    rows,
    selected,
    new Set(
      sorted
        .filter((r) => visible.has(r.champion.id))
        .map((r) => r.champion.id),
    ),
    role,
    catalog.patch,
    expires,
    demo,
  );
  const images = {
    catalog,
    demo,
    byId: new Map(catalog.champions.map((c) => [c.key, c])),
  };
  const pickMax = Math.max(0.01, ...rows.map((r) => r.pick));
  const banMax = Math.max(0.01, ...rows.map((r) => r.ban));
  function pick(row: Rated) {
    setChosen(row.champion.id);
    if (details.current) details.current.scrollTop = 0;
    if (
      details.current &&
      details.current.clientWidth === details.current.parentElement?.clientWidth
    ) {
      details.current.scrollIntoView?.({ block: "start" });
    }
  }
  if (!selected)
    return <p className="muted">Чемпион не найден на этой позиции.</p>;
  return (
    <>
      {!needle && (
        <section aria-label="Топ-3 позиции" className="meta-leaders">
          {rows.slice(0, 3).map((row) => (
            <Leader
              key={row.champion.id}
              row={row}
              catalog={catalog}
              demo={demo}
              selected={selected === row}
              onPick={() => pick(row)}
            />
          ))}
        </section>
      )}
      {analysis.paused && typeof analysis.lookup(selected) === "object" && (
        <div className="meta-issue" role="status">
          Загрузка подробностей приостановлена.{" "}
          <button
            className="text-button"
            type="button"
            onClick={analysis.retry}
          >
            Повторить
          </button>
        </div>
      )}
      <div className="meta-grid">
        <div className="meta-table panel">
          <table ref={table} aria-label={`Тир-лист · ${roles[role]}`}>
            <thead>
              <tr>
                <th title="Место и изменение с предыдущего патча">№</th>
                <th>Чемпион</th>
                {columns.map(({ label }, index) => (
                  <th
                    key={label}
                    aria-sort={
                      sort.index === index
                        ? sort.desc
                          ? "descending"
                          : "ascending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSort({
                          index,
                          desc: sort.index === index ? !sort.desc : index !== 0,
                        })
                      }
                    >
                      {label}
                      {sort.index === index &&
                        (sort.desc ? (
                          <ArrowDown size={12} />
                        ) : (
                          <ArrowUp size={12} />
                        ))}
                    </button>
                  </th>
                ))}
                <th>Контрпики</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr
                  data-champion={r.champion.id}
                  key={r.champion.id}
                  className={selected === r ? "is-selected" : ""}
                  onClick={() => pick(r)}
                >
                  <td>
                    <span className="meta-rank">
                      {r.rank}
                      <Trend row={r} />
                    </span>
                  </td>
                  <th scope="row">
                    <button
                      type="button"
                      aria-pressed={selected === r}
                      title={r.champion.name}
                    >
                      <Portrait
                        champion={r.champion}
                        catalog={catalog}
                        demo={demo}
                      />
                      <span>{r.champion.name}</span>
                    </button>
                  </th>
                  <td>
                    <Tier tier={r.tier} />
                  </td>
                  <Meter kind="wins" value={r.wins / r.games} max={1} />
                  <Meter kind="pick" value={r.pick} max={pickMax} />
                  <Meter kind="ban" value={r.ban} max={banMax} />
                  <td>{r.games.toLocaleString("ru-RU")}</td>
                  <td>
                    <Counters
                      {...images}
                      entry={analysis.lookup(r)}
                      paused={analysis.paused}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="meta-side" ref={details}>
          <Details
            key={selected.champion.id}
            row={selected}
            role={role}
            images={images}
            entry={analysis.lookup(selected)}
            paused={analysis.paused}
            retry={analysis.retry}
          />
        </div>
      </div>
    </>
  );
}

export default function MetaPage({
  catalog,
  demo,
  role,
  onRole,
}: Source & { role: Position; onRole: (r: Position) => void }) {
  const [filter, setFilter] = useState("");
  const meta = useMeta(catalog, role, demo);
  return (
    <div className="meta-page">
      <header className="meta-head">
        <div>
          <h1>Мета</h1>
          <MetaStatus demo={demo} {...meta} />
        </div>
        <div
          className="meta-roles"
          role="group"
          aria-label="Позиция в тир-листе"
        >
          {positions.map((p) => (
            <button
              type="button"
              key={p}
              aria-pressed={p === role}
              aria-label={roles[p]}
              title={roles[p]}
              onClick={() => {
                onRole(p);
                setFilter("");
              }}
            >
              <Lane role={p} />
              <span>{roles[p]}</span>
            </button>
          ))}
        </div>
        <label className="meta-search">
          <Search size={16} />
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            aria-label="Поиск по тир-листу"
            placeholder="Найти чемпиона"
          />
        </label>
      </header>
      {meta.rows.length > 0 && (
        <Board
          key={`${catalog.patch}/${demo}/${role}`}
          role={role}
          catalog={catalog}
          demo={demo}
          expires={meta.expires}
          rows={meta.rows}
          filter={filter}
        />
      )}
    </div>
  );
}
