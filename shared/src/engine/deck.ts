import { RoleId } from './types';

/** Nombre de loups recommandé selon le nombre de joueurs */
export function suggestWolves(n: number): number {
  if (n <= 6) return 1;
  if (n <= 11) return 2;
  if (n <= 15) return 3;
  return 4;
}

export interface DeckOptions {
  seer: boolean;
  witch: boolean;
  hunter: boolean;
  cupid: boolean;
  littlegirl: boolean;
  thief: boolean;
}

/** Suggère une composition équilibrée pour N joueurs et les rôles activés */
export function suggestDeck(n: number, opts: DeckOptions): Record<RoleId, number> {
  const deck: Record<RoleId, number> = {
    villager: 0,
    werewolf: 0,
    seer: 0,
    witch: 0,
    hunter: 0,
    cupid: 0,
    littlegirl: 0,
    thief: 0,
  };
  const wolves = Math.min(suggestWolves(n), Math.max(1, n - 1));
  deck.werewolf = wolves;
  // priorité d'importance : voyante, sorcière, chasseur, cupidon, petite fille, voleur
  const wanted: { role: RoleId; min: number }[] = [
    { role: 'seer', min: 5 },
    { role: 'witch', min: 6 },
    { role: 'hunter', min: 7 },
    { role: 'cupid', min: 7 },
    { role: 'littlegirl', min: 7 },
    { role: 'thief', min: 7 },
  ];
  let count = 0;
  let villagerFloor = n - wolves - 1; // il faut au moins 1 villageois
  for (const w of wanted) {
    if (!(opts as any)[w.role]) continue;
    if (n < w.min) continue;
    if (count >= villagerFloor) break;
    deck[w.role] = 1;
    count++;
  }
  deck.villager = n - wolves - count;
  if (deck.thief > 0) deck.villager += 2; // 2 cartes villageois supplémentaires au centre
  return deck;
}

export interface DeckCheck {
  ok: boolean;
  error?: string;
}

/** Valide qu'un deck correspond exactement à N joueurs (voleur => +2 villageois "au centre") */
export function checkDeck(deck: Record<RoleId, number>, n: number): DeckCheck {
  let total = 0;
  for (const r of Object.keys(deck) as RoleId[]) {
    const v = deck[r] ?? 0;
    if (v < 0 || !Number.isInteger(v)) return { ok: false, error: 'deck.negative' };
    total += v;
  }
  const thiefActive = (deck.thief ?? 0) > 0;
  const expected = thiefActive ? n + 2 : n;
  if (total !== expected) return { ok: false, error: 'deck.mismatch' };
  if (deck.werewolf === 0) return { ok: false, error: 'deck.noWolf' };
  if (deck.werewolf >= n) return { ok: false, error: 'deck.allWolf' };
  // Pas plus de loups que de villageois au départ (sinon partie morte-née)
  if (deck.werewolf > n - deck.werewolf) return { ok: false, error: 'deck.wolfMajority' };
  return { ok: true };
}

/** Construit le paquet complet (avec les 2 cartes du centre si voleur) */
export function buildDeck(deck: Record<RoleId, number>): RoleId[] {
  const cards: RoleId[] = [];
  for (const r of Object.keys(deck) as RoleId[]) {
    for (let i = 0; i < (deck[r] ?? 0); i++) cards.push(r);
  }
  return cards;
}
