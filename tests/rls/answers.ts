import type { Question } from '~/lib/question-types';

/** A valid answer to every question, so that validation never stops a save. */
export function answerAll(questions: Question[], text = 'made up') {
  const answer = (q: Question) => {
    switch (q.type) {
      case 'radio':
        return q.config.options[0]!.value;
      case 'likert':
        return String(q.config.min);
      case 'checkbox-group':
        return [q.config.options[0]!.value];
      case 'competency-rubric-row':
        return { rating: 'ready', notes: text };
      default:
        return text;
    }
  };
  return Object.fromEntries(questions.map((q) => [q.id, answer(q)]));
}
