import { describe, it, expect } from 'vitest';
import {
  apply,
  createState,
  suggestDeck,
  checkDeck,
  project,
  GameState,
  GameConfig,
  Action,
  RoleId,
} from '../src/index';

// PRNG déterministe (mulberry32)
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Config de base : deck ajusté automatiquement pour N joueurs */
function baseConfig(n = 8, over: Partial<GameConfig> = {}): GameConfig {
  const d: Record<RoleId, number> = {
    villager: 0,
    werewolf: 2,
    seer: 1,
    witch: 1,
    hunter: 0,
    cupid: 0,
    littlegirl: 0,
    thief: 0,
    ...(over.deck ?? {}),
  };
  const fixed = d.werewolf + d.seer + d.witch + d.hunter + d.cupid + d.littlegirl + d.thief;
  const target = n + (d.thief > 0 ? 2 : 0);
  d.villager = target - fixed;
  const { deck: _d, ...rest } = over;
  return {
    lang: 'fr',
    mode: 'auto',
    execution: 'gallows',
    deck: d,
    timers: { night: 40, day: 150, vote: 45, wolves: 50 },
    spyCatchChance: 0.2,
    autoAdvance: true,
    captain: false,
    ...rest,
    deck: d,
  };
}

function mkGame(n: number, cfg: GameConfig, seed = 42): { state: GameState; r: () => number } {
  const r = rng(seed);
  let s = createState('TEST', 'Hôte');
  s = apply(s, { t: 'join', id: 'p0', name: 'Hôte' }, r).state!;
  for (let i = 1; i < n; i++) s = apply(s, { t: 'join', id: `p${i}`, name: `Joueur ${i}` }, r).state!;
  s = apply(s, { t: 'start', id: 'p0', config: cfg }, r).state!;
  return { state: s, r };
}

function act(s: GameState, a: Action, r: () => number): GameState {
  const res = apply(s, a, r);
  if (!res.ok) throw new Error(`action ${a.t} refusée: ${res.error}`);
  return res.state!;
}

function readyAll(s: GameState, r: () => number): GameState {
  let g = 0;
  while (s.phase === 'reveal' && g++ < 5) {
    for (const id of s.order) s = act(s, { t: 'ready_next', id }, r);
  }
  return s;
}

/** Fait avancer la partie jusqu'au prochain "night" (après révélation / préliminaires) */
function toNight(s: GameState, r: () => number): GameState {
  let guard = 0;
  while (s.phase !== 'night' && guard++ < 50) {
    if (s.phase === 'reveal') s = readyAll(s, r);
    else if (s.phase === 'captain') {
      const alive = s.order.filter((id) => s.players[id].alive);
      for (const id of alive) {
        const t = alive.find((x) => x !== id)!;
        s = act(s, { t: 'captain_vote', id, target: t }, r);
      }
    } else if (s.phase === 'prelude') {
      const thief = s.order.find((id) => s.players[id].role === 'thief' && s.players[id].alive);
      const cupid = s.order.find((id) => s.players[id].role === 'cupid' && s.players[id].alive && !s.loverIds);
      if (thief && !(s as any).thiefDone) {
        s = act(s, { t: 'thief_choose', id: thief, card: 'keep' }, r);
      } else if (cupid) {
        const alive = s.order.filter((id) => s.players[id].alive);
        s = act(s, { t: 'cupid_pick', id: cupid, a: alive[0], b: alive[1] }, r);
      } else {
        s = act(s, { t: 'host_next', id: s.order[0] }, r);
      }
    } else {
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    }
  }
  return s;
}

/** Les loups votent leur cible (un non-loup vivant au hasard) */
function wolvesKill(s: GameState, r: () => number, target?: string): GameState {
  const wolves = s.order.filter((id) => s.players[id].role === 'werewolf' && s.players[id].alive);
  for (const w of wolves) {
    if (s.step !== 'wolves') return s;
    const candidates = s.order.filter((id) => s.players[id].alive && s.players[id].role !== 'werewolf');
    const t = target ?? candidates[Math.floor(r() * candidates.length)];
    s = act(s, { t: 'wolf_kill', id: w, target: t }, r);
  }
  return s;
}

