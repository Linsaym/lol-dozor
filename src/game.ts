import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

export type Issue =
  | "missingKey"
  | "invalidKey"
  | "rateLimited"
  | "unavailable"
  | "notFound"
  | "unsupportedRegion"
  | "storage"
  | "keyChanged";

export interface Player {
  slot: string;
  team: number;
  championId: number;
  champion: string;
  gameName: string;
  tagLine: string;
  role: string;
  isMe: boolean;
}

export interface Match {
  id: string;
  queue: string;
  queueId?: number | null;
  map: string;
  scoutingReady: boolean;
  players: Player[];
}

export interface PlayerPerformance {
  kda: { kills: number; deaths: number; assists: number } | null;
  cs: number | null;
  items: number[];
}

export interface PostGame {
  participants?: MatchParticipant[];
  teams?: AccountMatch["teams"];
  startedAt?: number | null;
  queueId?: number | null;
  gameId: number;
  championId: number | null;
  durationSeconds: number | null;
  win: boolean | null;
  invalid: boolean;
  performance: PlayerPerformance;
  gold: number | null;
  damage: number | null;
  lpDelta: number | null;
}

export interface Snapshot {
  phase: string;
  connected: boolean;
  platform: string;
  account: string;
  accountIdentity?: AccountIdentity | null;
  game: Match | null;
  draft?: DraftState | null;
  draftContext?: number | null;
  postGame?: PostGame | null;
}

export interface DraftState {
  role: string;
  myChampion: number | null;
  banComplete: boolean;
  locked: boolean;
  allies: { champion: number; role: string; locked: boolean }[];
  enemies: number[];
  banned: number[];
  pickable: number[] | null;
  duplicatePicks: boolean;
  runes?: { name: string; styles: string[]; perks: string[] } | null;
}

export interface Rank {
  tier: string;
  division: string;
  lp: number;
  wins: number;
  losses: number;
}

export interface Recent {
  win: boolean;
  kills: number;
  deaths: number;
  assists: number;
  champion: string;
  championId?: number;
  role: string;
  laneOpponent: string;
  laneOpponentId?: number | null;
  items: number[];
  patch: string;
}

export interface ScoutRank {
  rank: Rank | null;
  issue?: Issue | null;
}

export interface ScoutHistory {
  matches: ScoutMatch[];
  mastery?: { championId: number; level: number; points: number }[];
  issue?: Issue | null;
  more?: boolean;
}

export interface ScoutMatch extends Recent {
  id: string;
  teamId?: number;
  goldDiff?: number;
  visionDiff?: number;
  damageShare?: number;
  startedAt?: number | null;
  durationSeconds?: number | null;
  soloKills?: number;
  laneAdvantage?: boolean;
  accountLevel?: number;
  teamKills?: number | null;
  visionScore?: number;
  aheadOfOpponent?: boolean;
}

export function scoutQueue(queueId?: number | null) {
  return queueId === 440 ? "Flex" : "Solo/Duo";
}

export interface AccountIdentity {
  platform: string;
  gameName: string;
  tagLine: string;
}

export function sameAccount(
  first?: AccountIdentity | null,
  second?: AccountIdentity | null,
) {
  return Boolean(
    first &&
    second &&
    first.platform === second.platform &&
    first.gameName.toLowerCase() === second.gameName.toLowerCase() &&
    first.tagLine.toLowerCase() === second.tagLine.toLowerCase(),
  );
}

export interface MatchParticipant {
  isMe: boolean;
  name: string;
  teamId: number | null;
  champion: string;
  championId: number;
  level: number | null;
  win: boolean | null;
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  damage: number | null;
  damageTaken: number | null;
  gold: number | null;
  visionScore: number | null;
  cs: number | null;
  items: number[];
  trinket: number | null;
}

export interface AccountMatch extends Recent {
  rankRequest?: number;
  id: string;
  startedAt: number | null;
  durationSeconds: number | null;
  queueId: number;
  trinket: number | null;
  cs: number | null;
  teamKills: number | null;
  participants?: MatchParticipant[];
  teams?: {
    teamId: number;
    kills: number | null;
    gold: number | null;
    towers: number | null;
    dragons: number | null;
    barons: number | null;
  }[];
}

