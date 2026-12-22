import {
  desktop,
  percentage,
  type AccountIdentity,
  monthHistory,
} from "./game";
import { useEffect, useState } from "react";
import { Plus, SlidersHorizontal, Star } from "lucide-react";
import { Portrait } from "./Analytics";
import { ChampionPicker } from "./Draft";
import { hasBundledPortrait, type Catalog } from "./catalog";
import "./Mains.css";

const storageKey = "dozor.mains";

function readMains(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(ids))
      return [
        ...new Set(ids.filter((id): id is string => typeof id === "string")),
      ];
  } catch {
    // Ignore damaged preferences.
  }
  return [];
}

export function Mains({
  catalog,
  source,
}: {
  catalog: Catalog;
  source: ProfileSource;
}) {
  const [ids, setIds] = useState(readMains);
  const [editing, setEditing] = useState(false);
  const champions = ids.flatMap((id) =>
    catalog.champions.filter((c) => c.id === id),
  );
  const selected = new Set(champions.map((c) => c.id));
  const empty = !selected.size;

  function toggle(id: string) {
    const next = selected.has(id)
      ? ids.filter((item) => item !== id)
      : [...ids, id];
    localStorage.setItem(storageKey, JSON.stringify(next));
    setIds(next);
  }

  return (
    <section className="mains" aria-label="Мои мейны">
      <div className="section-heading">
        <div className="section-title">
          <Star size={20} />
          <h2>Мои мейны</h2>
        </div>
        {!empty && (
          <button className="button secondary" onClick={() => setEditing(true)}>
            <SlidersHorizontal size={15} />
            Изменить список
          </button>
        )}
      </div>
      {empty ? (
        <button className="mains-empty panel" onClick={() => setEditing(true)}>
          <span className="feature-icon">
            <Plus size={21} />
          </span>
          <span>
            <strong>Добавить мейнов</strong>
            <small>
              Выберите чемпионов, чтобы увидеть общий винрейт и число игр.
            </small>
          </span>
        </button>
      ) : (
        <div className="panel mains-body">
          <Summary source={source} selected={selected} catalog={catalog} />
          <div className="mains-list">
            {champions.map((champion) => (
              <span key={champion.id}>
                <Portrait
                  champion={champion}
                  catalog={catalog}
                  demo={hasBundledPortrait(champion.id)}
                />
                {champion.name}
              </span>
            ))}
          </div>
        </div>
      )}
      {editing && (
        <ChampionPicker
          title="Выберите мейнов"
          catalog={catalog}
          selected={selected}
          multiple
          onPick={(c) => toggle(c.id)}
          onClose={() => setEditing(false)}
        />
      )}
    </section>
  );
}

export interface ProfileSource {
  identity: AccountIdentity | null;
  revision: number;
  lastGameId?: number;
  local: boolean;
}

function Summary({
  source,
  selected,
  catalog,
}: {
  source: ProfileSource;
  selected: Set<string>;
  catalog: Catalog;
}) {
  const { identity, revision, lastGameId, local } = source;
  const { platform, gameName, tagLine } = identity ?? {};
  const key = JSON.stringify([
    platform,
    gameName,
    tagLine,
    revision,
    lastGameId,
    local,
  ]);
  const [result, setResult] = useState<{
    key: string;
    loading?: boolean;
    history?: Awaited<ReturnType<typeof monthHistory>>;
  }>();
  useEffect(() => {
    if (!desktop || !platform || !gameName || !tagLine) return;
    let active = true;
    async function load(account: AccountIdentity) {
      const history = await monthHistory(account, revision, (history) => {
        if (active) setResult({ key, history, loading: true });
      }).catch(() => undefined);
      if (active) setResult({ key, history });
    }
    const account = { platform, gameName, tagLine };
    void load(account);
    const timer = setInterval(() => void load(account), 15 * 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [key, platform, gameName, tagLine, revision]);
  const current = result?.key === key ? result : undefined;
  const history = current?.history;
  const keys = new Set(
    catalog.champions.filter((c) => selected.has(c.id)).map((c) => c.key),
  );
  const games = Object.values(history?.games ?? {}).filter((g) =>
    keys.has(g.championId),
  );
  const total = games.length;
  const wins = games.filter((g) => g.win).length;
  const status =
    !desktop || !identity
      ? "Подключите клиент или укажите аккаунт в настройках"
      : !current
        ? "Загружаем историю…"
        : !history
          ? "История недоступна. Проверьте клиент или ключ Riot API."
          : current.loading
            ? "Дополняем историю…"
            : !history.complete
              ? "История неполная"
              : !total
                ? "На выбранных чемпионах пока нет игр"
                : "";
  return (
    <div className="mains-summary" aria-live="polite">
      <small>
        Последние 30 дней{identity && " · " + gameName + "#" + tagLine}
      </small>
      {history && (
        <div className="mains-metrics">
          <span
            className="mains-ring"
            aria-hidden="true"
            style={{
              background: total
                ? `conic-gradient(var(--green) ${(wins / total) * 100}%, var(--red) 0)`
                : undefined,
            }}
          />
          <div>
            <strong>{percentage(wins, total)}</strong>
            <small>Общий винрейт</small>
          </div>
          <div>
            <strong>{total}</strong>
            <small>Всего игр</small>
          </div>
          {total > 0 && (
            <div className="mains-record">
              <span>{wins} В</span>
              <span>{total - wins} П</span>
            </div>
          )}
        </div>
      )}
      {status && <p>{status}</p>}
    </div>
  );
}
