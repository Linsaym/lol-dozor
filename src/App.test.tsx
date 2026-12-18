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
import { demoCatalog } from "./catalog";
import { demoDraft, demoMatch, demoStats } from "./demo";
import Draft from "./Draft";
import { profileUrl } from "./game";

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: ipc.invoke,
}));

if (!HTMLDialogElement.prototype.showModal) {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
}

beforeEach(() => {
  localStorage.clear();
  ipc.invoke.mockReset();
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "set_preparation") return;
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

test("scouts both teams automatically and opens the optional matchup offline", async () => {
  localStorage.setItem("dozor.opggRanks", "true");
  localStorage.setItem("dozor.demo", "true");
  render(<App />);
  expect(
    screen.getByRole("heading", { level: 1, name: "Текущий матч" }),
  ).toBeVisible();
  expect(
    screen.getByText("Демонстрационный матч", { exact: false }),
  ).toBeVisible();
  const enemies = within(screen.getByRole("list", { name: "Соперники" }));
  expect(enemies.getAllByRole("listitem")).toHaveLength(5);
  const allies = within(screen.getByRole("list", { name: "Союзники" }));
  expect(allies.getAllByRole("listitem")).toHaveLength(5);
  expect(allies.getByText("Iron Warden")).toBeVisible();
  expect(allies.getByText("Вы")).toBeVisible();
  expect(allies.getByText("Хороший обзор")).toBeVisible();
  expect(allies.getByText("Часто умирает")).toBeVisible();
  expect(allies.getByText("Непривычная роль")).toBeVisible();
  expect(screen.queryByText("Нет признаков смурфа")).toBeNull();
  const top = within(enemies.getAllByRole("listitem")[0]);
  expect(top.getByText("Алмаз II")).toBeVisible();
  expect(top.getByText("74%")).toBeVisible();
  expect(top.getByText("Возможный смурф")).toBeVisible();
  expect(top.getByText("Разница золота")).toHaveTextContent("+1 255");
  expect(top.getByLabelText("Ваш соперник на позиции")).toBeVisible();
  expect(top.getByText("Отличная форма")).toBeVisible();
  expect(top.getByTitle(/Возможная связка №1 с Blind Pulse/)).toHaveTextContent(
    "1",
  );
  expect(top.getByText("80%")).toBeVisible();
  expect(enemies.getAllByRole("listitem")[0]).toHaveClass(
    "scout-suspect",
    "scout-rival",
  );
  expect(enemies.getByText("0%").closest(".scout-pick")).toHaveClass(
    "small-sample",
  );
  expect(allies.getByText("Поддержка 90%")).toBeVisible();
  const comparison = within(screen.getByLabelText("Сравнение команд"));
  expect(comparison.getByText("56%")).toBeVisible();
  expect(comparison.getByText("62%")).toBeVisible();
  expect(
    top.getByRole("group", { name: /^Последние игры/ }).querySelectorAll("img"),
  ).toHaveLength(10);
  expect(top.getByLabelText("Мастерство 12")).toBeVisible();
  expect(top.getByText("Мейнер")).toBeVisible();
  expect(top.getByText("Высокий винрейт")).toBeVisible();
  expect(top.getByTitle(/Средние убийства/)).toHaveTextContent(
    "5.1 / 3.9 / 6.9",
  );
  expect(top.getByText(/7 В \/ 1 П/)).toBeVisible();
  expect(
    top.getByRole("group", { name: /^Последние игры/ }).children,
  ).toHaveLength(10);
  expect(ipc.invoke).not.toHaveBeenCalledWith("scout_ranks", expect.anything());
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
  fireEvent.click(screen.getByText("Способности и матчап на линии"));
  const matchup = await screen.findByRole("link", {
    name: "МАТЧАП НА YOUTUBE",
  });
  expect(matchup).toHaveAttribute(
    "href",
    expect.stringContaining("Aatrox+vs+Renekton"),
  );
  const guide = within(screen.getByRole("region", { name: "Матчап OP.GG" }));
  expect(
    guide.getByText("Против состава соперников · подбор Dozor"),
  ).toBeVisible();
  expect(guide.getByText("Черная секира")).toBeVisible();
  expect(guide.getByAltText("Бронированные сапоги")).toHaveAttribute(
    "src",
    "/demo/3047.png",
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
  expect(screen.queryByRole("region", { name: "Матчап OP.GG" })).toBeNull();
  expect(ipc.invoke.mock.calls.some(([cmd]) => cmd.startsWith("opgg_"))).toBe(
    false,
  );
  expect(
    screen.getByRole("link", { name: "Copper Fang#RU1 · LeagueOfGraphs" }),
  ).toHaveAttribute(
    "href",
    "https://www.leagueofgraphs.com/ru/summoner/ru/Copper+Fang-RU1/last-30-days",
  );
});

function opggFixture() {
  const [me, hidden, , , , opponent, , other] = demoMatch.players;
  return {
    connected: true,
    phase: "InProgress",
    platform: "ru",
    account: me.gameName,
    game: {
      ...demoMatch,
      id: "opgg-game",
      players: [me, { ...hidden, gameName: "", tagLine: "" }, opponent, other],
    },
  };
}

test("sends only visible slots for OP.GG ranks after opt-in and keeps partial results on throttling", async () => {
  const fixture = opggFixture();
  ipc.invoke.mockImplementation(async (command: string, args) => {
    if (command === "client_snapshot") return fixture;
    if (command === "set_preparation") return;
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "opgg_rank") {
      if (args.slot === "demo-7") throw "rateLimited";
      return demoStats[args.slot].rank;
    }
    throw new Error(command);
  });
  render(<App />);
  const enable = await screen.findByRole("button", {
    name: "Включить ранги OP.GG",
  });
  expect(ipc.invoke).not.toHaveBeenCalledWith("opgg_rank", expect.anything());
  fireEvent.click(enable);
  expect(await screen.findByText(/OP.GG ограничил запросы/)).toBeVisible();
  expect(localStorage.getItem("dozor.opggRanks")).toBe("true");
  expect(screen.getByText("74%")).toBeVisible();
  expect(
    ipc.invoke.mock.calls
      .filter(([cmd]) => cmd === "opgg_rank")
      .map(([, args]) => args),
  ).toEqual([
    { gameId: "opgg-game", slot: "demo-5" },
    { gameId: "opgg-game", slot: "demo-7" },
  ]);
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
});

test("falls back to OP.GG on an expired key, skips hidden profiles and handles unranked players", async () => {
  localStorage.setItem("dozor.opggRanks", "true");
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "client_snapshot") return opggFixture();
    if (command === "set_preparation") return;
    if (command === "key_status") return { configured: true, revision: 1 };
    if (command === "scout_ranks") return { "demo-0": { issue: "invalidKey" } };
    if (command === "opgg_rank") return null;
    throw new Error(command);
  });
  render(<App />);
  await act(async () => {});
  expect(screen.getAllByText("Без ранга")).toHaveLength(3);
  expect(screen.getByText("Профиль скрыт")).toBeVisible();
  expect(
    ipc.invoke.mock.calls.filter(([cmd]) => cmd === "opgg_rank"),
  ).toHaveLength(3);
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
});

