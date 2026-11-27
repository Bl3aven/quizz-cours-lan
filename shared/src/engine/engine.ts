import {
  Action,
  GameConfig,
  GameState,
  NightStep,
  PlayerView,
  RoleId,
  Toast,
} from './types';
import { buildDeck, checkDeck } from './deck';

export type Rng = () => number;

export function shuffle<T>(arr: T[], rng: Rng): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function clone<T>(x: T): T {
  return structuredClone(x);
}

export function toast(state: GameState, kind: Toast['kind'], key: string, args?: Record<string, unknown>) {
  state.toasts.push({ kind, key, args, at: Date.now() });
  if (state.toasts.length > 40) state.toasts.splice(0, state.toasts.length - 40);
}

/** Joueurs encore en vie */
export function alivePlayers(s: GameState): PlayerView[] {
  return s.order.map((id) => s.players[id]).filter((p) => p && p.alive);
}
export function aliveIds(s: GameState): string[] {
  return alivePlayers(s).map((p) => p.id);
}
export function wolvesAlive(s: GameState): PlayerView[] {
  return alivePlayers(s).filter((p) => p.role === 'werewolf');
}

export function createState(code: string, hostName: string): GameState {
  return {
    version: 0,
    code,
    lang: 'fr',
    mode: 'auto',
    execution: 'gallows',
    phase: 'lobby',
    step: null,
    day: 0,
    players: {},
    order: [],
    deck: { villager: 0, werewolf: 0, seer: 0, witch: 0, hunter: 0, cupid: 0, littlegirl: 0, thief: 0 },
    centerCards: null,
    wolvesTarget: null,
    wolfVotes: {},
    seerResult: null,
    witch: { healUsed: false, poisonUsed: false, healTarget: null, poisonTarget: null, canAct: false },
    loverIds: null,
    captainId: null,
    captainVotes: null,
    victims: [],
    deaths: [],
    deathsReason: {},
    votes: null,
    voteResult: null,
    pendingHunter: null,
    pendingCaptain: null,
    pendingSuccessor: null,
    winner: null,
    toasts: [],
    startedAt: 0,
    config: {
      lang: 'fr',
      mode: 'auto',
      execution: 'gallows',
      deck: { villager: 0, werewolf: 0, seer: 0, witch: 0, hunter: 0, cupid: 0, littlegirl: 0, thief: 0 },
      timers: { night: 40, day: 150, vote: 45, wolves: 50 },
      spyCatchChance: 0.2,
      autoAdvance: true,
      captain: false,
    },
  };
}

export interface ApplyResult {
  ok: boolean;
  state?: GameState;
  error?: string;
  changed: boolean;
}

function err(error: string): ApplyResult {
  return { ok: false, error, changed: false };
}
function ok(s: GameState, changed = true): ApplyResult {
  return { ok: true, state: s, changed };
}

/** Rôles à traiter pendant la nuit, dans l'ordre canonique */
function nightSteps(s: GameState): NightStep[] {
  const steps: NightStep[] = [];
  const roles = s.order.map((id) => s.players[id].role);
  if (roles.includes('werewolf') && wolvesAlive(s).length > 0) steps.push('wolves');
  if (s.players && s.order.some((id) => s.players[id].role === 'seer' && s.players[id].alive)) steps.push('seer');
  if (s.order.some((id) => s.players[id].role === 'witch' && s.players[id].alive)) steps.push('witch');
  steps.push('done');
  return steps;
}

export function nextNightStep(s: GameState): NightStep {
  const steps = nightSteps(s);
  if (!s.step) return steps[0];
  const idx = steps.indexOf(s.step);
  return steps[Math.min(idx + 1, steps.length - 1)];
}

/** Phase suivante après "reveal" (capitaine -> prelude -> nuit) */
function afterReveal(s: GameState) {
  if (s.config.captain) {
    s.phase = 'captain';
    s.captainVotes = {};
  } else if (hasPrelude(s)) {
    s.phase = 'prelude';
  } else {
    startNight(s);
  }
}

