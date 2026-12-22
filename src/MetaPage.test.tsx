import "./test-dialog";
import { draftAnalysis, cachedPairs } from "./analysis-cache";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { existsSync } from "node:fs";
import { demoCatalog } from "./catalog";
import { MatchDraft } from "./MatchDraft";
import { demoDraft } from "./demo";
import MetaPage from "./MetaPage";
import { roles, type Position } from "./game";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  invoke.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const page = (role: Position, demo = true) => (
  <MetaPage role={role} demo={demo} catalog={demoCatalog} onRole={() => {}} />
);
test("leader cards, table, rank changes and the partner role selector drive the same detail panel", () => {
  render(page("MIDDLE"));
  const leaders = within(screen.getByRole("region", { name: "Топ-3 позиции" }));
  expect(leaders.getAllByRole("button")).toHaveLength(3);
  const table = within(screen.getByRole("table"));
  for (const tier of ["S+", "S", "A", "B", "C", "D"])
    expect(table.getByText(tier)).toBeVisible();
  expect(table.getByTitle("Нет данных за прошлый патч")).toHaveTextContent("—");
  expect(table.getByTitle("В прошлом патче № 2 · рост на 1")).toHaveTextContent(
    "1",
  );
  expect(
    table.getByTitle("В прошлом патче № 1 · падение на 2"),
  ).toHaveTextContent("2");
  expect(
    table.getAllByRole("row")[1].querySelectorAll(".meta-counters img"),
  ).toHaveLength(3);
  fireEvent.click(leaders.getAllByRole("button")[1]);
  expect(
    screen.getByRole("complementary", { name: "Подробности · Синдра" }),
  ).toBeVisible();
  fireEvent.click(table.getByRole("button", { name: "Ари" }));
  const card = within(
    screen.getByRole("complementary", { name: "Подробности · Ари" }),
  );
  expect(card.getByAltText("Пагубность")).toHaveAttribute(
    "src",
    "/demo/3118.png",
  );
  expect(card.getByText("Руны")).toBeVisible();
  expect(card.getByText("Виего")).toBeVisible();
  fireEvent.click(card.getByRole("button", { name: "Топ" }));
  expect(card.queryByText("Виего")).toBeNull();
  expect(card.getByText("Гарен")).toBeVisible();
  expect(invoke).not.toHaveBeenCalled();
});