test("loads a guide on expansion without sending identities and discards late results after switching opponents", async () => {
  let resolveFirst!: (value: unknown) => void;
  const first = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const data = {
    games: 100,
    wins: 52,
    lane: "Равны",
    solo: null,
    tip: "Second guide",
    core: [],
    runes: ["Завоеватель"],
    secondary: [],
    skills: ["Q", "W"],
    spells: ["Скачок"],
  };
  ipc.invoke.mockImplementation(async (command: string, args) => {
    if (command === "client_snapshot") return opggFixture();
    if (command === "set_preparation") return;
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "opgg_matchup")
      return args.query.opponent === "Renekton" ? first : data;
    throw new Error(command);
  });
  render(<App />);
  const toggle = await screen.findByText("Способности и матчап на линии");
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "opgg_matchup",
    expect.anything(),
  );
  fireEvent.click(toggle);
  expect(await screen.findByText("Загружаем матчап…")).toBeVisible();
  expect(ipc.invoke).toHaveBeenCalledWith("opgg_matchup", {
    query: {
      champion: "Aatrox",
      championId: 266,
      opponent: "Renekton",
      opponentId: 58,
      position: "top",
      patch: expect.any(String),
    },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Соперник" }), {
    target: { value: "demo-7" },
  });
  expect(await screen.findByText("Завоеватель")).toBeVisible();
  await act(async () => resolveFirst({ ...data, tip: "First guide" }));
  expect(screen.queryByText("First guide")).toBeNull();
  expect(screen.getByText("Second guide")).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("opgg_rank", expect.anything());
});

