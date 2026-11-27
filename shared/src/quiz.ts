// Logique pure du quiz (types, validation, scoring). ZÉRO dépendance — partagée serveur/client.

export interface QuizQuestion {
  question: string;
  options: string[];
  correct: number;     // index de la bonne réponse dans options
  timeMs: number;      // temps limite (5000..120000)
  explain?: string;    // affichée après révélation
}

export interface Quiz {
  id: string;          // slug unique, ex. 'linux'
  title: string;
  theme?: string;      // icône galerie (portal)
  questions: QuizQuestion[];
}

export interface QuizMeta {
  id: string;
  title: string;
  questionCount: number;
  theme: string;
}

export const QUIZ_TIME_MIN = 5000;
export const QUIZ_TIME_MAX = 120000;
export const QUIZ_OPTIONS_MIN = 2;
export const QUIZ_OPTIONS_MAX = 4;

export function validateQuiz(q: unknown): q is Quiz {
  if (!q || typeof q !== 'object') return false;
  const z = q as Record<string, unknown>;
  if (typeof z.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(z.id)) return false;
  if (typeof z.title !== 'string' || z.title.length < 1 || z.title.length > 120) return false;
  if (!Array.isArray(z.questions) || z.questions.length < 1 || z.questions.length > 50) return false;
  for (const item of z.questions) {
    if (!item || typeof item !== 'object') return false;
    const x = item as Record<string, unknown>;
    if (typeof x.question !== 'string' || x.question.length < 1 || x.question.length > 300) return false;
    if (!Array.isArray(x.options) || x.options.length < QUIZ_OPTIONS_MIN || x.options.length > QUIZ_OPTIONS_MAX) return false;
    const opts = x.options as unknown[];
    if (opts.some((o) => typeof o !== 'string' || o.length < 1 || o.length > 80)) return false;
    if (new Set(opts).size !== opts.length) return false; // options uniques
    if (typeof x.correct !== 'number' || !Number.isInteger(x.correct) || x.correct < 0 || x.correct >= opts.length) return false;
    if (typeof x.timeMs !== 'number' || x.timeMs < QUIZ_TIME_MIN || x.timeMs > QUIZ_TIME_MAX) return false;
    if (x.explain !== undefined && (typeof x.explain !== 'string' || x.explain.length > 500)) return false;
  }
  if (z.theme !== undefined && typeof z.theme !== 'string') return false;
  return true;
}

export function quizMeta(q: Quiz): QuizMeta {
  return { id: q.id, title: q.title, questionCount: q.questions.length, theme: q.theme ?? 'quiz' };
}

/** Points Kahoot : correct => 1000 * (1 - tempsRéponse/tempsQuestion), arrondi, borné [0,1000]. */
export function scoreAnswer(correct: boolean, elapsedMs: number, timeMs: number): number {
  if (!correct || timeMs <= 0) return 0;
  const t = Math.min(Math.max(elapsedMs, 0), timeMs);
  return Math.round(1000 * (1 - t / timeMs));
}

/**
 * Fisher-Yates : retourne une copie mélangée (ordre des questions différent à chaque session).
 * `rng` injectable pour les tests ; Math.random par défaut.
 */
export function shuffleQuestions<T>(arr: readonly T[], rng: () => number = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Projection d'état envoyée aux clients (aucun secret autre qu'en phase reveal). */
export type QBoardEntry = { pid: string; name: string; score: number };

export type QProjection =
  | { t: 'lobby'; code: string; quizTitle: string; qCount: number; players: { name: string }[]; host: boolean; pid: string }
  | { t: 'question'; index: number; total: number; question: string; options: string[]; timeMs: number; endsAt: number; answered: number; players: number; yourAnswer: number | null; host: boolean; pid: string }
  | { t: 'reveal'; index: number; total: number; correct: number; counts: number[]; options: string[]; gains: Record<string, number>; yourAnswer: number | null; yourGain: number; explain?: string; host: boolean; pid: string }
  | { t: 'scoreboard'; index: number; total: number; board: QBoardEntry[]; host: boolean; pid: string }
  | { t: 'podium'; board: QBoardEntry[]; host: boolean; pid: string }
  | { t: 'ended'; board: QBoardEntry[]; host: boolean; pid: string; quit?: boolean; report?: string | null };
