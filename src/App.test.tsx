import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import { demoDraft, demoMatch } from "./demo";
import { profileUrl } from "./game";

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: ipc.invoke,
}));

beforeEach(() => {
  localStorage.clear();
  ipc.invoke.mockReset();
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "set_auto_accept") return;
    if (command === "client_snapshot")
      return {
        connected: true,
        phase: "None",
        platform: "ru",
        account: "",
        game: null,
      };
    throw new Error(`Unexpected fixture command: ${command}`);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("offline fixture")),
  );
  vi.stubGlobal("scrollTo", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("opens demo analytics and changes the lane opponent offline", () => {
  localStorage.setItem("dozor.demo", "true");
  render(<App />);
  expect(
    screen.getByRole("heading", { level: 1, name: "Аналитика матча" }),
  ).toBeVisible();
  expect(
    screen.getByText("Демонстрационный матч", { exact: false }),
  ).toBeVisible();
  expect(screen.getByRole("heading", { name: "Союзники" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Противники" })).toBeVisible();
  const matchup = screen.getByRole("link", { name: "МАТЧАП НА YOUTUBE" });
  expect(matchup).toHaveAttribute(
    "href",
    expect.stringContaining("Aatrox+vs+Renekton"),
  );
  expect(
    screen.getByRole("heading", { name: "Способности · Ренектон" }),
  ).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: "Соперник" }), {
    target: { value: "demo-7" },
  });
  expect(
    screen.getByRole("heading", { name: "Способности · Синдра" }),
  ).toBeVisible();
  expect(matchup).toHaveAttribute(
    "href",
    expect.stringContaining("Aatrox+vs+Syndra"),
  );
  expect(
    screen.getByRole("link", { name: "Iron Warden#RU1 · LeagueOfGraphs" }),
  ).toHaveAttribute(
    "href",
    "https://www.leagueofgraphs.com/ru/summoner/ru/Iron+Warden-RU1/last-30-days",
  );
});

test("shows planned controls disabled and remembers compact mode", () => {
  localStorage.setItem("dozor.demo", "false");
  render(<App />);
  expect(
    screen.getByRole("heading", { level: 1, name: "LoL Dozor" }),
  ).toBeVisible();
  const controls = within(
    screen.getByRole("group", { name: "Запланированные функции" }),
  );
  expect(controls.getAllByRole("combobox")).toHaveLength(6);
  for (const select of controls.getAllByRole("combobox"))
    expect(select).toBeDisabled();
  const toggle = screen.getByRole("button", { name: "Компактный режим" });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem("dozor.compact")).toBe("true");
});

test("enables, remembers and pauses match auto-accept in demo mode", async () => {
  const { unmount } = render(<App />);
  const toggle = () =>
    screen.getByRole("checkbox", { name: "Автопринятие матча" });
  await act(async () => {});
  expect(toggle()).toBeEnabled();
  expect(toggle()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: false,
  });

  await act(async () => fireEvent.click(toggle()));
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: true,
  });

  unmount();
  render(<App />);
  await act(async () => {});
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: true,
  });

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Демонстрация" })),
  );
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Обзор" }));
  expect(toggle()).toBeDisabled();

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Клиент League" })),
  );
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: true,
  });
  await act(async () => fireEvent.click(toggle()));
  expect(toggle()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_auto_accept", {
    enabled: false,
  });
});

test("encodes Riot ID and maps different platform regions", () => {
  expect(profileUrl("ru", "Добрая Лулу", "meow")).toBe(
    "https://www.leagueofgraphs.com/ru/summoner/ru/%D0%94%D0%BE%D0%B1%D1%80%D0%B0%D1%8F+%D0%9B%D1%83%D0%BB%D1%83-meow/last-30-days",
  );
  expect(profileUrl("eun1", "Space Name", "EUNE")).toContain(
    "/summoner/eune/Space+Name-EUNE/",
  );
  expect(profileUrl("unknown", "Player", "RU1")).toBeNull();
});