test("shows sortable demo tiers without draft navigation or OP.GG requests", async () => {
  localStorage.setItem("dozor.demo", "true");
  render(<App />);
  expect(screen.queryByRole("button", { name: "Драфт" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Мета" }));
  fireEvent.click(screen.getByRole("button", { name: "Бот" }));
  const table = within(screen.getByRole("table", { name: "Тир-лист · Бот" }));
  fireEvent.click(table.getByRole("button", { name: "Баны" }));
  expect(table.getAllByRole("row")[1]).toHaveTextContent("Джин");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Kai'Sa" },
  });
  expect(table.getAllByRole("row")).toHaveLength(2);
  expect(table.getAllByRole("row")[1]).toHaveTextContent("Кай");
  await act(async () => {});
  expect(ipc.invoke.mock.calls.some(([cmd]) => cmd.startsWith("opgg_"))).toBe(
    false,
  );
});

const emptyPreparation = {
  autoAccept: false,
  picks: [null, null, null],
  bans: [null, null, null],
};

test("enables, remembers and pauses match auto-accept in demo mode", async () => {
  const { unmount } = render(<App />);
  const toggle = () =>
    screen.getByRole("checkbox", { name: "Автопринятие матча" });
  await act(async () => {});
  expect(toggle()).toBeEnabled();
  expect(toggle()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });

  await act(async () => fireEvent.click(toggle()));
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...emptyPreparation, autoAccept: true },
  });
  expect(localStorage.getItem("dozor.autoAccept")).toBe("true");

  unmount();
  render(<App />);
  await act(async () => {});
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...emptyPreparation, autoAccept: true },
  });

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Демонстрация" })),
  );
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
  fireEvent.click(screen.getByRole("button", { name: "Обзор" }));
  expect(toggle()).toBeDisabled();

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Клиент League" })),
  );
  expect(toggle()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...emptyPreparation, autoAccept: true },
  });
  await act(async () => fireEvent.click(toggle()));
  expect(toggle()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
});