test("every demo role has local art, items and portraits without network requests", () => {
  const { container, rerender } = render(page("TOP"));
  for (const role of Object.keys(roles) as Position[]) {
    rerender(page(role));
    const images = Array.from(container.querySelectorAll("img"));
    expect(
      images.filter((i) => i.classList.contains("meta-splash")),
    ).toHaveLength(3);
    for (const image of images) {
      const path = image.getAttribute("src")!;
      expect(path).toMatch(/^\/demo\//);
      expect(existsSync("public" + path), path).toBe(true);
    }
  }
  expect(invoke).not.toHaveBeenCalled();
});

const rows = ["Ahri", "Syndra", "Zed"].map((name, i) => ({
  name,
  rank: i + 1,
  tier: 1,
  previous: i + 2,
  games: 1000,
  wins: 530,
  pick: 0.12,
  ban: 0.04,
}));
const data = {
  weak_counters: [{ champion_id: 711, play: 100, counter_win_rate: 0.53 }],
  synergies: { jungle: [{ synergy_champion_id: 64, play: 500, win: 260 }] },
};

test("requests only selected and visible champions, caches answers, and recovers after throttling", async () => {
  vi.useFakeTimers();
  let observeVisible!: (row: Element) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: unknown[]) => void) {
        observeVisible = (target) =>
          callback([{ target, isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const calls: string[] = [];
  invoke.mockImplementation(async (_cmd, { query }) => {
    if (query.kind === "meta") return rows;
    calls.push(query.champion);
    if (calls.length === 2) throw "rateLimited";
    return data;
  });
  render(page("MIDDLE", false));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(calls).toEqual(["Ahri"]);
  expect(screen.getByText("Векс")).toBeVisible();
  act(() => observeVisible(screen.getAllByRole("row")[2]));
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(calls).toEqual(["Ahri", "Syndra"]);
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await act(async () => vi.advanceTimersByTimeAsync(500));
  fireEvent.click(
    within(screen.getByRole("table")).getByRole("button", { name: "Синдра" }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(calls).toEqual(["Ahri", "Syndra", "Syndra"]);
  expect(
    screen.getByRole("complementary", { name: "Подробности · Синдра" }),
  ).toHaveTextContent("Векс");
});

test("restores counters immediately on reopening and refreshes with the daily tier list", async () => {
  vi.useFakeTimers();
  invoke.mockImplementation(async (_cmd, { query }) =>
    query.kind === "meta" ? rows : data,
  );
  const first = render(page("MIDDLE", false));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(screen.getByText("Векс")).toBeVisible();
  first.unmount();
  invoke.mockClear();
  render(page("MIDDLE", false));
  await act(async () => {});
  expect(screen.getByText("Векс")).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(86_400_000));
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(invoke.mock.calls.map(([, args]) => args.query.kind)).toEqual([
    "meta",
    "analysis",
  ]);
});

test("discards a late response from the previous position", async () => {
  vi.useFakeTimers();
  let resolve!: (value: unknown) => void;
  const late = new Promise((r) => {
    resolve = r;
  });
  invoke.mockImplementation(async (_cmd, { query }) => {
    if (query.kind === "meta") return rows;
    return query.position === "mid" ? late : { ...data, weak_counters: [] };
  });
  const { rerender } = render(page("MIDDLE", false));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(100));
  rerender(page("TOP", false));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(100));
  await act(async () => resolve(data));
  expect(screen.queryByText("Векс")).toBeNull();
  expect(screen.getByRole("table", { name: "Тир-лист · Топ" })).toBeVisible();
});

test("uses the assigned lane after browsing, filters live bans and restores cached tiers after hover", async () => {
  vi.useFakeTimers();
  invoke.mockImplementation(async (_cmd, { query }) => {
    if (query.kind === "meta") return rows;
    if (query.kind === "analysis")
      return {
        ...data,
        synergies: {
          top: [],
          adc: [],
          support: [],
          jungle: [
            { synergy_champion_id: 64, play: 231, win: 120 },
            { synergy_champion_id: 234, play: 232, win: 116 },
          ],
        },
      };
    if (query.kind === "laneOpponents")
      return [1, 134, 711, 157, 238].map((id) => ({
        id,
        rate: 0.54,
        games: 210,
      }));
    return query.position === "jungle"
      ? [
          { id: 64, rate: 0.52, games: 231 },
          { id: 234, rate: 0.5, games: 232 },
        ]
      : [];
  });
  const draft = (myChampion: number | null, banned: number[] = []) => (
    <MatchDraft
      catalog={demoCatalog}
      draft={{
        ...demoDraft,
        role: "mid",
        myChampion,
        banned,
        allies: [],
        enemies: [],
      }}
    />
  );
  const view = render(draft(null));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Топ" }));
  await act(async () => {});
  view.rerender(draft(103));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(
    invoke.mock.calls.some(([, args]) => args.query.kind === "laneOpponents"),
  ).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(invoke).toHaveBeenCalledWith("opgg_draft", {
    query: expect.objectContaining({
      kind: "laneOpponents",
      position: "mid",
      champion: "Ahri",
    }),
  });
  expect(screen.getAllByText("210 игр")).toHaveLength(5);
  expect(
    invoke.mock.calls.filter(([, args]) => args.query.kind === "synergy"),
  ).toHaveLength(0);
  expect(
    invoke.mock.calls.filter(([, args]) => args.query.kind === "analysis"),
  ).toHaveLength(1);
  expect(screen.getByText("231 игр")).toBeVisible();
  expect(screen.queryByText("232 игр")).toBeNull();
  view.rerender(draft(103, [1]));
  expect(screen.getAllByText("210 игр")).toHaveLength(4);
  view.rerender(draft(134));
  expect(screen.queryByText("210 игр")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(screen.getAllByText("210 игр")).toHaveLength(4);
  view.rerender(draft(null));
  await act(async () => {});
  expect(screen.getByRole("heading", { name: "Мета" })).toBeVisible();
  const requests = () =>
    invoke.mock.calls.filter(([, args]) => args.query.kind === "meta").length;
  expect(requests()).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(86400000));
  expect(requests()).toBe(3);
});

test("draft shares champion data, isolates patches and retries expired entries", async () => {
  vi.useFakeTimers();
  invoke.mockResolvedValue({
    ...data,
    weak_counters: [{ champion_id: 1, play: 20, counter_win_rate: 0.6 }],
    synergies: { jungle: [{ synergy_champion_id: 64, play: 10, win: 6 }] },
  });
  const query = {
    kind: "synergy",
    champion: "Ahri",
    lane: "mid",
    position: "jungle",
    patch: "1.0",
  };
  const load = () => draftAnalysis("MIDDLE", "Ahri", query.patch);
  await Promise.all([load(), load()]);
  await load();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(cachedPairs(query)).toEqual([{ id: 64, games: 10, rate: 0.6 }]);
  expect(
    cachedPairs({
      kind: "counters",
      champion: "Ahri",
      position: "mid",
      patch: "1.0",
    }),
  ).toEqual([{ id: 1, games: 20, rate: 0.6 }]);
  expect(cachedPairs({ ...query, patch: "2.0" })).toBeUndefined();
  expect(cachedPairs({ ...query, position: "adc" })).toBeUndefined();
  await vi.advanceTimersByTimeAsync(86400001);
  expect(cachedPairs(query)).toBeUndefined();
  await load();
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("counter picks survive hover changes until lock-in", async () => {
  invoke.mockResolvedValue(
    [103, 1, 134, 711, 157, 238].map((id) => ({
      id,
      rate: id === 238 ? 0.5 : 0.54,
      games: id,
    })),
  );
  const draft = {
    ...demoDraft,
    role: "mid",
    banComplete: true,
    enemies: [134, 157],
    banned: [1],
    allies: [{ champion: 711, locked: true, role: "top" }],
  };
  const page = (myChampion: number | null, locked = false) => (
    <MatchDraft
      catalog={demoCatalog}
      draft={{ ...draft, myChampion, locked }}
    />
  );
  const view = render(page(null));
  fireEvent.click(screen.getByText("Выберите соперника"));
  const options = within(screen.getByRole("group", { name: "Чемпионы" }));
  expect(options.getAllByRole("button")[0]).toHaveTextContent(
    demoCatalog.champions.find((c) => c.key === 134)!.name,
  );
  fireEvent.change(screen.getByLabelText("Поиск чемпиона"), {
    target: { value: "Syndra" },
  });
  fireEvent.click(options.getByRole("button"));
  expect(await screen.findByText("103 игр")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("opgg_draft", {
    query: expect.objectContaining({
      kind: "laneOpponents",
      id: 134,
      position: "mid",
    }),
  });
  expect(screen.getAllByText(/ игр$/)).toHaveLength(1);
  view.rerender(page(103));
  expect(screen.queryByText("Кого забанить")).toBeNull();
  expect(screen.getByText("103 игр")).toBeVisible();
  view.rerender(page(1));
  expect(screen.getByText("103 игр")).toBeVisible();
  view.rerender(page(103, true));
  expect(screen.queryByText(/Кого пикнуть/)).toBeNull();
  expect(screen.getByText("Лучшие союзники")).toBeVisible();
});
