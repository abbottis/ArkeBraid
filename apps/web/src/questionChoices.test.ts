import { describe, expect, it } from 'vitest';
import {
  addQuestionChoice,
  createQuestionChoice,
  questionChoiceValues,
  removeQuestionChoice,
  updateQuestionChoice,
} from './questionChoices.js';

function choices() {
  return [
    { id: 'a', number: 1, value: 'Alpha' },
    { id: 'b', number: 2, value: 'Beta' },
    { id: 'c', number: 3, value: 'Gamma' },
  ];
}

describe('question choices', () => {
  it('adds rows with stable ids and increasing label numbers', () => {
    const first = addQuestionChoice([]);
    const second = addQuestionChoice(first);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
    expect(first[0]!.number).toBe(1);
    expect(second[1]!.number).toBe(2);
    expect(second[1]!.id).not.toBe(first[0]!.id);
    expect(second[1]!.value).toBe('');
  });

  it('keeps existing label numbers when a row is appended', () => {
    const next = addQuestionChoice(choices());
    expect(next.map((choice) => choice.number)).toEqual([1, 2, 3, 4]);
  });

  it('updates a row by identity without changing its number', () => {
    const next = updateQuestionChoice(choices(), 'b', 'Beta edited');
    expect(next.find((choice) => choice.id === 'b')).toEqual({
      id: 'b',
      number: 2,
      value: 'Beta edited',
    });
    expect(next.map((choice) => choice.number)).toEqual([1, 2, 3]);
  });

  it('removes a middle row and keeps every remaining row identity', () => {
    const next = removeQuestionChoice(choices(), 'a');
    expect(next.choices.map((choice) => choice.id)).toEqual(['b', 'c']);
    expect(next.choices.map((choice) => choice.number)).toEqual([2, 3]);
    expect(next.choices.map((choice) => choice.value)).toEqual([
      'Beta',
      'Gamma',
    ]);
    // Focus follows the row that takes the removed row's place: old choice 2.
    expect(next.focusId).toBe('b');
  });

  it('focuses the previous row when the last row is removed', () => {
    const next = removeQuestionChoice(choices(), 'c');
    expect(next.focusId).toBe('b');
    expect(next.choices.map((choice) => choice.number)).toEqual([1, 2]);
  });

  it('asks for the add-choice control when no rows remain', () => {
    const next = removeQuestionChoice(
      [{ id: 'only', number: 5, value: 'Only' }],
      'only',
    );
    expect(next.choices).toEqual([]);
    expect(next.focusId).toBeNull();
  });

  it('maps row values back to the create payload shape', () => {
    expect(questionChoiceValues(choices())).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('creates a row with a fresh stable id', () => {
    const row = createQuestionChoice(choices());
    expect(row.id).toMatch(/^[0-9A-Za-z._:-]{8,128}$/);
    expect(['a', 'b', 'c']).not.toContain(row.id);
    expect(row.number).toBe(4);
  });
});
