import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { validateQuiz } from '../src/quiz';

// Garde-fou : le quiz déployé doit rester valide (règle métier des 50 questions).
describe('server/quizzes/linux.json', () => {
  const raw = fs.readFileSync(new URL('../../server/quizzes/linux.json', import.meta.url), 'utf8');
  const quiz = JSON.parse(raw);
  it('est valide (validateQuiz)', () => {
    expect(validateQuiz(quiz)).toBe(true);
  });
  it('contient exactement 50 questions', () => {
    expect(quiz.questions.length).toBe(50);
  });
  it('a des questions et des options uniques', () => {
    const qs = quiz.questions.map((q: { question: string }) => q.question);
    expect(new Set(qs).size).toBe(50);
    let ok = true;
    for (const q of quiz.questions) {
      if (new Set(q.options).size !== q.options.length) ok = false;
    }
    expect(ok).toBe(true);
  });
});