test("loads the saved account with the League client closed", async () => {
  const identity = {
    platform: "euw1",
    gameName: "Тестовый Игрок",
    tagLine: "TEST",
  };
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "client_snapshot")
      return { connected: false, phase: "Disconnected", game: null };
    if (command === "key_status") return { configured: true, revision: 3 };
    if (command === "set_auto_accept" || command === "open_reference") return;
    if (command === "account_profile")
      return {
        solo: null,
        flex: { tier: "DIAMOND", division: "II", lp: 9, wins: 3, losses: 1 },
        rankIssue: null,
        history: {
          matches: [
            {
              id: "EUW1_1",
              startedAt: Date.UTC(2026, 6, 1, 12),
              durationSeconds: 1680,
              queueId: 440,
              champion: "Ahri",
              win: true,
              kills: 8,
              deaths: 2,
              assists: 11,
              cs: 196,
              teamKills: 25,
              items: [3089],
              trinket: 3364,
              patch: "16.23",
            },
            {
              id: "EUW1_2",
              startedAt: null,
              durationSeconds: null,
              queueId: 450,
              champion: "Viego",
              win: false,
              kills: 0,
              deaths: 5,
              assists: 2,
              cs: 0,
              teamKills: 0,
              items: [],
              trinket: null,
              patch: "",
            },
          ],
          issue: null,
        },
      };
    throw new Error(`Unexpected fixture command: ${command}`);
  });

  const { unmount } = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Аккаунт" }));
  fireEvent.click(screen.getByRole("button", { name: "Открыть настройки" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Riot ID" }), {
    target: { value: identity.gameName },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить аккаунт" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Имя#Тег");

  fireEvent.change(screen.getByRole("textbox", { name: "Riot ID" }), {
    target: { value: ` ${identity.gameName}#${identity.tagLine} ` },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Сервер" }), {
    target: { value: identity.platform },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить аккаунт" }));
  expect(screen.getByRole("status")).toHaveTextContent("Аккаунт сохранён");
  unmount();

  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Аккаунт" }));
  expect(await screen.findByText("Алмаз II")).toBeVisible();
  const ranks = within(
    screen.getByRole("region", { name: "Ранговая статистика" }),
  );
  expect(ranks.getByRole("presentation")).toHaveAttribute(
    "src",
    "/ranks/diamond.webp",
  );
  const history = within(screen.getByRole("region", { name: "История игр" }));
  const [win, loss] = history
    .getAllByRole("listitem")
    .map((row) => within(row));
  expect(win.getByText("8 / 2 / 11")).toBeVisible();
  expect(win.getByText("Победа").closest("li")).toHaveClass(
    "account-match-win",
  );
  expect(win.getByText("196 CS")).toBeVisible();
  expect(win.getByText("7,0 CS/мин")).toBeVisible();
  expect(win.getByText("76%")).toBeVisible();
  expect(win.getByText("28 мин 0 с")).toBeVisible();
  expect(win.getAllByRole("img").map((img) => img.getAttribute("src"))).toEqual(
    [
      expect.stringContaining("/16.23.1/img/item/3089.png"),
      expect.stringContaining("/16.23.1/img/item/3364.png"),
    ],
  );
  expect(loss.getByText("Поражение").closest("li")).toHaveClass(
    "account-match-loss",
  );
  expect(loss.getByText("0 CS")).toBeVisible();
  expect(ipc.invoke).toHaveBeenCalledWith("account_profile", {
    ...identity,
    revision: 3,
  });

  const external = screen.getByRole("link", {
    name: "Открыть в League of Graphs",
  });
  const url = new URL((external as HTMLAnchorElement).href);
  expect(decodeURIComponent(url.pathname)).toBe(
    "/ru/summoner/euw/Тестовый+Игрок-TEST",
  );
  fireEvent.click(external);
  expect(ipc.invoke).toHaveBeenCalledWith("open_reference", { url: url.href });
});

test("opens a detected match automatically and exposes missing Riot credentials", async () => {
  vi.useFakeTimers();
  const fixture = {
    connected: true,
    phase: "None",
    platform: "ru",
    account: "Fixture Player",
    game: null,
  };
  ipc.invoke
    .mockResolvedValueOnce(fixture)
    .mockResolvedValueOnce({ configured: false, revision: 0 })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      ...fixture,
      phase: "InProgress",
      game: { ...demoMatch, id: "fixture-game" },
    });
  render(<App />);
  await act(async () => {});
  expect(
    screen.getByRole("heading", { name: "League of Legends подключён" }),
  ).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(
    screen.getByRole("heading", { level: 1, name: "Аналитика матча" }),
  ).toBeVisible();
  expect(
    screen.getByText("Добавьте ключ Riot API в настройках."),
  ).toBeVisible();
  expect(
    screen.queryByText("Демонстрационный матч", { exact: false }),
  ).toBeNull();
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
});

test("opens champion select and carries a chosen enemy into that match", async () => {
  vi.useFakeTimers();
  const fixture = {
    connected: true,
    platform: "ru",
    account: "Fixture Player",
    draftContext: 17,
  };
  ipc.invoke
    .mockResolvedValueOnce({
      ...fixture,
      phase: "ChampSelect",
      draft: demoDraft,
      game: null,
    })
    .mockResolvedValueOnce({ configured: false, revision: 0 })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      ...fixture,
      phase: "InProgress",
      game: { ...demoMatch, id: "fixture-game" },
    });
  render(<App />);
  await act(async () => {});
  expect(
    screen.getByRole("heading", { level: 1, name: "Драфт" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Топ" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "Ли Син" }));
  expect(screen.getByRole("heading", { name: "Поппи" })).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(900));
  expect(
    screen.getByRole("heading", { level: 1, name: "Аналитика матча" }),
  ).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Соперник" })).toHaveValue(
    demoMatch.players.find((player) => player.champion === "LeeSin")?.slot,
  );
});
