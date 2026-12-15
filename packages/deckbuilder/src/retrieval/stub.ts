/**
 * A `Classifier` for the tests: answers from a function of the text and the
 * question, counts its calls and the text it was shown, and never touches the
 * network.
 */
import type { Answer, Classification, Classifier, Question } from '@mtg-lab/cards/clef';

export interface StubClassifier extends Classifier {
  readonly states: string[];
}

/** A choice answer picking `choice` with probability `p`. */
export function choice(question: Question, pick: string, p: number): Answer {
  if (question.type !== 'choice') throw new Error('not a choice question');
  const rest = (1 - p) / Math.max(1, Object.keys(question.criteria).length - 1);
  return {
    type: 'choice',
    choice: pick,
    probabilities: Object.fromEntries(
      Object.keys(question.criteria).map((key) => [key, key === pick ? p : rest]),
    ),
    confidence: p,
  };
}

export function stubClassifier(
  answer: (id: string, question: Question, state: string) => Answer,
): StubClassifier {
  const states: string[] = [];
  return {
    states,
    classify(state, questions): Promise<Classification> {
      states.push(state);
      const answers = Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [id, answer(id, question, state)]),
      );
      return Promise.resolve({
        answers,
        usage: { inputTokens: 100, outputTokens: 0 },
        costUsd: 0.000_001,
      });
    },
  };
}