function hasPrelude(s: GameState): boolean {
  const thief = s.order.some((id) => s.players[id].role === 'thief' && s.players[id].alive);
  const cupid = s.order.some((id) => s.players[id].role === 'cupid' && s.players[id].alive);
  return thief || (cupid && !s.loverIds);
}

function startNight(s: GameState) {
  s.phase = 'night';
  s.step = 'wolves';
  s.wolvesTarget = null;
  s.wolfVotes = {};
  s.seerResult = null;
  s.witch = { ...s.witch, healTarget: null, poisonTarget: null, canAct: true };
  s.victims = [];
  s.deaths = [];
  s.deathsReason = {};
  s.votes = null;
  s.voteResult = null;
  s.pendingHunter = null;
  s.pendingCaptain = null;
  s.pendingSuccessor = null;
  (s as any)._spied = false;
  (s as any)._littleCaught = false;
  (s as any).pendingNext = null;
  toast(s, 'info', 'toast.nightfall', { day: s.day + 1 });
}

// ---------------------------------------------------------------------------
// Morts en cascade (chagrin, chasseur, capitaine)
// ---------------------------------------------------------------------------
function die(s: GameState, id: string, reason: string) {
  const p = s.players[id];
  if (!p || !p.alive) return;
  p.alive = false;
  s.deaths.push(id);
  s.deathsReason[id] = reason;
  // révélation publique du rôle
  p.deadRevealed = true;
  if (s.wolfVotes[id]) delete s.wolfVotes[id];
}

/** Après une série de décès : chagrin des amoureux, chasseur, capitaine */
function afterDeaths(s: GameState) {
  let more = true;
  while (more) {
    more = false;
    // chagrin des amoureux
    if (s.loverIds) {
      for (const id of [...s.deaths]) {
        const lover = s.loverIds.find((l) => l !== id);
        if (s.loverIds.includes(id) && lover && s.players[lover] && s.players[lover].alive) {
          die(s, lover, 'grief');
          more = true;
        }
      }
    }
    // chasseur : s'il meurt, il tire (pas de chaîne de chasseurs, une seule fois)
    if (!s.pendingHunter) {
      const done = (s as any)._hunterDone ?? [];
      const hunter = s.deaths.find(
        (id) => s.players[id].role === 'hunter' && !done.includes(id),
      );
      if (hunter) {
        (s as any)._hunterDone = [...done, hunter];
        s.pendingHunter = hunter;
      }
    }
    // capitaine : désignation du successeur (une seule fois)
    if (!s.pendingSuccessor) {
      const doneCap = (s as any)._capDone ?? [];
      const capDeath = s.deaths.find(
        (id) => s.players[id].captain && !doneCap.includes(id),
      );
      if (capDeath) {
        (s as any)._capDone = [...doneCap, capDeath];
        s.pendingSuccessor = capDeath;
        s.captainId = null;
      }
    }
  }
}

/** Après résolution d'une action pendante (chasseur / successeur) */
function resolvePending(s: GameState) {
  if (s.pendingHunter || s.pendingSuccessor) return;
  if (s.phase !== 'dawn') return;
  const next = (s as any).pendingNext ?? 'day';
  if (next === 'day') {
    s.phase = 'day';
    toast(s, 'info', 'toast.morning', { day: s.day });
  } else {
    startNight(s);
  }
}

