import type {
  DraftState,
  Match,
  Player,
  ScoutMatch,
  ScoutRank,
  ScoutHistory,
} from "./game";
import { demoCatalog } from "./catalog";

function demoBuild(ids: number[], play: number, win: number) {
  return { ids, ids_names: ids.map((id) => demoCatalog.items[id]), play, win };
}

export const demoGuide = {
  alternatives: [demoBuild([3026], 180, 98), demoBuild([3071], 210, 110)],
  games: 2400,
  wins: 1224,
  lane: "Ренектон",
  solo: "Ренектон",
  tip: null,
  starter: null,
  boots: demoBuild([3047], 1430, 734),
  core: [
    demoBuild([6692, 6610, 3053], 530, 284),
    demoBuild([6692, 3071, 6333], 280, 145),
  ],
  spells: ["Скачок", "Телепорт"],
  runes: ["Завоеватель", "Триумф", "Легенда: ускорение", "Последний рубеж"],
  secondary: ["Костяная пластина", "Оживление"],
  skills: "QEWQQRQEQEREEWW".split(""),
};

const lineup = [
  [100, "Aatrox", "Iron Warden", "TOP", "DIAMOND", "II", 57, 218, 5.4],
  [100, "Viego", "Ghost Circuit", "JUNGLE", "DIAMOND", "III", 54, 184, 4.3],
  [100, "Ahri", "Neon Fox", "MIDDLE", "EMERALD", "I", 55, 156, 3.7],
  [100, "Kaisa", "Void Signal", "BOTTOM", "DIAMOND", "IV", 52, 243, 3.1],
  [100, "Nautilus", "Anchor Point", "UTILITY", "EMERALD", "I", 53, 131, 3.9],
  [200, "Renekton", "Copper Fang", "TOP", "DIAMOND", "II", 74, 42, 3.2],
  [200, "LeeSin", "Blind Pulse", "JUNGLE", "DIAMOND", "III", 51, 170, 3.5],
  [200, "Syndra", "Null Sphere", "MIDDLE", "DIAMOND", "IV", 53, 142, 3.1],
  [200, "Jinx", "Static Bloom", "BOTTOM", "EMERALD", "I", 54, 161, 3.7],
  [200, "Thresh", "Chain Relay", "UTILITY", "EMERALD", "II", 50, 124, 2.7],
] as const;

const records = [
  "1101100101",
  "1010100010",
  "0110011010",
  "1011110111",
  "1100100110",
  "1101110111",
  "0101101100",
  "1001011011",
  "1110101011",
  "0011011010",
];
const patch = demoCatalog.patch.split(".").slice(0, 2).join(".");
const masteryLevels = [18, 3, 5, 9, 7, 12, 6, 8, 24, 2];

export const demoMatch: Match = {
  id: "demo",
  queueId: 420,
  scoutingReady: true,
  queue: "Ранговая · Solo/Duo",
  map: "Ущелье призывателей",
  players: lineup.map(([team, champion, gameName, role], index): Player => ({
    slot: `demo-${index}`,
    team,
    championId: demoCatalog.champions.find((data) => data.id === champion)!.key,
    champion,
    gameName,
    tagLine: "RU1",
    role,
    isMe: index === 0,
  })),
};

export const demoDraft: DraftState = {
  role: "TOP",
  myChampion: null,
  banComplete: false,
  locked: false,
  allies: demoMatch.players
    .filter((player) => player.team === 100 && !player.isMe)
    .map(({ championId, role }) => ({
      champion: championId,
      role,
      locked: true,
    })),
  enemies: demoMatch.players
    .filter((player) => player.team === 200)
    .slice(0, 2)
    .map((player) => player.championId),
  banned: [122, 24],
  pickable: null,
  duplicatePicks: false,
};

export const demoStats = Object.fromEntries(
  lineup.map(
    (
      [, champion, , role, tier, division, rate, games, kda],
      index,
    ): [string, ScoutRank & ScoutHistory] => {
      const wins = Math.round((rate / 100) * games);
      return [
        `demo-${index}`,
        {
          mastery: [
            {
              championId: demoMatch.players[index].championId,
              level: masteryLevels[index],
              points: masteryLevels[index] * 8500 - 7500,
            },
            {
              championId: demoMatch.players[(index + 5) % 10].championId,
              level: 8,
              points: 61000,
            },
          ],
          rank: {
            tier,
            division,
            wins,
            losses: games - wins,
            lp: [68, 42, 19, 76, 55][index % 5],
          },
          matches: [...records[index]].map((result, game): ScoutMatch => ({
            id:
              (index === 5 || index === 6) && [1, 2, 3, 4, 7].includes(game)
                ? `duo-top-${game}`
                : (index === 8 || index === 9) &&
                    [2, 3, 4, 5, 6, 7].includes(game) &&
                    records[8][game] === records[9][game]
                  ? `duo-bot-${game}`
                  : `demo-${index}-${game}`,
            teamId: game % 2 ? 100 : 200,
            accountLevel: index === 5 ? 38 : 134 + index * 17,
            aheadOfOpponent: game < [6, 3, 5, 6, 8, 8, 5, 6, 7, 2][index],
            goldDiff:
              game < [6, 3, 5, 6, 8, 8, 5, 6, 7, 2][index]
                ? 1800 + game * 50
                : -1200 - game * 50,
            visionDiff:
              role === "UTILITY"
                ? game < (index === 4 ? 8 : 2)
                  ? 12
                  : -10
                : undefined,
            damageShare: index === 3 ? 0.32 : 0.18,
            durationSeconds: 1800 + game * 12,
            laneAdvantage: index === 7 ? game < 8 : undefined,
            teamKills: 29 + game,
            visionScore: role === "UTILITY" ? 65 + game : 23 + game,
            win: result === "1",
            kills: Math.round(2 * kda) - (game % 3),
            deaths: (index === 1 ? 8 : 3) + (game % 3),
            assists: Math.round(2 * kda) + (game % 3),
            role: index === 2 && game > 0 ? "UTILITY" : role,
            champion:
              game === 2 || (index === 9 && game > 0)
                ? lineup[(index + 5) % lineup.length][1]
                : game === 3
                  ? lineup[(index + 1) % lineup.length][1]
                  : champion,
            laneOpponent: index === 0 && game < 2 ? "Renekton" : "",
            items: [],
            patch,
          })),
        },
      ];
    },
  ),
);
