import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { gameImage, type Champion } from "./catalog";
import { roles, type Position } from "./game";
import { demoGuide } from "./demo";
import "./OpggGuide.css";

import { lanes } from "./meta";
import { teamBuild, type Build } from "./team-build";

interface Guide {
  alternatives: Build[];
  games: number | null;
  wins: number | null;
  lane: string | null;
  solo: string | null;
  tip: string | null;
  starter: Build | null;
  boots: Build | null;
  core: Build[];
  spells: string[];
  runes: string[];
  secondary: string[];
  skills: string[];
}

export function opggError(issue: unknown) {
  switch (issue) {
    case "notFound":
      return "Для этого запроса у OP.GG нет данных.";
    case "rateLimited":
      return "OP.GG ограничил запросы. Повторите попытку позже.";
    case "unsupportedRegion":
      return "Регион недоступен в OP.GG.";
    default:
      return "Не удалось загрузить данные OP.GG.";
  }
}

function winRate(wins: number, games: number) {
  return (wins / games).toLocaleString("ru-RU", {
    style: "percent",
    maximumFractionDigits: 2,
  });
}

function Equipment({
  build,
  patch,
  label,
  demo,
}: {
  build: Build;
  patch: string;
  label: string;
  demo: boolean;
}) {
  return (
    <div className="opgg-equipment">
      <span>{label}</span>
      <div>
        {build.ids.map((id, index) => {
          const name = build.ids_names[index] ?? `Предмет ${id}`;
          return (
            <img
              key={index}
              src={gameImage(patch, "item", `${id}.png`, demo)}
              width={28}
              height={28}
              alt={name}
              title={name}
            />
          );
        })}
      </div>
      <small title="Винрейт и число игр с этими предметами">
        {winRate(build.win, build.play)} · {build.play.toLocaleString("ru-RU")}{" "}
        игр
      </small>
    </div>
  );
}

function Details({
  enemies,
  data,
  patch,
  champion,
  demo = false,
}: {
  data: Guide;
  enemies: Champion[];
  patch: string;
  champion: string;
  demo?: boolean;
}) {
  const { ordered, suggestions, adapted } = teamBuild(
    enemies,
    data.core,
    data.alternatives ?? [],
  );
  return (
    <>
      <dl className="opgg-metrics">
        <div>
          <dt>Винрейт · {champion}</dt>
          <dd>
            {data.games && data.wins !== null ? (
              <>
                {winRate(data.wins, data.games)}{" "}
                <small>из {data.games.toLocaleString("ru-RU")} игр</small>
              </>
            ) : (
              "Нет выборки"
            )}
          </dd>
        </div>
        {data.lane && (
          <div>
            <dt>Преимущество на линии</dt>
            <dd>{data.lane}</dd>
          </div>
        )}
        {data.solo && (
          <div>
            <dt>Преимущество в соло-убийствах</dt>
            <dd>{data.solo}</dd>
          </div>
        )}
      </dl>
      <div className="opgg-columns">
        <section>
          <h4>Популярные предметы</h4>
          {data.starter && (
            <Equipment
              demo={demo}
              label="Старт"
              patch={patch}
              build={data.starter}
            />
          )}
          {data.boots && (
            <Equipment
              demo={demo}
              label="Обувь"
              patch={patch}
              build={data.boots}
            />
          )}
          {ordered.map((build, index) => (
            <Equipment
              key={index}
              demo={demo}
              label={index ? "Вариант 2" : adapted ? "Под состав" : "Вариант 1"}
              patch={patch}
              build={build}
            />
          ))}
          {!data.core.length && !data.starter && !data.boots && (
            <p>Нет данных</p>
          )}
        </section>
        <section>
          {data.spells.length > 0 && (
            <>
              <h4>Заклинания</h4>
              <p>{data.spells.join(" · ")}</p>
            </>
          )}
          {data.runes.length > 0 && (
            <>
              <h4>Руны</h4>
              <p>{data.runes.join(" · ")}</p>
              <p>{data.secondary.join(" · ")}</p>
            </>
          )}
          {data.skills.length > 0 && (
            <>
              <h4>Прокачка по уровням</h4>
              <div className="opgg-skills">
                {data.skills.map((skill, i) => (
                  <kbd key={i} title={`Уровень ${i + 1}`}>
                    {skill}
                  </kbd>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
      {suggestions.length > 0 && (
        <section className="opgg-adjustments">
          <h4>Против состава соперников · подбор Dozor</h4>
          <div>
            {suggestions.map(({ id, name, title, champions, inCore }) => (
              <div key={id}>
                <img
                  alt=""
                  src={gameImage(patch, "item", `${id}.png`, demo)}
                  width={32}
                  height={32}
                />
                <div>
                  <strong>{name}</strong>
                  <small>
                    {inCore ? "В первой сборке" : "Альтернатива"} · {title}
                  </small>
                  <small>{champions.map((c) => c.name).join(", ")}</small>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {data.tip && (
        <p className="opgg-tip">
          <strong>Совет OP.GG</strong> {data.tip}
        </p>
      )}
    </>
  );
}

function Request({
  enemies,
  ours,
  theirs,
  position,
  patch,
}: {
  enemies: Champion[];
  ours: Champion;
  theirs: Champion;
  position: Position;
  patch: string;
}) {
  const [result, setResult] = useState<Guide | string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    const query = {
      champion: ours.id,
      championId: ours.key,
      opponent: theirs.id,
      opponentId: theirs.key,
      position: lanes[position],
      patch,
    };
    void invoke<Guide>("opgg_matchup", { query }).then(
      (data) => {
        if (!disposed) setResult(data);
      },
      (error) => {
        if (!disposed) setResult(opggError(error));
      },
    );
    return () => {
      disposed = true;
    };
  }, [ours.id, ours.key, theirs.id, theirs.key, patch, position, attempt]);
  if (!result) return <p role="status">Загружаем матчап…</p>;
  if (typeof result === "string")
    return (
      <p role="status">
        {result}{" "}
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setResult(undefined);
            setAttempt((a) => a + 1);
          }}
        >
          Повторить
        </button>
      </p>
    );
  return (
    <Details
      enemies={enemies}
      data={result}
      patch={patch}
      champion={ours.name}
    />
  );
}

export function OpggGuide({
  enemies,
  demo,
  ours,
  theirs,
  role,
  patch,
}: {
  enemies: Champion[];
  demo: boolean;
  ours: Champion;
  theirs: Champion;
  role: Position | "";
  patch: string;
}) {
  const [manual, setManual] = useState<Position | "">("");
  const position = manual || role;
  if (demo) {
    if (ours.id !== "Aatrox" || theirs.id !== "Renekton") return null;
    return (
      <section className="panel opgg-guide" aria-label="Матчап OP.GG">
        <h3>Матчап OP.GG · демонстрационные данные</h3>
        <Details
          enemies={enemies}
          demo
          data={demoGuide}
          patch={patch}
          champion={ours.name}
        />
      </section>
    );
  }
  return (
    <section className="panel opgg-guide" aria-label="Матчап OP.GG">
      <header>
        <h3>Статистика OP.GG</h3>
        <label className="opponent-picker">
          Ваша позиция
          <select
            value={position}
            onChange={(event) => setManual(event.target.value as Position)}
          >
            <option value="" disabled>
              Выберите позицию
            </option>
            {Object.entries(roles).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </header>
      {position && (
        <Request
          enemies={enemies}
          key={`${ours.key}/${theirs.key}/${position}/${patch}`}
          ours={ours}
          theirs={theirs}
          position={position}
          patch={patch}
        />
      )}
    </section>
  );
}
