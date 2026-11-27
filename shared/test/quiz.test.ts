import { describe, it, expect } from 'vitest';
import { validateQuiz, scoreAnswer, quizMeta, shuffleQuestions, Quiz, QuizQuestion } from '../src/quiz';

const okQ = (over: Partial<QuizQuestion> = {}): QuizQuestion => ({
  question: 'Q ?', options: ['a', 'b', 'c', 'd'], correct: 0, timeMs: 20000, ...over,
});
const okQuiz: Quiz = { id: 'linux', title: 'Linux', theme: 'terminal', questions: [okQ()] };

describe('validateQuiz', () => {
  it('accepte un quiz valide', () => expect(validateQuiz(okQuiz)).toBe(true));
  it('refuse un id invalide', () => expect(validateQuiz({ ...okQuiz, id: 'Linux!' })).toBe(false));
  it('refuse 0 question', () => expect(validateQuiz({ ...okQuiz, questions: [] })).toBe(false));
  it('refuse une réponse correcte hors bornes', () =>
    expect(validateQuiz({ ...okQuiz, questions: [okQ({ correct: 4 })] })).toBe(false));
  it('refuse timeMs hors bornes', () =>
    expect(validateQuiz({ ...okQuiz, questions: [okQ({ timeMs: 1000 })] })).toBe(false));
  it('refuse des options non uniques', () =>
    expect(validateQuiz({ ...okQuiz, questions: [okQ({ options: ['a', 'a'] })] })).toBe(false));
});

describe('scoreAnswer', () => {
  it('instantané et correct => 1000', () => expect(scoreAnswer(true, 0, 20000)).toBe(1000));
  it('à mi-temps => 500', () => expect(scoreAnswer(true, 10000, 20000)).toBe(500));
  it('à la limite => 0', () => expect(scoreAnswer(true, 20000, 20000)).toBe(0));
  it('après la limite => 0 (clamp)', () => expect(scoreAnswer(true, 99999, 20000)).toBe(0));
  it('faux => 0', () => expect(scoreAnswer(false, 100, 20000)).toBe(0));
  it('arrondit à l’entier', () => expect(scoreAnswer(true, 1234, 20000)).toBe(Math.round(1000 * (1 - 1234 / 20000))));
});

describe('quizMeta', () => {
  it('extrait les métadonnées', () =>
    expect(quizMeta(okQuiz)).toEqual({ id: 'linux', title: 'Linux', questionCount: 1, theme: 'terminal' }));
});

describe('shuffleQuestions', () => {
  const quiz: Quiz = {
    id: 'l',
    title: 'L',
    questions: Array.from({ length: 50 }, (_, i) => okQ({ question: `Q${i}` })),
  };
  it('retourne une permutation (mêmes questions)', () => {
    const s = shuffleQuestions(quiz.questions);
    expect(s.map((q) => q.question).sort()).toEqual(quiz.questions.map((q) => q.question).sort());
  });
  it('ne modifie pas le tableau source', () => {
    const before = quiz.questions.map((q) => q.question);
    shuffleQuestions(quiz.questions);
    expect(quiz.questions.map((q) => q.question)).toEqual(before);
  });
  it('change l’ordre avec une rng différente', () => {
    const s1 = shuffleQuestions(quiz.questions, () => 0.31);
    const s2 = shuffleQuestions(quiz.questions, () => 0.42);
    expect(s1.map((q) => q.question)).not.toEqual(s2.map((q) => q.question));
  });
  it('rng constante => déterministe et différent de l’ordre d’origine', () => {
    const s = shuffleQuestions(quiz.questions, () => 0);
    expect(s.map((q) => q.question)).not.toEqual(quiz.questions.map((q) => q.question));
    expect(new Set(s.map((q) => q.question)).size).toBe(50);
  });
});