function seerStep(s: GameState, r: () => number): GameState {
  const seer = s.order.find((id) => s.players[id].role === 'seer' && s.players[id].alive);
  if (!seer) return s;
  const targets = s.order.filter((id) => s.players[id].alive && id !== seer);
  return act(s, { t: 'seer_probe', id: seer, target: targets[0] }, r);
}

function endNight(s: GameState, r: () => number): GameState {
  if (s.phase !== 'night' || s.step !== 'witch') return s;
  return act(s, { t: 'host_next', id: s.order[0] }, r);
}

/** Botte : joue une nuit complète puis avance */
function playNight(s: GameState, r: () => number, opts: { witchHeal?: boolean } = {}): GameState {
  let guard = 0;
  while (s.phase !== 'day' && s.phase !== 'gameover' && guard++ < 60) {
    if (s.phase === 'night') {
      const step = s.step;
      if (step === 'wolves') {
        const little = s.order.find((id) => s.players[id].role === 'littlegirl' && s.players[id].alive);
        if (little && !(s as any)._spied) s = act(s, { t: 'littlegirl_spy', id: little }, r);
        s = wolvesKill(s, r);
        if (!s.wolvesTarget) s = act(s, { t: 'host_next', id: s.order[0] }, r);
      } else if (step === 'seer') {
        s = seerStep(s, r);
      } else if (step === 'witch') {
        const witch = s.order.find((id) => s.players[id].role === 'witch' && s.players[id].alive);
        if (witch && opts.witchHeal && !s.witch.healUsed && s.wolvesTarget) {
          s = act(s, { t: 'witch_heal', id: witch }, r);
        }
        s = act(s, { t: 'host_next', id: s.order[0] }, r);
      } else {
        s = act(s, { t: 'host_next', id: s.order[0] }, r);
      }
    } else if (s.phase === 'dawn') {
      if (s.pendingHunter) {
        const alive = s.order.filter((id) => s.players[id].alive && id !== s.pendingHunter);
        s = act(s, { t: 'hunter_shoot', id: s.pendingHunter, target: alive[0] }, r);
        continue;
      }
      if (s.pendingSuccessor) {
        const alive = s.order.filter((id) => s.players[id].alive);
        s = act(s, { t: 'captain_successor', id: s.pendingSuccessor, target: alive[0] }, r);
        continue;
      }
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    } else {
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    }
  }
  return s;
}