test("applies and remembers draft priorities independently of auto-accept", async () => {
  const { unmount } = render(<App />);
  const slots = [
    ["Основной чемпион", "Атрокс"],
    ["Запасной чемпион", "Ари"],
    ["Запасной чемпион 2", "Джинкс"],
    ["Основной бан", "Блицкранк"],
    ["Запасной бан", "Моргана"],
    ["Запасной бан 2", "Леона"],
  ] as const;
  const field = (label: string) =>
    screen.getByRole("button", { name: new RegExp(`^${label}:`) });
  const autoPick = () =>
    screen.getByRole("checkbox", { name: "Автовыбор чемпиона" });
  const autoBan = () =>
    screen.getByRole("checkbox", { name: "Автобан чемпиона" });
  const autoAccept = () =>
    screen.getByRole("checkbox", { name: "Автопринятие матча" });
  expect(autoPick()).not.toBeChecked();
  expect(autoBan()).not.toBeChecked();
  expect(autoAccept()).not.toBeChecked();
  for (const [label, name] of slots) {
    expect(field(label)).toBeEnabled();
    expect(field(label)).toHaveTextContent("Не выбрано");
    fireEvent.click(field(label));
    const picker = within(screen.getByRole("dialog", { name: label }));
    fireEvent.change(picker.getByRole("textbox", { name: "Поиск чемпиона" }), {
      target: { value: name },
    });
    await act(async () =>
      fireEvent.click(picker.getByRole("button", { name })),
    );
    expect(field(label)).toHaveTextContent(name);
    expect(field(label).querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining(".png"),
    );
  }
  const configured = {
    autoAccept: false,
    picks: [266, 103, 222],
    bans: [53, 25, 89],
  };
  const pickDisabled = { ...configured, picks: emptyPreparation.picks };
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
  await act(async () => fireEvent.click(autoBan()));
  expect(autoBan()).toBeChecked();
  expect(autoPick()).not.toBeChecked();
  expect(autoAccept()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: pickDisabled,
  });
  await act(async () => fireEvent.click(autoPick()));
  expect(autoPick()).toBeChecked();
  expect(autoAccept()).not.toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: configured,
  });

  unmount();
  render(<App />);
  await act(async () => {});
  expect(autoPick()).toBeChecked();
  expect(autoBan()).toBeChecked();
  for (const [label, name] of slots)
    expect(field(label)).toHaveTextContent(name);
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: configured,
  });

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Демонстрация" })),
  );
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
  fireEvent.click(screen.getByRole("button", { name: "Обзор" }));
  expect(autoPick()).toBeDisabled();
  expect(autoBan()).toBeDisabled();
  expect(field("Основной чемпион")).toBeDisabled();
  expect(field("Основной бан")).toHaveTextContent("Блицкранк");

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Клиент League" })),
  );
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: configured,
  });
  await act(async () => fireEvent.click(autoBan()));
  expect(autoBan()).not.toBeChecked();
  expect(autoPick()).toBeChecked();
  expect(field("Основной бан")).toHaveTextContent("Блицкранк");
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...configured, bans: emptyPreparation.bans },
  });
  await act(async () => fireEvent.click(autoBan()));
  await act(async () => fireEvent.click(autoAccept()));
  await act(async () => fireEvent.click(autoPick()));
  expect(autoPick()).not.toBeChecked();
  expect(autoAccept()).toBeChecked();
  expect(field("Основной чемпион")).toHaveTextContent("Атрокс");
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...pickDisabled, autoAccept: true },
  });
  await act(async () => fireEvent.click(autoAccept()));
  await act(async () => fireEvent.click(autoPick()));
  for (const [label] of slots.slice(0, 3)) {
    fireEvent.click(field(label));
    const picker = within(screen.getByRole("dialog", { name: label }));
    await act(async () =>
      fireEvent.click(picker.getByRole("button", { name: "Очистить поле" })),
    );
    expect(field(label)).toHaveTextContent("Не выбрано");
  }
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...configured, picks: emptyPreparation.picks },
  });
});

test("keeps existing draft priorities active until explicitly switched off", async () => {
  localStorage.setItem(
    "dozor.draftPriorities",
    JSON.stringify({ picks: [266, null, null], bans: [53, null, null] }),
  );
  const autoPick = () =>
    screen.getByRole("checkbox", { name: "Автовыбор чемпиона" });
  const autoBan = () =>
    screen.getByRole("checkbox", { name: "Автобан чемпиона" });
  const { unmount } = render(<App />);
  await act(async () => {});
  expect(autoPick()).toBeChecked();
  expect(autoBan()).toBeChecked();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: {
      ...emptyPreparation,
      picks: [266, null, null],
      bans: [53, null, null],
    },
  });
  await act(async () => fireEvent.click(autoPick()));
  await act(async () => fireEvent.click(autoBan()));
  unmount();
  render(<App />);
  await act(async () => {});
  expect(autoPick()).not.toBeChecked();
  expect(autoBan()).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "Основной чемпион: Атрокс" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Основной бан: Блицкранк" }),
  ).toBeVisible();
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
});