function checkWin(s: GameState) {
  const alive = alivePlayers(s);
  const wolves = alive.filter((p) => p.role === 'werewolf').length;
  const villagers = alive.filter((p) => p.role !== 'werewolf').length;
  // Amoureux (loup + villageois) : ils gagnent s'ils sont les 2 derniers vivants
  if (s.loverIds) {
    const a = s.loverIds[0];
    const b = s.loverIds[1];
    const pa = s.players[a];
    const pb = s.players[b];
    if (pa && pb && pa.alive && pb.alive && alive.length === 2 &&
        (pa.role === 'werewolf') !== (pb.role === 'werewolf')) {
      s.winner = 'lovers';
      s.phase = 'gameover';
      toast(s, 'win', 'toast.winLovers');
      return;
    }
  }
  if (wolves === 0) {
    s.winner = 'villagers';
    s.phase = 'gameover';
    toast(s, 'win', 'toast.winVillagers');
  } else if (wolves >= villagers) {
    s.winner = 'werewolves';
    s.phase = 'gameover';
    toast(s, 'win', 'toast.winWerewolves');
  }
}

function revealDeaths(s: GameState) {
  const list = s.deaths.filter((id) => s.players[id]);
  if (list.length === 0) {
    toast(s, 'dawn', 'toast.dawnNoDeath');
  } else {
    toast(s, 'dawn', 'toast.dawnDeaths', {
      names: list.map((id) => ({ id, name: s.players[id].name, role: s.players[id].role })),
    });
  }
  s.victims = [...s.deaths];
  s.day += 1;
  s.step = null;
  s.wolvesTarget = null;
  s.wolfVotes = {};
  s.seerResult = null;
  s.captainVotes = null;
  s.votes = null;
  if (s.pendingHunter || s.pendingSuccessor) {
    // on attend l'action du chasseur / successeur à l'aube
    s.phase = 'dawn';
    (s as any).pendingNext = 'day';
    return;
  }
  s.phase = 'day';
  toast(s, 'info', 'toast.morning', { day: s.day });
}

