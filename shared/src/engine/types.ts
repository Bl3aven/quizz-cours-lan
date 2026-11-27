// Types partagés du moteur du Loup-Garou
export type Lang = 'fr' | 'en';
export type Mode = 'auto' | 'admin';
export type Execution = 'gallows' | 'beheading';

export type RoleId =
  | 'villager'
  | 'werewolf'
  | 'seer'
  | 'witch'
  | 'hunter'
  | 'cupid'
  | 'littlegirl'
  | 'thief';

export const ALL_ROLES: RoleId[] = [
  'villager',
  'werewolf',
  'seer',
  'witch',
  'hunter',
  'cupid',
  'littlegirl',
  'thief',
];

export type Phase =
  | 'lobby'
  | 'setup'
  | 'reveal' // distribution + révélation des rôles
  | 'prelude' // voleur / cupidon / amoureux (si activés)
  | 'night' // actions de nuit
  | 'dawn' // annonce du matin
  | 'day' // discussion (chat)
  | 'captain' // élection du capitaine (nuit 0 / jour 1)
  | 'vote' // vote du village
  | 'execution' // animation d'exécution
  | 'gameover';

export type NightStep = 'wolves' | 'seer' | 'witch' | 'done';

export interface RoleMeta {
  id: RoleId;
  fr: string;
  en: string;
  camp: 'village' | 'werewolf' | 'neutral';
  /** la carte peut être choisie dans la composition du deck */
  configurable: boolean;
}

export const ROLES_META: Record<RoleId, RoleMeta> = {
  villager: { id: 'villager', fr: 'Simple Villageois', en: 'Villager', camp: 'village', configurable: true },
  werewolf: { id: 'werewolf', fr: 'Loup-Garou', en: 'Werewolf', camp: 'werewolf', configurable: true },
  seer: { id: 'seer', fr: 'Voyante', en: 'Seer', camp: 'village', configurable: true },
  witch: { id: 'witch', fr: 'Sorcière', en: 'Witch', camp: 'village', configurable: true },
  hunter: { id: 'hunter', fr: 'Chasseur', en: 'Hunter', camp: 'village', configurable: true },
  cupid: { id: 'cupid', fr: 'Cupidon', en: 'Cupid', camp: 'village', configurable: true },
  littlegirl: { id: 'littlegirl', fr: 'Petite Fille', en: 'Little Girl', camp: 'village', configurable: true },
  thief: { id: 'thief', fr: 'Voleur', en: 'Thief', camp: 'neutral', configurable: true },
};

export interface PlayerView {
  id: string;
  name: string;
  avatar: number;
  alive: boolean;
  isHost: boolean;
  connected: boolean;
  role: RoleId;
  captain: boolean;
  lover: string | null; // id de l'amoureux(se)
  deadRevealed: boolean;
}

export interface GameConfig {
  lang: Lang;
  mode: Mode;
  execution: Execution;
  deck: Record<RoleId, number>;
  timers: { night: number; day: number; vote: number; wolves: number };
  spyCatchChance: number; // 0..1 (petite fille surprise)
  autoAdvance: boolean;
  captain: boolean;
}

export interface Toast {
  kind: 'info' | 'dawn' | 'death' | 'vote' | 'win' | 'whisper';
  key: string; // clé i18n
  args?: Record<string, unknown>;
  at: number;
}

export interface GameState {
  version: number;
  code: string;
  lang: Lang;
  mode: Mode;
  execution: Execution;
  phase: Phase;
  step: NightStep | null;
  day: number;
  players: Record<string, PlayerView>;
  order: string[];
  deck: Record<RoleId, number>;
  centerCards: RoleId[] | null; // cartes du milieu (voleur)
  wolvesTarget: string | null;
  wolfVotes: Record<string, string>; // id loup -> cible
  seerResult: { player: string; role: RoleId } | null;
  witch: { healUsed: boolean; poisonUsed: boolean; healTarget: string | null; poisonTarget: string | null; canAct: boolean };
  loverIds: [string, string] | null;
  captainId: string | null;
  captainVotes: Record<string, string> | null;
  victims: string[]; // morts de la dernière nuit (avant résolution)
  deaths: string[]; // tous les morts de ce tour (nuit, chasseur, chagrin…)
  deathsReason: Record<string, string>;
  votes: Record<string, string | null> | null; // voter -> cible
  voteResult: { target: string | null; counts: Record<string, number>; executed: boolean } | null;
  pendingHunter: string | null;
  pendingCaptain: string | null;
  pendingSuccessor: string | null;
  /** état interne (volatile) : voleur déjà passé, cible loups confirmée… */
  thiefDone?: boolean;
  wolvesConfirmed?: boolean;
  winner: 'villagers' | 'werewolves' | 'lovers' | null;
  toasts: Toast[];
  startedAt: number;
  config: GameConfig;
}

/** Action venant du client (auto), de l'admin (admin) ou du système */
export type Action =
  | { t: 'join'; id: string; name: string }
  | { t: 'leave'; id: string }
  | { t: 'start'; id: string; config: GameConfig }
  | { t: 'ready_next'; id: string }
  | { t: 'thief_choose'; id: string; card: RoleId | 'keep' }
  | { t: 'cupid_pick'; id: string; a: string; b: string }
  | { t: 'wolf_kill'; id: string; target: string }
  | { t: 'seer_probe'; id: string; target: string }
  | { t: 'witch_heal'; id: string }
  | { t: 'witch_poison'; id: string; target: string }
  | { t: 'littlegirl_spy'; id: string }
  | { t: 'vote'; id: string; target: string | null }
  | { t: 'captain_vote'; id: string; target: string }
  | { t: 'hunter_shoot'; id: string; target: string }
  | { t: 'captain_successor'; id: string; target: string }
  | { t: 'chat'; id: string; text: string }
  | { t: 'whisper'; id: string; text: string }
  | { t: 'host_next'; id: string } // passer à la phase suivante
  | { t: 'host_restart'; id: string }
  | { t: 'admin_victim'; id: string; target: string }
  | { t: 'admin_seer'; id: string; target: string }
  | { t: 'admin_witch'; id: string; use: 'heal' | 'poison'; target?: string }
  | { t: 'admin_thief'; id: string; card: RoleId | 'keep' }
  | { t: 'admin_cupid'; id: string; a: string; b: string }
  | { t: 'admin_successor'; id: string; target: string }
  | { t: 'admin_vote'; id: string; voter: string; target: string | null }
  | { t: 'admin_replace'; id: string; voter: string; target: string | null }
  | { t: 'admin_hunter'; id: string; target: string }
  | { t: 'admin_captain'; id: string; target: string | null }
  | { t: 'admin_carrier'; id: string; voter: string; target: string | null };

export type Event =
  | { kind: 'state' }
  | { kind: 'toast'; toast: Toast };

export interface EngineResult {
  ok: boolean;
  error?: string;
}
