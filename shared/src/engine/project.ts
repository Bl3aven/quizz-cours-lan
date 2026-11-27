import { GameState, PlayerView, RoleId } from './types';

/**
 * Projection privée de l'état pour un joueur donné.
 * C'est la SEULE chose que le serveur envoie à un client : rien d'autre
 * ne doit fuiter (rôles des vivants, cible des loups, résultat de la voyante…).
 */
export interface ProjectedPlayer {
  id: string;
  name: string;
  avatar: number;
  alive: boolean;
  isHost: boolean;
  connected: boolean;
  role: RoleId | null;
  captain: boolean;
  lover: string | null;
  deadRevealed: boolean;
}

export interface Projected {
  version: number;
  code: string;
  lang: string;
  mode: string;
  execution: string;
  phase: string;
  step: string | null;
  day: number;
  you: string;
  isAdminView: boolean;
  players: ProjectedPlayer[];
  order: string[];
  deck: Record<string, number>;
  centerCards: RoleId[] | null;
  wolvesTarget: string | null;
  wolfVotes: Record<string, string>;
  seerResult: { player: string; role: RoleId } | null;
  witchVictim: string | null;
  witch: { healUsed: boolean; poisonUsed: boolean; healTarget: string | null; poisonTarget: string | null; canAct: boolean };
  loverIds: [string, string] | null;
  captainId: string | null;
  captainVotes: Record<string, string> | null;
  victims: string[];
  deaths: string[];
  deathsReason: Record<string, string>;
  votes: Record<string, string | null> | null;
  voteResult: { target: string | null; counts: Record<string, number>; executed: boolean } | null;
  pendingHunter: string | null;
  pendingSuccessor: string | null;
  winner: string | null;
  toasts: unknown[];
  chat: { id: string; name: string; text: string; at: number }[];
  whisper: { id: string; name: string; text: string; at: number }[];
  pack: string[];
  spyTarget: string | null;
  timers: { night: number; day: number; vote: number; wolves: number };
  startedAt: number;
  hostName: string;
}

function fullView(s: GameState, myId: string): boolean {
  const me = s.players[myId];
  return s.mode === 'admin' && !!me?.isHost;
}

export function project(s: GameState, myId: string): Projected {
  const me = s.players[myId];
  const fv = fullView(s, myId);
  const isWolf = !!me && me.role === 'werewolf';
  const isSeer = !!me && me.role === 'seer';
  const isWitch = !!me && me.role === 'witch';
  const isLittle = !!me && me.role === 'littlegirl';
  const isThief = !!me && me.role === 'thief';
  const spied = !!(s as any)._spied && isLittle;

  const players: ProjectedPlayer[] = s.order.map((id) => {
    const p = s.players[id];
    const knowRole = id === myId || p.deadRevealed || fv;
    let lover: string | null = null;
    if (p.lover && (fv || id === myId || (s.loverIds?.includes(myId) ?? false))) lover = p.lover;
    return {
      id,
      name: p.name,
      avatar: p.avatar,
      alive: p.alive,
      isHost: p.isHost,
      connected: p.connected,
      role: knowRole ? p.role : null,
      captain: p.captain,
      lover,
      deadRevealed: p.deadRevealed,
    };
  });

  return {
    version: s.version,
    code: s.code,
    lang: s.lang,
    mode: s.mode,
    execution: s.execution,
    phase: s.phase,
    step: s.step,
    day: s.day,
    you: myId,
    isAdminView: fv,
    players,
    order: [...s.order],
    deck: { ...s.deck },
    centerCards: fv || (isThief && s.phase === 'prelude') ? (s.centerCards ?? null) : null,
    wolvesTarget: fv || isWolf || (spied && s.phase === 'night') ? s.wolvesTarget : null,
    wolfVotes: fv || isWolf ? s.wolfVotes : {},
    seerResult: fv || isSeer ? s.seerResult : null,
    witchVictim: fv || isWitch ? s.wolvesTarget : null,
    witch: fv || isWitch ? s.witch : { healUsed: false, poisonUsed: false, healTarget: null, poisonTarget: null, canAct: false },
    loverIds: fv ? s.loverIds : null,
    captainId: s.captainId,
    captainVotes: s.captainVotes,
    victims: [...s.victims],
    deaths: [...s.deaths],
    deathsReason: { ...s.deathsReason },
    votes: s.votes ? { ...s.votes } : null,
    voteResult: s.voteResult,
    pendingHunter: s.pendingHunter,
    pendingSuccessor: s.pendingSuccessor,
    winner: s.winner,
    toasts: [...s.toasts],
    chat: [...((s as any)._chat ?? [])],
    whisper: fv || isWolf ? [...((s as any)._whisper ?? [])] : [],
    pack:
      fv || (isWolf && me?.alive)
        ? s.order.filter((id) => s.players[id].role === 'werewolf' && id !== myId)
        : [],
    spyTarget: spied ? s.wolvesTarget : null,
    timers: { ...s.config.timers },
    startedAt: s.startedAt,
    hostName: s.order.length ? s.players[s.order[0]]?.name ?? '' : '',
  };
}