export function apply(s0: GameState, a: Action, rng: Rng = Math.random): ApplyResult {
  const s = clone(s0);
  const p = (id?: string) => (id ? s.players[id] : undefined);

  const canActNight = () => ['night', 'prelude'].includes(s.phase) || s.phase === 'setup' ? false : true;

  switch (a.t) {
    // ------------------------------------------------------------- lobby ----
    case 'join': {
      if (s.phase !== 'lobby') return err('join.tooLate');
      if (s.players[a.id]) return ok(s, false);
      if (s.order.length >= 18) return err('join.full');
      s.players[a.id] = {
        id: a.id,
        name: a.name || 'Joueur',
        avatar: Math.floor(rng() * 100000),
        alive: true,
        isHost: s.order.length === 0,
        connected: true,
        role: 'villager',
        captain: false,
        lover: null,
        deadRevealed: false,
      };
      s.order.push(a.id);
      return ok(s);
    }
    case 'leave': {
      if (s.phase !== 'lobby') return err('leave.tooLate');
      if (!s.players[a.id]) return err('join.unknown');
      delete s.players[a.id];
      s.order = s.order.filter((id) => id !== a.id);
      if (s.order.length > 0 && s.players[s.order[0]]) s.players[s.order[0]].isHost = true;
      return ok(s);
    }
    // ------------------------------------------------------------- start ----
    case 'start': {
      if (!p(a.id)?.isHost) return err('start.notHost');
      if (s.order.length < 4) return err('start.minPlayers');
      const cfg: GameConfig = a.config;
      const check = checkDeck(cfg.deck, s.order.length);
      if (!check.ok) return err(check.error!);
      s.config = clone(cfg);
      s.lang = cfg.lang;
      s.mode = cfg.mode;
      s.execution = cfg.execution;
      // distribution
      const deck = buildDeck(cfg.deck);
      const center: RoleId[] = [];
      if ((cfg.deck.thief ?? 0) > 0) {
        // règle officielle : 2 cartes villageois supplémentaires, posées au centre
        for (let i = 0; i < 2; i++) {
          const idx = deck.indexOf('villager');
          if (idx >= 0) {
            center.push('villager');
            deck.splice(idx, 1);
          }
        }
      }
      const shuffled = shuffle(deck, rng);
      const dealt = shuffled.slice(0, s.order.length);
      const rest = shuffled.slice(s.order.length);
      s.centerCards = center.length ? shuffle([...center, ...rest], rng) : null;
      s.order.forEach((id, i) => {
        s.players[id].role = dealt[i] ?? 'villager';
        s.players[id].alive = true;
        s.players[id].deadRevealed = false;
        s.players[id].captain = false;
      });
      s.phase = 'reveal';
      s.day = 0;
      s.startedAt = Date.now();
      toast(s, 'info', 'toast.rolesAssigned');
      return ok(s);
    }
    // ------------------------------------------------ ready (révélation) ----
    case 'ready_next': {
      if (s.phase === 'reveal') {
        const ready = (s as any)._ready ?? [];
        if (!ready.includes(a.id)) ready.push(a.id);
        (s as any)._ready = ready;
        if (ready.length >= s.order.length) {
          delete (s as any)._ready;
          afterReveal(s);
        }
        return ok(s);
      }
      return err('ready.badPhase');
    }
    // ------------------------------------------------------------ prelude ---
    case 'thief_choose': {
      if (s.phase !== 'prelude') return err('prelude.badPhase');
      const thief = s.order.find((id) => s.players[id].role === 'thief' && s.players[id].alive);
      if (!thief || thief !== a.id) return err('prelude.notThief');
      const center = s.centerCards ?? [];
      if (a.card === 'keep') {
        toast(s, 'info', 'toast.thiefKeep');
      } else if (center.includes(a.card)) {
        // échanger : retirer de sa main, prendre la carte
        const idx = center.indexOf(a.card);
        center.splice(idx, 1);
        center.push(s.players[a.id].role);
        s.players[a.id].role = a.card;
        toast(s, 'info', 'toast.thiefSwap', { role: a.card });
      } else {
        return err('prelude.badCard');
      }
      s.thiefDone = true;
      preludeNext(s);
      return ok(s);
    }
    case 'cupid_pick': {
      if (s.phase !== 'prelude') return err('prelude.badPhase');
      const cupid = s.order.find((id) => s.players[id].role === 'cupid' && s.players[id].alive && !s.loverIds);
      if (!cupid || cupid !== a.id) return err('prelude.notCupid');
      if (a.a === a.b || !s.players[a.a] || !s.players[a.b]) return err('prelude.badPick');
      s.loverIds = [a.a, a.b];
      s.players[a.a].lover = a.b;
      s.players[a.b].lover = a.a;
      toast(s, 'info', 'toast.cupidDone');
      preludeNext(s);
      return ok(s);
    }
    // --------------------------------------------------------------- nuit ---
    case 'wolf_kill': {
      const id = a.id;
      if (s.phase !== 'night' || s.step !== 'wolves') return err('night.badStep');
      const wolf = s.players[id];
      if (!wolf || wolf.role !== 'werewolf' || !wolf.alive) return err('night.notWolf');
      if (!s.players[a.target] || !s.players[a.target].alive || a.target === id)
        return err('night.badTarget');
      if (s.players[a.target].role === 'werewolf') return err('night.eatWolf');
      s.wolfVotes[id] = a.target;
      const wolves = wolvesAlive(s);
      const all = wolves.every((w) => s.wolfVotes[w.id]);
      if (all) {
        if (!(s as any)._littleCaught) {
          const votes = Object.values(s.wolfVotes);
          const unique = [...new Set(votes)];
          s.wolvesTarget = unique.length === 1 ? unique[0] : votes[Math.floor(rng() * votes.length)];
        }
        s.wolvesConfirmed = true;
        resolveWolves(s, rng);
      }
      return ok(s);
    }
    case 'seer_probe': {
      if (s.phase !== 'night' || s.step !== 'seer') return err('night.badStep');
      const seer = s.players[a.id];
      if (!seer || seer.role !== 'seer' || !seer.alive) return err('night.notSeer');
      if (!s.players[a.target] || !s.players[a.target].alive) return err('night.badTarget');
      s.seerResult = { player: a.target, role: s.players[a.target].role as RoleId };
      finishStep(s);
      return ok(s);
    }
    case 'witch_heal': {
      if (s.phase !== 'night' || s.step !== 'witch') return err('night.badStep');
      const witch = s.players[a.id];
      if (!witch || witch.role !== 'witch' || !witch.alive) return err('night.notWitch');
      if (s.witch.healUsed) return err('witch.healUsed');
      s.witch.healUsed = true;
      s.witch.healTarget = s.wolvesTarget;
      if (!s.witch.healTarget) {
        // pas de victime : poción gâchée (ne pas compter comme utilisée)
        s.witch.healUsed = false;
        return err('witch.noVictim');
      }
      toast(s, 'info', 'toast.witchHeal');
      return ok(s); // n'avance pas : peut encore empoisonner
    }
    case 'witch_poison': {
      if (s.phase !== 'night' || s.step !== 'witch') return err('night.badStep');
      const witch = s.players[a.id];
      if (!witch || witch.role !== 'witch' || !witch.alive) return err('night.notWitch');
      if (s.witch.poisonUsed) return err('witch.poisonUsed');
      if (!s.players[a.target] || a.target === a.id) return err('night.badTarget');
      s.witch.poisonUsed = true;
      s.witch.poisonTarget = a.target;
      toast(s, 'info', 'toast.witchPoison');
      return ok(s);
    }
    case 'littlegirl_spy': {
      if (s.phase !== 'night' || s.step !== 'wolves') return err('night.badStep');
      const lg = s.players[a.id];
      if (!lg || lg.role !== 'littlegirl' || !lg.alive) return err('night.notLittleGirl');
      if ((s as any)._spied) return err('littlegirl.spied');
      (s as any)._spied = true;
      // la petite fille voit la cible actuelle des loups (info via projection)
      if (rng() < s.config.spyCatchChance) {
        // surprise ! elle meurt à la place de la victime
        (s as any)._littleCaught = true;
        s.wolvesTarget = a.id;
        s.wolvesConfirmed = true;
        // empêcher d'autres votes
        for (const w of Object.keys(s.wolfVotes)) s.wolfVotes[w] = a.id;
        toast(s, 'info', 'toast.littleCaught');
      } else {
        toast(s, 'info', 'toast.littleSpy');
      }
      return ok(s);
    }
    // --------------------------------------------------------------- vote ---
    case 'vote': {
      if (s.phase !== 'vote') return err('vote.badPhase');
      const v = s.players[a.id];
      if (!v || !v.alive) return err('vote.dead');
      if (a.target && (!s.players[a.target]?.alive || a.target === a.id)) return err('vote.badTarget');
      s.votes = s.votes ?? {};
      s.votes[a.id] = a.target;
      return ok(s);
    }
    case 'captain_vote': {
      if (s.phase !== 'captain') return err('captain.badPhase');
      const v = s.players[a.id];
      if (!v || !v.alive) return err('vote.dead');
      if (!s.players[a.target]?.alive || a.target === a.id) return err('vote.badTarget');
      s.captainVotes = s.captainVotes ?? {};
      s.captainVotes[a.id] = a.target;
      const alive = aliveIds(s);
      if (Object.keys(s.captainVotes).length >= alive.length) {
        finishCaptainElection(s, rng);
      }
      return ok(s);
    }
    case 'hunter_shoot': {
      if (s.pendingHunter !== a.id) return err('hunter.notPending');
      const target = s.players[a.target];
      if (!target || !target.alive || a.target === a.id) return err('hunter.badTarget');
      die(s, a.target, 'hunter');
      s.pendingHunter = null;
      afterDeaths(s);
      resolvePending(s);
      return ok(s);
    }
    case 'captain_successor': {
      if (s.pendingSuccessor !== a.id) return err('captain.notPending');
      const target = s.players[a.target];
      if (!target || !target.alive) return err('captain.badTarget');
      s.captainId = a.target;
      s.players[a.target].captain = true;
      s.pendingSuccessor = null;
      toast(s, 'info', 'toast.captainNew', { name: target.name });
      resolvePending(s);
      return ok(s);
    }
    // ---------------------------------------------------------------- chat --
    case 'chat': {
      if (s.phase === 'gameover') return ok(s, false);
      const v = s.players[a.id];
      if (!v) return err('chat.unknown');
      if (!v.alive) return err('chat.dead');
      const text = String(a.text).slice(0, 300);
      if (!text.trim()) return ok(s, false);
      const arr = (s as any)._chat ?? [];
      arr.push({ id: a.id, name: v.name, text: text.trim(), at: Date.now() });
      if (arr.length > 120) arr.splice(0, arr.length - 120);
      (s as any)._chat = arr;
      return ok(s);
    }
    case 'whisper': {
      if (s.phase === 'gameover') return ok(s, false);
      const v = s.players[a.id];
      if (!v || v.role !== 'werewolf' || !v.alive) return err('whisper.notWolf');
      const text = String(a.text).slice(0, 200);
      if (!text.trim()) return ok(s, false);
      const arr = (s as any)._whisper ?? [];
      arr.push({ id: a.id, name: v.name, text: text.trim(), at: Date.now() });
      if (arr.length > 80) arr.splice(0, arr.length - 80);
      (s as any)._whisper = arr;
      return ok(s);
    }
    // ------------------------------------------------------- host / admin ---
    case 'host_next': {
      if (!p(a.id)?.isHost) return err('start.notHost');
      return advancePhase(s, rng, true);
    }
    case 'host_restart': {
      if (!p(a.id)?.isHost) return err('start.notHost');
      const code = s.code;
      const fresh = createState(code, s.players[a.id]?.name ?? 'Hôte');
      Object.assign(s, fresh);
      return ok(s);
    }
    case 'admin_victim': {
      if (s.phase !== 'night' || s.step !== 'wolves' || s.mode !== 'admin')
        return err('admin.badPhase');
      const target = s.players[a.target];
      if (!target || !target.alive) return err('night.badTarget');
      s.wolvesTarget = a.target;
      s.wolvesConfirmed = true;
      resolveWolves(s, rng);
      return ok(s);
    }
    case 'admin_seer': {
      if (s.phase !== 'night' || s.step !== 'seer' || s.mode !== 'admin')
        return err('admin.badPhase');
      const target = s.players[a.target];
      if (!target || !target.alive) return err('night.badTarget');
      s.seerResult = { player: a.target, role: target.role as RoleId };
      finishStep(s);
      return ok(s);
    }
    case 'admin_witch': {
      if (s.phase !== 'night' || s.step !== 'witch' || s.mode !== 'admin')
        return err('admin.badPhase');
      if (a.use === 'heal') {
        if (s.witch.healUsed) return err('witch.healUsed');
        if (!s.wolvesTarget) return err('witch.noVictim');
        s.witch.healUsed = true;
        s.witch.healTarget = s.wolvesTarget;
      } else {
        if (s.witch.poisonUsed) return err('witch.poisonUsed');
        if (!a.target || !s.players[a.target]?.alive) return err('night.badTarget');
        s.witch.poisonUsed = true;
        s.witch.poisonTarget = a.target;
      }
      return ok(s);
    }
    case 'admin_thief': {
      if (s.phase !== 'prelude' || s.mode !== 'admin') return err('prelude.badPhase');
      const thief = s.order.find((id) => s.players[id].role === 'thief' && s.players[id].alive);
      if (!thief || (s as any).thiefDone) return ok(s, false);
      const center = s.centerCards ?? [];
      if (a.card === 'keep') {
        toast(s, 'info', 'toast.thiefKeep');
      } else if (center.includes(a.card)) {
        const idx = center.indexOf(a.card);
        center.splice(idx, 1);
        center.push(s.players[thief].role);
        s.players[thief].role = a.card;
        toast(s, 'info', 'toast.thiefSwap', { role: a.card });
      } else {
        return err('prelude.badCard');
      }
      (s as any).thiefDone = true;
      preludeNext(s);
      return ok(s);
    }
    case 'admin_cupid': {
      if (s.phase !== 'prelude' || s.mode !== 'admin') return err('prelude.badPhase');
      if (s.loverIds) return ok(s, false);
      if (a.a === a.b || !s.players[a.a] || !s.players[a.b]) return err('prelude.badPick');
      s.loverIds = [a.a, a.b];
      s.players[a.a].lover = a.b;
      s.players[a.b].lover = a.a;
      toast(s, 'info', 'toast.cupidDone');
      preludeNext(s);
      return ok(s);
    }
    case 'admin_successor': {
      if (s.pendingSuccessor === null || s.mode !== 'admin') return err('captain.notPending');
      const target = s.players[a.target];
      if (!target || !target.alive) return err('captain.badTarget');
      s.captainId = a.target;
      s.players[a.target].captain = true;
      s.pendingSuccessor = null;
      toast(s, 'info', 'toast.captainNew', { name: target.name });
      resolvePending(s);
      return ok(s);
    }
    case 'admin_vote': {
      if (s.phase !== 'vote' || s.mode !== 'admin') return err('admin.badPhase');
      const v = s.players[a.voter];
      if (!v) return err('vote.badVoter');
      s.votes = s.votes ?? {};
      s.votes[a.voter] = a.target && s.players[a.target]?.alive ? a.target : null;
      return ok(s);
    }
    case 'admin_hunter': {
      if (s.pendingHunter === null || s.mode !== 'admin') return err('hunter.notPending');
      die(s, a.target, 'hunter');
      s.pendingHunter = null;
      afterDeaths(s);
      resolvePending(s);
      return ok(s);
    }
    case 'admin_captain': {
      if (s.phase !== 'captain' || s.mode !== 'admin') return err('captain.badPhase');
      if (!a.target || !s.players[a.target]?.alive) return err('captain.badTarget');
      finishCaptainElection(s, rng, [a.target]);
      return ok(s);
    }
    default:
      return err('action.unknown');
  }
}

