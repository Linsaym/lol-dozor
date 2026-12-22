import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleHelp,
  Crosshair,
  Layers3,
  Plus,
  Search,
  Shield,
  Star,
  Swords,
  X,
} from "lucide-react";
import { Portrait } from "./Analytics";
import { draftProfiles } from "./draft-data";
import { hasBundledPortrait, type Catalog, type Champion } from "./catalog";
import {
  draftOptions,
  type DraftFocus,
  type DraftOption,
} from "./draft-recommendations";
import {
  getOwnedChampions,
  normalizeRole,
  roles,
  type AccountIdentity,
  type DraftState,
  type Position,
} from "./game";
import "./Draft.css";
import {
  draftTeam,
  rateLabel,
  recommendedBans,
  useDraftStats,
  useMeta,
  type PairStat,
} from "./meta";
import { MetaStatus } from "./MetaPage";

const poolKey = "dozor.draft.pool.v1";
const positions = Object.keys(roles) as Position[];
const modes: readonly { id: DraftFocus; label: string }[] = [
  { id: "both", label: "Обе задачи" },
  { id: "counter", label: "Контрпики" },
  { id: "synergy", label: "Связки" },
];

export interface DraftSelection {
  role?: Position;
  autoOpponent?: boolean;
  opponent: number | null;
  ally: number | null;
}

type Target = "opponent" | "ally";
const targetNames: Record<Target, string> = {
  opponent: "Соперник",
  ally: "Союзник",
};

const extraNames: Record<string, string> = {
  MonkeyKing: "Wukong",
  Nunu: "Nunu Willump",
  Chogath: "Cho'Gath",
  Kaisa: "Kai'Sa",
};

function searchKey(value: string) {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/g, "");
}

function loadPool(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(poolKey) ?? "[]");
    return Array.isArray(data)
      ? data.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function DraftPortrait({
  champion,
  catalog,
}: {
  champion: Champion;
  catalog: Catalog;
}) {
  return (
    <Portrait
      champion={champion}
      catalog={catalog}
      demo={hasBundledPortrait(champion.id)}
    />
  );
}

interface PickerProps {
  preferred?: readonly number[];
  title: string;
  catalog: Catalog;
  selected: ReadonlySet<string>;
  multiple: boolean;
  onPick: (champion: Champion) => void;
  onClose: () => void;
  onClear?: () => void;
}

export function ChampionPicker({
  preferred = [],
  title,
  catalog,
  selected,
  multiple,
  onPick,
  onClose,
  onClear,
}: PickerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const [query, setQuery] = useState("");
  const normalized = searchKey(query);
  const results = catalog.champions
    .filter((champion) =>
      [champion.name, champion.id, extraNames[champion.id] ?? ""].some((name) =>
        searchKey(name).includes(normalized),
      ),
    )
    .sort((left, right) => {
      const exact = (champion: Champion) =>
        [champion.name, champion.id, extraNames[champion.id]].some(
          (name) => name && searchKey(name) === normalized,
        );
      return (
        Number(exact(right)) - Number(exact(left)) ||
        Number(preferred.includes(right.key)) -
          Number(preferred.includes(left.key)) ||
        left.name.localeCompare(right.name, "ru")
      );
    });
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    searchInput.current?.focus();
    return () => element?.close();
  }, []);
  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (normalized && results[0]) onPick(results[0]);
  }
  return (
    <dialog
      className="draft-dialog"
      ref={dialog}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="draft-dialog-header">
        <h2 id={headingId}>{title}</h2>
        <button
          className="icon-button"
          type="button"
          onClick={onClose}
          aria-label="Закрыть выбор"
        >
          <X size={17} />
        </button>
      </div>
      <form className="draft-search" onSubmit={handleSearch} role="search">
        <Search size={17} aria-hidden="true" />
        <input
          ref={searchInput}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Поиск чемпиона"
          placeholder="Имя на русском или английском"
          autoComplete="off"
        />
      </form>
      <div className="draft-picker-list" role="group" aria-label="Чемпионы">
        {results.map((champion) => (
          <button
            className="draft-picker-option"
            key={champion.id}
            type="button"
            aria-pressed={selected.has(champion.id)}
            onClick={() => onPick(champion)}
          >
            <DraftPortrait champion={champion} catalog={catalog} />
            <span>{champion.name}</span>
            {selected.has(champion.id) && <Check size={15} />}
          </button>
        ))}
        {results.length === 0 && <p className="muted">Чемпионы не найдены.</p>}
      </div>
      {(multiple || onClear) && (
        <div className="draft-dialog-footer">
          {multiple ? (
            <>
              <span className="muted">В пуле {selected.size}</span>
              <button
                type="button"
                className="button primary"
                onClick={onClose}
              >
                Готово <Check size={15} />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button secondary"
              onClick={onClear}
            >
              <X size={15} /> Очистить поле
            </button>
          )}
        </div>
      )}
    </dialog>
  );
}