export interface AccountProfile {
  solo: Rank | null;
  flex: Rank | null;
  rankIssue: Issue | null;
  history: {
    matches: AccountMatch[];
    issue: Issue | null;
  };
}

export interface KeyStatus {
  configured: boolean;
  revision: number;
  issue?: Issue | null;
}

export interface PreparationSettings {
  autoAccept: boolean;
  picks: readonly (number | null)[];
  bans: readonly (number | null)[];
  diagnostics?: boolean;
}

export const issueText: Record<Issue, string> = {
  missingKey: "Добавьте ключ Riot API в настройках.",
  invalidKey:
    "Ключ Riot API недействителен или истёк. Замените его в настройках.",
  rateLimited: "Riot API ограничил запросы. Повторите попытку позже.",
  unavailable:
    "Не удалось получить ответ. Проверьте подключение и попробуйте снова.",
  notFound: "В Riot API нет доступных данных об игроке или игре.",
  unsupportedRegion: "Не удалось определить регион Riot для статистики.",
  storage: "Windows не смогла прочитать или сохранить защищённый ключ.",
  keyChanged: "Ключ изменился. Обновите статистику.",
};

export function errorText(error: unknown) {
  return typeof error === "string" &&
    Object.prototype.hasOwnProperty.call(issueText, error)
    ? issueText[error as Issue]
    : issueText.unavailable;
}

export const desktop = isTauri();
export const getSnapshot = () => invoke<Snapshot>("client_snapshot");
export const setPreparation = (settings: PreparationSettings) =>
  invoke<void>("set_preparation", { settings });
export const showPreparationLog = () => invoke<void>("show_preparation_log");
export const getKeyStatus = () => invoke<KeyStatus>("key_status");
export const saveKey = (key: string) => invoke<KeyStatus>("save_key", { key });
export const checkKey = () => invoke<KeyStatus>("check_key");
export function getScoutRanks(
  gameId: string,
  revision: number,
  onRank: (row: [string, ScoutRank]) => void,
) {
  const progress = new Channel<[string, ScoutRank]>();
  progress.onmessage = onRank;
  return invoke<Record<string, ScoutRank>>("scout_ranks", {
    gameId,
    revision,
    progress,
  });
}
export interface OpScore {
  champion: number;
  team: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  rank: number;
}
export interface ScoreGame {
  duration?: number | null;
  id: string;
  createdAt: string;
  personal: OpScore | null;
}
export const getScoreHistory = (account: AccountIdentity, latest = false) =>
  invoke<ScoreGame[]>("opgg_score_history", { account, latest });
export const getOpScores = (platform: string, game: ScoreGame) =>
  invoke<OpScore[]>("opgg_scores", {
    platform,
    gameId: game.id,
    createdAt: game.createdAt,
  });
export const getMatchRanks = (requestId: number) =>
  invoke<Record<number, Rank | null>>("match_ranks", { requestId });
export const getPostDetails = (gameId: number) =>
  invoke<AccountMatch>("post_game_details", { gameId });
export const getOpggRank = (gameId: string, slot: string) =>
  invoke<Rank | null>("opgg_rank", { gameId, slot });
export const getScoutHistory = (
  gameId: string,
  slot: string,
  revision: number,
  full: boolean,
) => invoke<ScoutHistory>("player_stats", { gameId, slot, revision, full });
type ProfileListener = (profile: AccountProfile) => void;
const profiles = new Map<
  string,
  { listeners: Set<ProfileListener>; request: Promise<AccountProfile> }
>();
export function getAccountProfile(
  identity: AccountIdentity,
  revision: number,
  onPreview: ProfileListener,
  lastGameId?: number,
) {
  const key = JSON.stringify([identity, revision, lastGameId]);
  const pending = profiles.get(key);
  if (pending) {
    pending.listeners.add(onPreview);
    return pending.request;
  }
  const listeners = new Set([onPreview]);
  const progress = new Channel<AccountProfile>();
  progress.onmessage = (profile) =>
    listeners.forEach((listener) => listener(profile));
  const request = invoke<AccountProfile>("account_profile", {
    ...identity,
    revision,
    progress,
  }).finally(() => {
    profiles.delete(key);
    listeners.clear();
  });
  profiles.set(key, { listeners, request });
  return request;
}