// ---------------------------------------------------------------------------
// Avancement des phases
// ---------------------------------------------------------------------------
function preludeNext(s: GameState) {
  const thief = s.order.find((id) => s.players[id].role === 'thief' && s.players[id].alive);
  const cupid = s.order.find((id) => s.players[id].role === 'cupid' && s.players[id].alive && !s.loverIds);
  const thiefDone = (s as any).thiefDone;
  if (thief && !thiefDone) {
    toast(s, 'info', 'toast.thiefWake');
    return;
  }
  if (cupid) {
    toast(s, 'info', 'toast.cupidWake');
    return;
  }
  if (s.loverIds) {
    const a = s.players[s.loverIds[0]];
    const b = s.players[s.loverIds[1]];
    toast(s, 'info', 'toast.loversMeet', { a: a.name, b: b.name });
  }
  startNight(s);
}

function resolveWolves(s: GameState, rng: Rng) {
  // petite fille surprise : cible remplacée
  if (!s.wolvesTarget) return;
  finishStep(s);
}

function finishStep(s: GameState) {
  const next = nextNightStep(s);
  if (next === 'done' || next === null) {
    dawnResolve(s);
  } else {
    s.step = next;
  }
}

function finishCaptainElection(s: GameState, rng: Rng, forced?: string[]) {
  const votes = s.captainVotes ?? {};
  const counts: Record<string, number> = {};
  for (const t of Object.values(votes)) {
    if (t) counts[t] = (counts[t] ?? 0) + 1;
  }
  let winner: string | null = forced && forced[0] ? forced[0] : null;
  if (!winner) {
    const top = Math.max(0, ...Object.values(counts));
    if (top > 0) {
      const tied = Object.keys(counts).filter((k) => counts[k] === top);
      winner = tied[Math.floor(rng() * tied.length)];
    } else {
      winner = null;
    }
  }
  if (winner && s.players[winner]) {
    s.captainId = winner;
    s.players[winner].captain = true;
    toast(s, 'info', 'toast.captainElected', { name: s.players[winner].name });
  } else {
    toast(s, 'info', 'toast.captainNone');
  }
  s.captainVotes = null;
  if (hasPrelude(s)) {
    s.phase = 'prelude';
    preludeNext(s);
  } else {
    startNight(s);
  }
}

