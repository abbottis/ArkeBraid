import { newIdempotencyKey, type QuestionChoice } from './drafts.js';

/**
 * Pure helpers for the question create form's choice rows.
 *
 * Rows are identified by a stable `id` and keep their original label
 * `number`. Removing a row therefore never renames or re-identifies the
 * remaining rows, and focus can follow the row that takes the removed row's
 * place.
 */

export function createQuestionChoice(
  choices: readonly QuestionChoice[],
): QuestionChoice {
  const number =
    choices.reduce((max, choice) => Math.max(max, choice.number), 0) + 1;
  return { id: newIdempotencyKey(), number, value: '' };
}

export function addQuestionChoice(
  choices: readonly QuestionChoice[],
): QuestionChoice[] {
  return [...choices, createQuestionChoice(choices)];
}

export function updateQuestionChoice(
  choices: readonly QuestionChoice[],
  id: string,
  value: string,
): QuestionChoice[] {
  return choices.map((choice) =>
    choice.id === id ? { ...choice, value } : choice,
  );
}

export interface RemovedQuestionChoices {
  choices: QuestionChoice[];
  /**
   * Stable id of the row to focus after removal. `null` means no rows remain
   * and the caller should focus the add-choice control.
   */
  focusId: string | null;
}

export function removeQuestionChoice(
  choices: readonly QuestionChoice[],
  id: string,
): RemovedQuestionChoices {
  const index = choices.findIndex((choice) => choice.id === id);
  if (index < 0) return { choices: [...choices], focusId: null };
  const remaining = choices.filter((choice) => choice.id !== id);
  const focus = remaining[Math.min(index, remaining.length - 1)];
  return { choices: remaining, focusId: focus?.id ?? null };
}

export function questionChoiceValues(
  choices: readonly QuestionChoice[],
): string[] {
  return choices.map((choice) => choice.value);
}