test("keeps the demo entry in the sidebar without a demo button on either page", async () => {
  render(<App />);
  await act(async () => {});
  const tryDemo = () =>
    screen.queryByRole("button", { name: "Попробовать демо" });
  expect(tryDemo()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Текущий матч" }));
  expect(
    screen.getByRole("heading", { name: "Ожидаем активный матч" }),
  ).toBeVisible();
  expect(tryDemo()).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Демонстрация" })),
  );
  expect(screen.getByRole("heading", { name: "Соперники" })).toBeVisible();
});

test("enables preparation diagnostics independently and remembers the preference", async () => {
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "show_preparation_log") throw "notFound";
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "set_preparation") return;
    if (command === "client_snapshot")
      return { connected: false, phase: "Disconnected", game: null };
    throw new Error(`Unexpected fixture command: ${command}`);
  });
  const { unmount } = render(<App />);
  const settings = () =>
    fireEvent.click(screen.getByRole("button", { name: "Настройки" }));
  const recording = () =>
    screen.getByRole("checkbox", { name: "Записывать журнал" });
  settings();
  expect(recording()).not.toBeChecked();
  await act(async () => fireEvent.click(recording()));
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: { ...emptyPreparation, diagnostics: true },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Показать файл журнала" }),
  );
  expect(await screen.findByText(/журнал появится/i)).toBeVisible();
  unmount();
  render(<App />);
  settings();
  expect(recording()).toBeChecked();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Демонстрация" })),
  );
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Клиент League" })),
  );
  settings();
  await act(async () => fireEvent.click(recording()));
  expect(ipc.invoke).toHaveBeenLastCalledWith("set_preparation", {
    settings: emptyPreparation,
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
    if (command === "set_preparation" || command === "open_reference") return;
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
              teams: [
                {
                  teamId: 100,
                  kills: 16,
                  gold: 45500,
                  towers: 3,
                  dragons: 1,
                  barons: 0,
                },
                {
                  teamId: 200,
                  kills: 25,
                  gold: 56700,
                  towers: 9,
                  dragons: 4,
                  barons: 2,
                },
              ],
              participants: [
                {
                  isMe: false,
                  name: "Rival#EUW",
                  teamId: 100,
                  champion: "Lux",
                  win: false,
                  kills: 4,
                  deaths: 7,
                  assists: 3,
                  damage: 12000,
                  damageTaken: null,
                  gold: 9000,
                  visionScore: 0,
                  cs: 125,
                  items: [3157],
                  trinket: null,
                },
                {
                  isMe: true,
                  name: "Тестовый Игрок#TEST",
                  teamId: 200,
                  champion: "Ahri",
                  win: true,
                  level: 17,
                  kills: 8,
                  deaths: 2,
                  assists: 11,
                  damage: 24000,
                  damageTaken: 18500,
                  gold: 13700,
                  visionScore: 32,
                  cs: 196,
                  items: [3089],
                  trinket: 3364,
                },
              ],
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
  vi.stubGlobal("scrollY", 345);
  fireEvent.click(win.getByText("196 CS"));
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  expect(
    screen.queryByRole("heading", { name: "История игр" }),
  ).not.toBeInTheDocument();
  const back = screen.getByRole("button", { name: "Назад к истории" });
  expect(back).toHaveFocus();
  const summary = within(screen.getByRole("region", { name: "Сводка команд" }));
  expect(summary.getByText("56 700")).toBeVisible();
  expect(summary.getAllByText("Бароны")).toHaveLength(2);
  const [ours, theirs] = screen
    .getAllByRole("table")
    .map((table) => within(table));
  expect(ours.getByText("Тестовый Игрок#TEST")).toBeVisible();
  expect(ours.getByText("24 000")).toBeVisible();
  expect(ours.getByText("18 500")).toBeVisible();
  expect(ours.getByText("13 700")).toBeVisible();
  expect(ours.getByText("32")).toBeVisible();
  expect(theirs.getByText("Rival#EUW")).toBeVisible();
  expect(theirs.getByText("12 000")).toBeVisible();
  expect(theirs.getByText("—")).toBeVisible();
  expect(theirs.getByText("0")).toBeVisible();
  expect(theirs.getByRole("img").getAttribute("src")).toContain(
    "/16.23.1/img/item/3157.png",
  );
  fireEvent.click(screen.getByRole("button", { name: "Графики" }));
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  const chart = within(
    screen.getByRole("region", { name: "Сравнение игроков" }),
  );
  expect(chart.getAllByRole("listitem")[0]).toHaveTextContent("24 000");
  fireEvent.click(chart.getByRole("button", { name: "Полученный урон" }));
  expect(chart.getAllByRole("listitem")[1]).toHaveTextContent("—");
  fireEvent.click(chart.getByRole("button", { name: "Фарм" }));
  expect(chart.getAllByRole("listitem")[0]).toHaveTextContent("196");
  fireEvent.click(screen.getByRole("button", { name: "Таблица" }));
  expect(screen.getAllByRole("table")).toHaveLength(2);
  fireEvent.click(back);
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 345);
  expect(screen.getByText("196 CS").closest("button")).toHaveFocus();
  fireEvent.click(screen.getByText("0 CS"));
  expect(screen.getByText("Подробная статистика недоступна.")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "Назад к истории" }), {
    key: "Escape",
  });
  expect(screen.getByText("0 CS").closest("button")).toHaveFocus();
  expect(
    ipc.invoke.mock.calls.filter(([cmd]) => cmd === "account_profile"),
  ).toHaveLength(1);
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