let collection:
  { key: string; until: number; request: Promise<number[]> } | undefined;
export function getOwnedChampions(account: AccountIdentity) {
  const key = JSON.stringify(account);
  if (collection?.key === key && collection.until > Date.now())
    return collection.request;
  const request = invoke<number[]>("owned_champions", { account }).catch(
    (error: unknown) => {
      if (collection?.request === request) collection = undefined;
      throw error;
    },
  );
  collection = { key, until: Date.now() + 300000, request };
  return request;
}

const graphRegions = new Map(
  Object.entries({
    ru: "ru",
    euw1: "euw",
    eun1: "eune",
    na1: "na",
    kr: "kr",
    jp1: "jp",
    br1: "br",
    la1: "lan",
    la2: "las",
    oc1: "oce",
    tr1: "tr",
    me1: "me",
    ph2: "sg",
    sg2: "sg",
    th2: "sg",
    tw2: "tw",
    vn2: "vn",
  }),
);

export const accountPlatforms = [...graphRegions]
  .filter(([platform]) => platform !== "ph2" && platform !== "th2")
  .map(([platform, region]) => ({
    platform,
    label: platform === "sg2" ? "SEA" : region.toUpperCase(),
  }));

function riotIdPath(gameName: string, tagLine: string) {
  if (!gameName.trim() || !tagLine.trim()) return null;
  const segment = (value: string) =>
    encodeURIComponent(value.trim()).replace(/%20/g, "+").replace(/-/g, "%2D");
  return `${segment(gameName)}-${segment(tagLine)}`;
}

export function profileUrl(
  platform: string,
  gameName: string,
  tagLine: string,
  period: "last-30-days" | "overview" = "last-30-days",
) {
  const region = graphRegions.get(platform);
  const id = riotIdPath(gameName, tagLine);
  if (!region || !id) return null;
  const path = `https://www.leagueofgraphs.com/ru/summoner/${region}/${id}`;
  return period === "overview" ? path : `${path}/${period}`;
}

export function porofessorUrl({
  platform,
  gameName,
  tagLine,
}: AccountIdentity) {
  const region = graphRegions.get(platform);
  const id = riotIdPath(gameName, tagLine);
  return region && id ? `https://porofessor.gg/ru/live/${region}/${id}` : null;
}

export function youtubeUrl(ours: string, opponent: string) {
  return `https://www.youtube.com/results?${new URLSearchParams({
    search_query: `${ours} vs ${opponent}`,
  })}`;
}

export function openReference(url: string) {
  return invoke<void>("open_reference", { url });
}

export const roles = {
  TOP: "Топ",
  JUNGLE: "Лес",
  MIDDLE: "Мид",
  BOTTOM: "Бот",
  UTILITY: "Поддержка",
};

export type Position = keyof typeof roles;

export function normalizeRole(role: string): Position | "" {
  const upper = role.toUpperCase();
  if (upper === "MID") return "MIDDLE";
  if (upper === "BOT" || upper === "ADC") return "BOTTOM";
  if (upper === "SUPPORT" || upper === "SUP") return "UTILITY";
  return Object.prototype.hasOwnProperty.call(roles, upper)
    ? (upper as Position)
    : "";
}

export const tiers: Record<string, string> = {
  IRON: "Железо",
  BRONZE: "Бронза",
  SILVER: "Серебро",
  GOLD: "Золото",
  PLATINUM: "Платина",
  EMERALD: "Изумруд",
  DIAMOND: "Алмаз",
  MASTER: "Мастер",
  GRANDMASTER: "Грандмастер",
  CHALLENGER: "Претендент",
};

export function percentage(wins: number, total: number) {
  return total ? `${Math.round((wins / total) * 100)}%` : "—";
}

export interface MonthHistory {
  complete: boolean;
  games: Record<
    string,
    { startedAt: number; championId: number; win: boolean }
  >;
}
export function monthHistory(
  account: AccountIdentity,
  revision: number,
  onPreview: (history: MonthHistory) => void,
) {
  const progress = new Channel<MonthHistory>();
  progress.onmessage = onPreview;
  return invoke<MonthHistory>("month_history", { account, revision, progress });
}