interface TargetProps {
  target: Target;
  selected?: Champion;
  quick: { champion: Champion; note: string }[];
  catalog: Catalog;
  onOpen: () => void;
  onPick: (key: number | null) => void;
}

function TargetField({
  target,
  selected,
  quick,
  catalog,
  onOpen,
  onPick,
}: TargetProps) {
  const heading = targetNames[target];
  return (
    <div className={`draft-target ${target}`}>
      <h3>
        {target === "opponent" ? <Crosshair size={17} /> : <Shield size={17} />}
        {heading}
      </h3>
      <div className="draft-field-row">
        <button
          className="draft-field"
          type="button"
          onClick={onOpen}
          aria-label={
            selected
              ? `Изменить: ${heading} — ${selected.name}`
              : `Выбрать: ${heading}`
          }
          aria-haspopup="dialog"
        >
          {selected ? (
            <DraftPortrait champion={selected} catalog={catalog} />
          ) : (
            <span className="draft-field-empty">
              <Plus size={19} />
            </span>
          )}
          <span>{selected?.name ?? "Выбрать чемпиона"}</span>
          <ChevronDown size={15} />
        </button>
        {selected && (
          <button
            className="icon-button draft-clear"
            type="button"
            aria-label={`Сбросить: ${heading}`}
            onClick={() => onPick(null)}
          >
            <X size={15} />
          </button>
        )}
      </div>
      {quick.length > 0 && (
        <div
          className="draft-quick"
          aria-label={
            target === "opponent"
              ? "Открытые пики противника"
              : "Пики и намерения союзников"
          }
        >
          {quick.map(({ champion, note }) => (
            <button
              className="draft-chip"
              key={champion.id}
              type="button"
              title={note}
              aria-pressed={selected?.key === champion.key}
              onClick={() => onPick(champion.key)}
            >
              <DraftPortrait champion={champion} catalog={catalog} />
              <span>{champion.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PairRate({ stat }: { stat: PairStat }) {
  return (
    <p className="draft-pair-rate">
      {rateLabel(stat.rate)} побед · {stat.games.toLocaleString("ru-RU")} игр
    </p>
  );
}

function OptionCard({
  option,
  catalog,
  opponent,
  togglePool,
}: {
  option: DraftOption;
  catalog: Catalog;
  opponent?: Champion;
  togglePool: (id: string) => void;
}) {
  const { champion, counter, links, inPool, meta, matchup } = option;
  const reasons = [
    {
      evidence: counter,
      stat: matchup,
      label: `Матчап · ${opponent?.name}`,
      icon: Crosshair,
      kind: "against",
    },
    ...(links ?? []).map(({ ally, evidence, stat }) => ({
      evidence,
      stat,
      label: `Связка · ${ally.name}`,
      icon: Shield,
      kind: "together" + ally.key,
    })),
  ];
  return (
    <article className="draft-option">
      <div className="draft-option-header">
        <DraftPortrait champion={champion} catalog={catalog} />
        <h3>{champion.name}</h3>
        {meta && (
          <span className="draft-tier">
            Тир {meta.tier} · {rateLabel(meta.wins / meta.games)}
          </span>
        )}
        <button
          type="button"
          className="icon-button draft-star"
          aria-label={`В моём пуле: ${champion.name}`}
          aria-pressed={inPool}
          onClick={() => togglePool(champion.id)}
        >
          <Star size={16} fill={inPool ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="draft-reasons">
        {meta && !counter && !matchup && !links?.length && (
          <p className="draft-pair-rate">
            № {meta.rank} · Пик {rateLabel(meta.pick)} · Бан{" "}
            {rateLabel(meta.ban)} · {meta.games.toLocaleString("ru-RU")} игр
          </p>
        )}
        {reasons.map(
          ({ evidence, stat, label, icon: Icon, kind }) =>
            (evidence || stat) && (
              <div
                className={`draft-reason ${kind === "against" ? "against" : "together"}`}
                key={kind}
              >
                <strong>
                  <Icon size={14} />
                  {label}
                </strong>
                {stat && <PairRate stat={stat} />}
                {evidence && <p>{evidence.note[0]}</p>}
                {evidence?.note[1] && (
                  <p className="draft-tradeoff">{evidence.note[1]}</p>
                )}
              </div>
            ),
        )}
      </div>
    </article>
  );
}

interface DraftProps {
  catalog: Catalog;
  live?: DraftState;
  plannerAccount?: AccountIdentity | null;
  active: boolean;
  demo: boolean;
  selection: DraftSelection;
  onChange: (selection: DraftSelection) => void;
  onAnalytics?: () => void;
}

export default function Draft({
  catalog,
  live,
  plannerAccount,
  active,
  demo,
  selection,
  onChange,
  onAnalytics,
}: DraftProps) {
  const [pool, setPool] = useState(loadPool);
  const [poolOnly, setPoolOnly] = useState(false);
  const [ownedOnly, setOwnedOnly] = useState(false);
  const [collection, setCollection] = useState<{
    account: string;
    ids: Set<number>;
  }>();
  const [focus, setFocus] = useState<DraftFocus>("both");
  const [picker, setPicker] = useState<Target | "pool" | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { platform, gameName, tagLine } = plannerAccount ?? {};
  const collectionAccount = JSON.stringify([platform, gameName, tagLine]);
  useEffect(() => {
    if (!platform || !gameName || !tagLine) return;
    let active = true;
    void getOwnedChampions({ platform, gameName, tagLine })
      .then((ids) => {
        if (active)
          setCollection({ account: collectionAccount, ids: new Set(ids) });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [platform, gameName, tagLine, collectionAccount]);
  const owned =
    collection?.account === collectionAccount ? collection.ids : undefined;
  const poolIds = new Set(pool);
  const role = selection.role ?? normalizeRole(live?.role ?? "");
  const byKey = new Map(
    catalog.champions.map((champion) => [champion.key, champion]),
  );
  const probable =
    role && active && selection.autoOpponent !== false && !selection.opponent
      ? (live?.enemies ?? []).flatMap((id) => {
          const enemy = byKey.get(id);
          return enemy &&
            enemy.key !== selection.ally &&
            draftProfiles[enemy.id]?.[0].includes(role)
            ? [enemy]
            : [];
        })
      : [];
  const inferred = probable.length === 1 ? probable[0] : undefined;
  const opponent = byKey.get(selection.opponent ?? 0) ?? inferred;
  const ally = byKey.get(selection.ally ?? 0);
  const ownPick = byKey.get(live?.myChampion ?? 0);
  const meta = useMeta(catalog, role, demo);
  const team = draftTeam(catalog, role, live, ally);
  const stats = useDraftStats(catalog.patch, role, demo, opponent, team);
  const bans = recommendedBans(meta.rows, live, ally, opponent);
  const currentFocus =
    opponent && team.length ? focus : opponent ? "counter" : "synergy";
  const options = role
    ? draftOptions({
        meta: meta.rows,
        matchups: stats.counters,
        team: stats.synergies,
        champions:
          ownedOnly && owned
            ? catalog.champions.filter((champion) => owned.has(champion.key))
            : catalog.champions,
        role,
        opponent,
        ally,
        focus: currentFocus,
        live,
        pool: poolIds,
        poolOnly,
      })
    : [];

  const quickOpponents = (live?.enemies ?? []).flatMap((key) => {
    const champion = byKey.get(key);
    return champion ? [{ champion, note: "Открытый пик противника" }] : [];
  });
  const seenAllies = new Set<number>();
  const quickAllies = (live?.allies ?? []).flatMap((entry) => {
    const champion = byKey.get(entry.champion);
    if (!champion || seenAllies.has(champion.key)) return [];
    seenAllies.add(champion.key);
    const position = normalizeRole(entry.role);
    return [
      {
        champion,
        note: [
          entry.locked ? "Подтверждён" : "Намерение",
          position ? roles[position] : "",
        ]
          .filter(Boolean)
          .join(" · "),
      },
    ];
  });
  function togglePool(id: string) {
    const next = poolIds.has(id)
      ? pool.filter((value) => value !== id)
      : [...pool, id];
    setPool(next);
    localStorage.setItem(poolKey, JSON.stringify(next));
  }
  function select(target: Target, champion: number | null) {
    setShowAll(false);
    const other = target === "opponent" ? "ally" : "opponent";
    onChange({
      ...selection,
      autoOpponent: target === "opponent" ? false : selection.autoOpponent,
      [target]: champion,
      [other]: champion === selection[other] ? null : selection[other],
    });
  }
  const hint = !role
    ? "Выберите позицию, чтобы отобрать подходящих чемпионов."
    : !opponent && !team.length && !meta.rows.length
      ? "Укажите соперника или союзника, чтобы сравнить варианты."
      : poolOnly || (ownedOnly && owned)
        ? "Для этой задачи нет вариантов с выбранными фильтрами."
        : "Для выбранной ситуации нет подходящих вариантов с известной механикой.";

  return (
    <div className="draft">
      <header className="draft-header">
        <div>
          <div className="eyebrow">
            <Layers3 size={15} />
            {demo ? "ДЕМО-ДРАФТ" : active ? "ВЫБОР ЧЕМПИОНОВ" : "ПЛАНИРОВЩИК"}
          </div>
          <h1>Драфт</h1>
          <p>Сравните пики по матчапу и связкам с союзниками.</p>
        </div>
        {onAnalytics && (
          <button
            className="button secondary"
            type="button"
            onClick={onAnalytics}
          >
            К текущему матчу <ArrowRight size={16} />
          </button>
        )}
      </header>
      <div className="draft-layout">
        <section className="panel draft-setup" aria-labelledby="draft-context">
          <h2 id="draft-context">Ситуация в драфте</h2>
          <div
            className="draft-position"
            role="group"
            aria-label="Ваша позиция"
          >
            {positions.map((position) => (
              <button
                key={position}
                type="button"
                aria-pressed={role === position}
                onClick={() => {
                  onChange({ ...selection, role: position });
                  setShowAll(false);
                }}
              >
                {roles[position]}
              </button>
            ))}
          </div>
          {ownPick && (
            <p className="draft-current">
              {live?.locked ? "Ваш пик подтверждён" : "Ваш выбор в клиенте"} ·{" "}
              {ownPick.name}
            </p>
          )}
          {!live && active && (
            <p className="draft-current">
              Ждём состав от клиента. Уже можно выбрать чемпионов вручную.
            </p>
          )}
          {live?.runes && (
            <details className="draft-runes">
              <summary>Руны · {live.runes.name}</summary>
              {live.runes.styles.length > 0 && (
                <p>{live.runes.styles.join(" / ")}</p>
              )}
              {live.runes.perks.length > 0 && (
                <ul>
                  {live.runes.perks.map((perk, index) => (
                    <li key={`${index}-${perk}`}>{perk}</li>
                  ))}
                </ul>
              )}
            </details>
          )}
          <TargetField
            target="opponent"
            selected={opponent}
            quick={quickOpponents}
            catalog={catalog}
            onOpen={() => setPicker("opponent")}
            onPick={(key) => select("opponent", key)}
          />
          <TargetField
            target="ally"
            selected={ally}
            quick={quickAllies}
            catalog={catalog}
            onOpen={() => setPicker("ally")}
            onPick={(key) => select("ally", key)}
          />
          {ally && team[0]?.role && (
            <p className="draft-current">
              Приоритет связки · {ally.name} · {roles[team[0].role]}
            </p>
          )}
          {inferred && (
            <p className="draft-current">
              Предполагаемый соперник на позиции — {inferred.name}. Можно
              изменить вручную.
            </p>
          )}
          <div className="draft-pool">
            <div>
              <Star size={15} />
              <strong>Мой пул</strong>
              <span>{pool.length}</span>
            </div>
            <button
              className="button secondary"
              type="button"
              onClick={() => setPicker("pool")}
              aria-haspopup="dialog"
            >
              Настроить
            </button>
          </div>
          <label className="draft-pool-filter">
            <input
              type="checkbox"
              checked={poolOnly}
              onChange={(event) => {
                setPoolOnly(event.target.checked);
                setShowAll(false);
              }}
            />{" "}
            Показывать только мой пул
          </label>
          {owned && (
            <label className="draft-pool-filter">
              <input
                type="checkbox"
                checked={ownedOnly}
                onChange={(event) => {
                  setOwnedOnly(event.target.checked);
                  setShowAll(false);
                }}
              />
              Только чемпионы из коллекции
            </label>
          )}
        </section>
        <section className="draft-results" aria-labelledby="draft-results">
          {role && (
            <MetaStatus
              demo={demo}
              loading={meta.loading || stats.loading}
              failed={meta.failed || stats.failed}
              retry={() => {
                meta.retry();
                stats.retry();
              }}
            />
          )}
          {bans.length > 0 && (
            <section
              className="draft-bans panel"
              aria-label="Рекомендации по банам"
            >
              <h2>Кого забанить · {role && roles[role]}</h2>
              <div>
                {bans.map((r) => (
                  <div key={r.champion.id}>
                    <DraftPortrait champion={r.champion} catalog={catalog} />
                    <div>
                      <strong>{r.champion.name}</strong>
                      <small>
                        Тир {r.tier} · Винрейт {rateLabel(r.wins / r.games)}
                      </small>
                      <small>
                        Пик {rateLabel(r.pick)} · Бан {rateLabel(r.ban)}
                      </small>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          <div className="draft-results-header">
            <div className="section-title">
              <Swords size={21} />
              <h2 id="draft-results">Варианты пика</h2>
            </div>
            <p role="status">
              {options.length > 0 ? `Вариантов: ${options.length}` : ""}
            </p>
          </div>
          {team.length > 0 && (
            <p className="draft-team">
              Связки с командой · {team.map((a) => a.champion.name).join(", ")}
            </p>
          )}
          {opponent && team.length > 0 && (
            <div className="draft-focus" role="group" aria-label="Что важнее">
              {modes.map((mode) => (
                <button
                  type="button"
                  key={mode.id}
                  aria-pressed={focus === mode.id}
                  onClick={() => {
                    setFocus(mode.id);
                    setShowAll(false);
                  }}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          )}
          {!options.length ? (
            <div className="panel draft-empty">
              <CircleHelp size={22} />
              <p>{hint}</p>
            </div>
          ) : (
            <>
              <div className="draft-options">
                {options.slice(0, showAll ? undefined : 6).map((option) => (
                  <OptionCard
                    key={option.champion.id}
                    option={option}
                    catalog={catalog}
                    opponent={opponent}
                    togglePool={togglePool}
                  />
                ))}
              </div>
              {options.length > 6 && (
                <button
                  className="button secondary draft-more"
                  type="button"
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? "Свернуть список" : "Показать все варианты"}{" "}
                  <ChevronDown size={15} />
                </button>
              )}
            </>
          )}
          <details className="draft-method">
            <summary>Как сравниваются варианты</summary>
            <p>
              Процент в заголовке — общий винрейт на позиции. Внутри карточки
              показаны отдельные пары. Учитываются выбранный союзник и
              подтверждённые пики команды. Чем меньше игр, тем меньше влияние
              винрейта. При отсутствии статистики остаются локальные объяснения.
            </p>
            <p>
              Для бана выше стоят сильные и популярные чемпионы позиции с
              высокой частотой банов. Уже занятые чемпионы и намерения союзников
              исключены. Автобан не меняется.
            </p>
            <p>
              Подбор учитывает позицию, точные взаимодействия способностей и
              общие механики. В режиме «Обе задачи» ценятся пики, которые
              помогают и в матчапе, и в связке. При равных вариантах выше идут
              чемпионы из вашего пула.
            </p>
            <p>
              {live?.pickable?.length
                ? "Доступность чемпионов получена от клиента. Учитываются открытые пики и баны."
                : active
                  ? "Клиент ещё не передал список доступных чемпионов. Учитываются известные пики и баны."
                  : "В планировщике можно проверить любой матчап. Доступность чемпионов определяется в живом драфте."}
            </p>
          </details>
        </section>
      </div>
      {picker && (
        <ChampionPicker
          key={picker}
          title={
            picker === "pool"
              ? "Мой пул чемпионов"
              : `Выбрать: ${targetNames[picker]}`
          }
          catalog={catalog}
          multiple={picker === "pool"}
          selected={
            picker === "pool"
              ? poolIds
              : new Set([
                  picker === "ally" ? (ally?.id ?? "") : (opponent?.id ?? ""),
                ])
          }
          onClose={() => setPicker(null)}
          onPick={(champion) => {
            if (picker === "pool") {
              togglePool(champion.id);
            } else {
              select(picker, champion.key);
              setPicker(null);
            }
          }}
        />
      )}
    </div>
  );
}