test("opens a detected match and uses the saved account for Porofessor without a Riot API key", async () => {
  vi.useFakeTimers();
  localStorage.setItem(
    "dozor.account",
    JSON.stringify({
      platform: "eun1",
      gameName: "Fixture Player",
      tagLine: "SAMPLE",
    }),
  );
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
    screen.getByRole("heading", { level: 1, name: "Текущий матч" }),
  ).toBeVisible();
  expect(
    screen.getByText("Добавьте ключ Riot API в настройках."),
  ).toBeVisible();
  expect(screen.getByText("Copper Fang")).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("scout_ranks", expect.anything());
  expect(
    screen.queryByText("Демонстрационный матч", { exact: false }),
  ).toBeNull();
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
  const link = screen.getByRole("link", { name: "Открыть в Porofessor" });
  const expected = "https://porofessor.gg/ru/live/eune/Fixture+Player-SAMPLE";
  expect(link).toHaveAttribute("href", expected);
  ipc.invoke.mockResolvedValueOnce(undefined);
  await act(async () => fireEvent.click(link));
  expect(ipc.invoke).toHaveBeenCalledWith("open_reference", { url: expected });
});

test("automatically scouts visible players in two passes and skips hidden players", async () => {
  vi.useFakeTimers();
  const [me, ally, , , , opponent, hidden] = demoMatch.players;
  const stats = demoStats[opponent.slot];
  const snapshot = {
    connected: true,
    phase: "InProgress",
    platform: "ru",
    account: me.gameName,
    game: {
      ...demoMatch,
      id: "fixture-game",
      queueId: 440,
      queue: "Ранговая · Flex",
      players: [
        me,
        ally,
        {
          ...opponent,
          live: {
            kda: { kills: 7, deaths: 1, assists: 2 },
            cs: 53,
            items: [1083],
          },
        },
        { ...hidden, gameName: "", tagLine: "" },
      ],
    },
  };
  const requests = (name: string) =>
    ipc.invoke.mock.calls.filter(([cmd]) => cmd === name);
  ipc.invoke.mockImplementation(async (command: string, args) => {
    if (command === "key_status") return { configured: true, revision: 1 };
    if (command === "set_preparation") return;
    if (command === "client_snapshot") return snapshot;
    if (command === "scout_ranks")
      return Object.fromEntries(
        [me, ally, opponent].map((p) => [
          p.slot,
          { rank: demoStats[p.slot].rank },
        ]),
      );
    if (command === "player_stats") {
      const current = demoStats[args.slot];
      const matches =
        args.slot === opponent.slot
          ? stats.matches
          : current.matches.slice(0, 3);
      return {
        matches: matches.slice(0, args.full ? 10 : 5),
        mastery: args.full ? undefined : current.mastery,
        more: !args.full && matches.length > 5,
      };
    }
    throw new Error(`Unexpected fixture command: ${command}`);
  });
  render(<App />);
  await act(async () => {});
  expect(screen.getByText("74%")).toBeVisible();
  expect(screen.queryByText("7 / 1 / 2")).toBeNull();
  expect(screen.queryByText(/53 CS/)).toBeNull();
  expect(screen.queryByRole("group", { name: "Предметы" })).toBeNull();
  expect(screen.getByText(ally.gameName)).toBeVisible();
  expect(screen.getByText("Игрок скрыт")).toBeVisible();
  expect(screen.getByLabelText("Мастерство 12")).toBeVisible();
  expect(screen.getByText("Возможный смурф")).toBeVisible();
  expect(screen.queryByText("Смурф? Мало данных")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(requests("scout_ranks")).toHaveLength(1);
  expect(
    requests("player_stats").map(([, args]) => [args.slot, args.full]),
  ).toEqual([
    [opponent.slot, false],
    [me.slot, false],
    [ally.slot, false],
    [opponent.slot, true],
  ]);
});

test("keeps the first five games visible while waiting and after a failed second pass", async () => {
  localStorage.setItem("dozor.opggRanks", "true");
  vi.useFakeTimers();
  const [me] = demoMatch.players;
  const stats = demoStats[me.slot];
  let finishSecond!: (data: unknown) => void;
  const second = new Promise((resolve) => {
    finishSecond = resolve;
  });
  ipc.invoke.mockImplementation(async (command: string, args) => {
    if (command === "key_status") return { configured: true, revision: 1 };
    if (command === "set_preparation") return;
    if (command === "client_snapshot")
      return {
        connected: true,
        phase: "InProgress",
        platform: "ru",
        account: me.gameName,
        game: { ...demoMatch, id: "fixture-game", players: [me] },
      };
    if (command === "scout_ranks") return { [me.slot]: { rank: stats.rank } };
    if (command === "player_stats")
      return args.full
        ? second
        : {
            matches: stats.matches.slice(0, 5),
            mastery: stats.mastery,
            more: true,
          };
    throw new Error(`Unexpected fixture command: ${command}`);
  });
  render(<App />);
  await act(async () => {});
  const results = () => screen.getByRole("group", { name: /^Последние игры/ });
  expect(results().children).toHaveLength(5);
  expect(screen.getByText(/Дополняем историю/)).toBeVisible();
  await act(async () => finishSecond({ matches: [], issue: "unavailable" }));
  expect(results().children).toHaveLength(5);
  expect(screen.getByText("Часть игр недоступна")).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("opgg_rank", expect.anything());
  expect(screen.getByLabelText("Мастерство 18")).toBeVisible();
});

test("keeps the overview during champion select and opens the active match", async () => {
  vi.useFakeTimers();
  const fixture = {
    connected: true,
    platform: "ru",
    account: "Fixture Player",
    draftContext: 17,
  };
  let step = 0;
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "client_snapshot") {
      step++;
      if (step === 1) return { ...fixture, phase: "Lobby", game: null };
      if (step === 2)
        return {
          ...fixture,
          phase: "ChampSelect",
          draft: demoDraft,
          game: null,
        };
      return {
        ...fixture,
        phase: "InProgress",
        game: { ...demoMatch, id: "fixture-game" },
      };
    }
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "set_preparation") return;
    throw new Error(command);
  });
  render(<App />);
  await act(async () => {});
  const overview = screen.getByRole("heading", { level: 1, name: "LoL Dozor" });
  expect(overview).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(screen.getByText("Выбор чемпионов", { exact: true })).toBeVisible();
  expect(overview).toBeVisible();
  expect(screen.queryByRole("button", { name: "Драфт" })).toBeNull();
  expect(ipc.invoke).not.toHaveBeenCalledWith("opgg_draft", expect.anything());
  await act(async () => vi.advanceTimersByTimeAsync(900));
  expect(
    screen.getByRole("heading", { level: 1, name: "Текущий матч" }),
  ).toBeVisible();
});