function dawnResolve(s: GameState) {
  const deaths: string[] = [];
  if (s.wolvesTarget && s.witch.healTarget !== s.wolvesTarget) deaths.push(s.wolvesTarget);
  if (s.witch.poisonTarget) deaths.push(s.witch.poisonTarget);
  for (const d of [...new Set(deaths)]) {
    die(s, d, d === s.wolvesTarget ? 'wolves' : 'poison');
  }
  s.witch = { ...s.witch, canAct: false };
  afterDeaths(s);
  checkWin(s);
  if (s.winner) return;
  revealDeaths(s);
}

function advancePhase(s: GameState, rng: Rng, byHost: boolean): ApplyResult {
  switch (s.phase) {
    case 'reveal': {
      // l'hôte force le passage
      afterReveal(s);
      return ok(s);
    }
    case 'captain': {
      finishCaptainElection(s, rng);
      return ok(s);
    }
    case 'prelude': {
      preludeNext(s);
      return ok(s);
    }
    case 'night': {
      // si tout le monde n'a pas agi : résolution partielle (cible au hasard si loups)
      if (s.step === 'wolves' && !s.wolvesConfirmed) {
        if (s.mode === 'admin') return err('advance.needVictim');
        const votes = Object.values(s.wolfVotes);
        const alive = aliveIds(s).filter((id) => s.players[id].role !== 'werewolf');
        s.wolvesTarget = votes.length
          ? votes[Math.floor(rng() * votes.length)]
          : alive[Math.floor(rng() * alive.length)] ?? null;
        s.wolvesConfirmed = true;
      }
      finishStep(s);
      return ok(s);
    }
    case 'dawn': {
      s.day += 1;
      s.phase = 'day';
      s.step = null;
      return ok(s);
    }
    case 'day': {
      s.phase = 'vote';
      s.votes = {};
      toast(s, 'vote', 'toast.voteStart');
      return ok(s);
    }
    case 'vote': {
      const res = tallyVotes(s, rng);
      if (res.target) {
        s.phase = 'execution';
        die(s, res.target, 'execution');
        afterDeaths(s);
        checkWin(s);
        if (s.winner) return ok(s);
        toast(s, 'death', 'toast.executed', {
          name: s.players[res.target].name,
          role: s.players[res.target].role,
          style: s.execution,
        });
      } else {
        s.phase = 'day';
        toast(s, 'info', 'toast.noExecution');
      }
      return ok(s);
    }
    case 'execution': {
      if (s.pendingHunter || s.pendingSuccessor) {
        s.phase = 'dawn';
        (s as any).pendingNext = 'night';
        return ok(s);
      }
      startNight(s);
      return ok(s);
    }
    case 'gameover':
      return ok(s, false);
    default:
      return err('advance.badPhase');
  }
}

function tallyVotes(s: GameState, rng: Rng): { target: string | null; counts: Record<string, number> } {
  const votes = s.votes ?? {};
  const counts: Record<string, number> = {};
  for (const voter of Object.keys(votes)) {
    const v = votes[voter];
    if (!v) continue;
    counts[v] = (counts[v] ?? 0) + (s.players[voter]?.captain ? 2 : 1);
  }
  const top = Math.max(0, ...Object.values(counts));
  let target: string | null = null;
  if (top > 0) {
    const tied = Object.keys(counts).filter((k) => counts[k] === top);
    if (tied.length === 1) target = tied[0];
  }
  s.voteResult = { target, counts, executed: !!target };
  s.votes = null;
  return { target, counts };
}