function playDay(s: GameState, r: () => number): GameState {
  let guard = 0;
  while (s.phase !== 'night' && s.phase !== 'gameover' && guard++ < 30) {
    if (s.phase === 'reveal') {
      for (const id of s.order) s = act(s, { t: 'ready_next', id }, r);
    } else if (s.phase === 'prelude') {
      const thief = s.order.find((id) => s.players[id].role === 'thief' && s.players[id].alive);
      const cupid = s.order.find((id) => s.players[id].role === 'cupid' && s.players[id].alive && !s.loverIds);
      if (thief && !(s as any).thiefDone) {
        s = act(s, { t: 'thief_choose', id: thief, card: 'keep' }, r);
      } else if (cupid) {
        const alive = s.order.filter((id) => s.players[id].alive);
        s = act(s, { t: 'cupid_pick', id: cupid, a: alive[0], b: alive[1] }, r);
      } else {
        s = act(s, { t: 'host_next', id: s.order[0] }, r);
      }
    } else if (s.phase === 'captain') {
      const alive = s.order.filter((id) => s.players[id].alive);
      for (const id of alive) {
        const t = alive.find((x) => x !== id)!;
        s = act(s, { t: 'captain_vote', id, target: t }, r);
      }
    } else if (s.phase === 'day') {
      const alive = s.order.filter((id) => s.players[id].alive);
      for (const id of alive.slice(0, 2)) {
        const res = apply(s, { t: 'chat', id, text: 'hmm...' }, r);
        if (res.ok) s = res.state!;
      }
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    } else if (s.phase === 'vote') {
      const alive = s.order.filter((id) => s.players[id].alive);
      for (const id of alive) {
        const others = alive.filter((x) => x !== id);
        s = act(s, { t: 'vote', id, target: others[Math.floor(r() * others.length)] }, r);
      }
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    } else if (s.phase === 'execution' || s.phase === 'dawn') {
      if (s.phase === 'dawn') {
        if (s.pendingHunter) {
          const alive = s.order.filter((id) => s.players[id].alive && id !== s.pendingHunter);
          s = act(s, { t: 'hunter_shoot', id: s.pendingHunter, target: alive[0] }, r);
          continue;
        }
        if (s.pendingSuccessor) {
          const alive = s.order.filter((id) => s.players[id].alive);
          s = act(s, { t: 'captain_successor', id: s.pendingSuccessor, target: alive[0] }, r);
          continue;
        }
      }
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    } else {
      s = act(s, { t: 'host_next', id: s.order[0] }, r);
    }
  }
  return s;
}

describe('deck', () => {
  it('suggère un deck équilibré et valide', () => {
    for (const n of [5, 6, 7, 8, 10, 12, 14, 16, 18]) {
      const d = suggestDeck(n, { seer: true, witch: true, hunter: true, cupid: true, littlegirl: true, thief: true });
      const check = checkDeck(d, n);
      expect(check.ok, `n=${n} err=${check.error}`).toBe(true);
      expect(d.werewolf, `n=${n}`).toBeGreaterThan(0);
    }
  });
  it('refuse un deck qui ne correspond pas au nombre de joueurs', () => {
    const d = baseConfig(8).deck;
    expect(checkDeck(d, 7).ok).toBe(false); // 8 cartes pour 7 joueurs
    const d2 = { ...d, werewolf: 0 };
    expect(checkDeck(d2, 8).ok).toBe(false); // pas de loup
  });
});

describe('simulation complète', () => {
  it('joue des parties entières avec un deck complet, sans blocage', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const n = 6 + (seed % 9); // 6..14
      const cfg = baseConfig(n, {
        deck: suggestDeck(n, { seer: true, witch: true, hunter: true, cupid: true, littlegirl: true, thief: true }),
      });
      let s = mkGame(n, cfg, seed).state;
      const r2 = rng(seed * 7000);
      let guard = 0;
      while (s.phase !== 'gameover' && guard++ < 500) {
        if (s.phase === 'night') s = playNight(s, r2, { witchHeal: seed % 2 === 0 });
        else if (['day', 'vote', 'execution', 'dawn', 'reveal', 'prelude', 'captain'].includes(s.phase))
          s = playDay(s, r2);
        else if (s.phase === 'lobby' || s.phase === 'setup') break;
        else s = act(s, { t: 'host_next', id: s.order[0] }, r2);
      }
      expect(s.phase, `seed=${seed} bloqué en ${s.phase}`).toBe('gameover');
      expect(s.winner).toBeTruthy();
      for (const id of s.order) {
        const p = s.players[id];
        if (p.deadRevealed) expect(p.alive).toBe(false);
      }
    }
  });
});