test("uses the connected account without a key and can save the Riot ID for later", async () => {
  const account = {
    gameName: "Local Fixture",
    tagLine: "TEST",
    platform: "ru",
  };
  ipc.invoke.mockImplementation(async (command: string) => {
    if (command === "client_snapshot")
      return {
        connected: true,
        phase: "Lobby",
        platform: "ru",
        account: account.gameName,
        accountIdentity: account,
        game: null,
      };
    if (command === "key_status") return { configured: false, revision: 0 };
    if (command === "set_preparation") return;
    if (command === "account_profile")
      return {
        solo: demoStats[demoMatch.players[0].slot].rank,
        flex: null,
        rankIssue: null,
        history: { matches: [], issue: null },
      };
    throw new Error(`Unexpected fixture command: ${command}`);
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Аккаунт" }));
  expect(await screen.findByText(account.gameName)).toBeVisible();
  expect(
    await screen.findByRole("heading", { name: "История игр" }),
  ).toBeVisible();
  expect(ipc.invoke).toHaveBeenCalledWith("account_profile", {
    ...account,
    revision: 0,
  });
  expect(localStorage.getItem("dozor.account")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Изменить аккаунт" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Использовать текущий аккаунт" }),
  );
  expect(screen.getByRole("textbox", { name: "Riot ID" })).toHaveValue(
    "Local Fixture#TEST",
  );
  expect(JSON.parse(localStorage.getItem("dozor.account") ?? "null")).toEqual(
    account,
  );
});

