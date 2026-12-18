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
import MetaPage from "./MetaPage";
import { roles, type Position } from "./game";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

afterEach(() => {
  cleanup();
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