describe('rôles', () => {
  it('la voyante découvre le vrai rôle (sans fuite)', () => {
    const { state, r } = mkGame(6, baseConfig(6));
    let s = state;
    s = toNight(s, r);
    const seer = s.order.find((id) => s.players[id].role === 'seer')!;
    const target = s.order.find((id) => id !== seer && s.players[id].alive)!;
    const other = s.order.find((id) => id !== seer && id !== target && s.players[id].alive)!;
    // les loups tuent quelqu'un d'autre pour que cible et témoin restent vivants
    const killVictim = s.order.find(
      (id) => s.players[id].alive && id !== seer && id !== target && id !== other,
    )!;
    s = wolvesKill(s, r, killVictim);
    s = act(s, { t: 'seer_probe', id: seer, target }, r);
    expect(s.seerResult).toEqual({ player: target, role: s.players[target].role });
    const view = project(s, other);
    expect(view.seerResult).toBeNull();
    expect(view.players.find((p) => p.id === target)?.role).toBeNull();
  });

  it('la sorcière peut soigner la victime des loups', () => {
    const { state, r } = mkGame(6, baseConfig(6));
    let s = state;
    s = toNight(s, r);
    const wolves = s.order.filter((id) => s.players[id].role === 'werewolf');
    const witch = s.order.find((id) => s.players[id].role === 'witch')!;
    const victim = s.order.find((id) => !wolves.includes(id) && id !== witch)!;
    s = wolvesKill(s, r, victim);
    s = seerStep(s, r);
    s = act(s, { t: 'witch_heal', id: witch }, r);
    s = endNight(s, r);
    expect(s.phase).toBe('day');
    expect(s.players[victim].alive).toBe(true);
    expect(s.deaths).not.toContain(victim);
  });

  it('le chasseur tire en mourant', () => {
    const cfg = baseConfig(7, {
      deck: { villager: 0, werewolf: 2, seer: 1, witch: 0, hunter: 1, cupid: 0, littlegirl: 0, thief: 0 },
    });
    const { state, r } = mkGame(7, cfg);
    let s = state;
    s = toNight(s, r);
    const hunter = s.order.find((id) => s.players[id].role === 'hunter')!;
    s = wolvesKill(s, r, hunter);
    s = seerStep(s, r);
    expect(s.pendingHunter).toBe(hunter); // à l'aube, il doit tirer
    const target = s.order.find((id) => s.players[id].alive && id !== hunter)!;
    s = act(s, { t: 'hunter_shoot', id: hunter, target }, r);
    expect(s.players[target].alive).toBe(false);
    expect(s.players[hunter].alive).toBe(false);
    expect(s.phase).toBe('day');
  });

  it('les amoureux meurent de chagrin', () => {
    const cfg = baseConfig(8, {
      deck: { villager: 0, werewolf: 2, seer: 1, witch: 0, hunter: 0, cupid: 1, littlegirl: 0, thief: 0 },
    });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    s = readyAll(s, r);
    expect(s.phase).toBe('prelude');
    const cupid = s.order.find((id) => s.players[id].role === 'cupid')!;
    const nonWolves = s.order.filter(
      (id) => s.players[id].role !== 'werewolf' && s.players[id].role !== 'cupid',
    );
    // cupidon choisit 2 villageois connus (test contrôlé)
    s = act(s, { t: 'cupid_pick', id: cupid, a: nonWolves[0], b: nonWolves[1] }, r);
    expect(s.loverIds).toBeTruthy();
    const [a, b] = s.loverIds!;
    const wolves = s.order.filter((id) => s.players[id].role === 'werewolf');
    for (const w of wolves) s = act(s, { t: 'wolf_kill', id: w, target: a }, r);
    s = seerStep(s, r);
    s = endNight(s, r);
    expect(s.players[a].alive).toBe(false);
    expect(s.players[b].alive).toBe(false); // chagrin
  });

  it('élection du capitaine et voix double', () => {
    const cfg = baseConfig(8, { captain: true });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    s = toNight(s, r); // passe par l'élection
    expect(s.captainId).toBeTruthy();
    s = playNight(s, r);
    expect(s.phase).toBe('day');
    const alive = s.order.filter((id) => s.players[id].alive);
    const cap = s.captainId!;
    const x = alive.find((id) => id !== cap)!;
    const y = alive.find((id) => id !== cap && id !== x)!;
    const others = alive.filter((id) => id !== cap && id !== x && id !== y);
    s = act(s, { t: 'host_next', id: s.order[0] }, r); // → vote
    expect(s.phase).toBe('vote');
    s = act(s, { t: 'vote', id: cap, target: x }, r);
    s = act(s, { t: 'vote', id: others[0], target: x }, r);
    s = act(s, { t: 'vote', id: y, target: x }, r);
    s = act(s, { t: 'vote', id: others[1], target: y }, r);
    s = act(s, { t: 'host_next', id: s.order[0] }, r);
    expect(s.phase).toBe('execution');
    expect(s.players[x].alive).toBe(false); // 3+1(voix double) vs 1
  });

  it('le voleur voit les cartes du centre et peut échanger', () => {
    const cfg = baseConfig(8, {
      deck: suggestDeck(8, { seer: true, witch: true, hunter: false, cupid: false, littlegirl: false, thief: true }),
    });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    expect(s.centerCards?.length).toBe(2);
    const thief = s.order.find((id) => s.players[id].role === 'thief')!;
    s = readyAll(s, r);
    expect(s.phase).toBe('prelude');
    const before = s.players[thief].role;
    s = act(s, { t: 'thief_choose', id: thief, card: 'keep' }, r);
    expect(s.players[thief].role).toBe(before);
  });

  it('la petite fille surprise meurt à la place de la victime', () => {
    const cfg = baseConfig(8, {
      spyCatchChance: 1,
      deck: { villager: 0, werewolf: 2, seer: 1, witch: 0, hunter: 0, cupid: 0, littlegirl: 1, thief: 0 },
    });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    s = toNight(s, r);
    const little = s.order.find((id) => s.players[id].role === 'littlegirl')!;
    s = act(s, { t: 'littlegirl_spy', id: little }, r); // AVANT le vote des loups
    expect(s.wolvesTarget).toBe(little);
    s = wolvesKill(s, r);
    s = seerStep(s, r);
    s = endNight(s, r);
    expect(s.players[little].alive).toBe(false);
  });
});