test("filters planner recommendations by the connected player's collection", async () => {
  const account = {
    gameName: "Local Fixture",
    tagLine: "TEST",
    platform: "ru",
  };
  ipc.invoke.mockResolvedValueOnce([]);
  render(
    <Draft
      catalog={demoCatalog}
      active={false}
      demo={false}
      plannerAccount={account}
      selection={{ role: "TOP", opponent: 64, ally: null }}
      onChange={() => undefined}
    />,
  );
  const filter = await screen.findByRole("checkbox", {
    name: "Только чемпионы из коллекции",
  });
  expect(screen.getByRole("heading", { name: "Поппи" })).toBeVisible();
  fireEvent.click(filter);
  expect(screen.queryByRole("heading", { name: "Поппи" })).toBeNull();
  expect(ipc.invoke).toHaveBeenCalledWith("owned_champions", { account });
});

test("replaces the live view with the local result and LP for the finished match", async () => {
  vi.useFakeTimers();
  const lobby = {
    connected: true,
    phase: "WaitingForStats",
    platform: "ru",
    account: "",
    game: null,
  };
  ipc.invoke
    .mockResolvedValueOnce(lobby)
    .mockResolvedValueOnce({ configured: false, revision: 0 })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      ...lobby,
      phase: "EndOfGame",
      postGame: {
        gameId: 42,
        championId: 266,
        durationSeconds: 1805,
        win: true,
        invalid: false,
        performance: {
          kda: { kills: 12, deaths: 3, assists: 5 },
          cs: 187,
          items: [],
        },
        lpDelta: 23,
      },
    });
  render(<App />);
  await act(async () => {});
  expect(
    screen.getByRole("heading", { level: 1, name: "Итоги матча" }),
  ).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Ждём послематчевую статистику",
  );
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(screen.getByRole("heading", { name: "Победа" })).toBeVisible();
  expect(screen.getByText("12 / 3 / 5")).toBeVisible();
  expect(screen.getByText("+23 LP")).toBeVisible();
  expect(screen.getByText("30:05")).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith(
    "player_stats",
    expect.anything(),
  );
});