describe('mode admin (MJ humain)', () => {
  it('le MJ pilote la nuit et les votes', () => {
    const cfg = baseConfig(8, { mode: 'admin' });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    s = readyAll(s, r);
    expect(s.phase).toBe('night');
    const victim = s.order.find((id) => s.players[id].role !== 'werewolf')!;
    s = act(s, { t: 'admin_victim', id: s.order[0], target: victim }, r);
    expect(s.step).toBe('seer');
    const target = s.order.find((id) => id !== victim && s.players[id].alive)!;
    s = act(s, { t: 'admin_seer', id: s.order[0], target }, r);
    expect(s.step).toBe('witch');
    s = act(s, { t: 'host_next', id: s.order[0] }, r);
    expect(s.phase).toBe('day');
    const alive = s.order.filter((id) => s.players[id].alive);
    s = act(s, { t: 'host_next', id: s.order[0] }, r);
    expect(s.phase).toBe('vote');
    for (const v of alive) {
      const tgt = alive.find((x) => x !== v)!;
      s = act(s, { t: 'admin_vote', id: s.order[0], voter: v, target: tgt }, r);
    }
    s = act(s, { t: 'host_next', id: s.order[0] }, r);
    expect(['execution', 'day', 'gameover']).toContain(s.phase);
  });

  it("l'admin voit tout dans sa projection mais pas les joueurs", () => {
    const cfg = baseConfig(8, { mode: 'admin' });
    const { state, r } = mkGame(8, cfg);
    let s = state;
    s = readyAll(s, r);
    const adminView = project(s, s.order[0]);
    expect(adminView.isAdminView).toBe(true);
    expect(adminView.players.every((p) => p.role !== null)).toBe(true);
    const playerView = project(s, s.order[1]);
    expect(playerView.isAdminView).toBe(false);
    expect(playerView.players.filter((p) => p.role !== null).length).toBe(1); // lui-même seulement
  });
});
