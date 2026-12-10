import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeGuidedStarterCode } from '../starterCodeScaffold';
import { sanitizeExerciseForLearner } from '../practiceSelector';
import type { PracticeExerciseFull } from '../../../shared/types';

test('synthesizeGuidedStarterCode generates Dometrain-style Pydantic scaffold with TODOs and self-check', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Build a RAG Payload Validator',
    prompt:
      "Implement a Pydantic model named 'SearchQueryPayload' that validates an incoming search query string, top_k integer (default 5), and a list of authorized filters.",
    instructions: [
      'Model successfully validates valid query dictionaries',
      'Raises ValidationError when top_k is outside acceptable bounds',
    ],
    subject: 'FastAPI for AI Engineering',
    lessonTitle: 'Review Python data structures and typing for API payloads',
  });

  assert.match(code, /from pydantic import BaseModel, Field, ValidationError/);
  assert.match(code, /class SearchQueryPayload\(BaseModel\):/);
  assert.match(code, /# TODO \(Step 1\/2\): Model successfully validates valid query dictionaries/);
  assert.match(code, /# TODO \(Step 2\/2\): Raises ValidationError when top_k is outside acceptable bounds/);
  assert.match(code, /if __name__ == "__main__":/);
});

test('synthesizeGuidedStarterCode generates TypeScript scaffold with interface, function, and TODOs', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'typescript',
    title: 'Implement Rate Limiter',
    prompt: "Create a function 'checkLimit' accepting a 'RateLimitRequest' payload.",
    instructions: [
      'Allow requests under the configured threshold',
      'Reject requests once window quota is exceeded',
    ],
  });

  assert.match(code, /export interface RateLimitRequest/);
  assert.match(code, /export function checkLimit/);
  assert.match(code, /\/\/ TODO \(Step 1\/2\): Allow requests under the configured threshold/);
  assert.match(code, /\/\/ TODO \(Step 2\/2\): Reject requests once window quota is exceeded/);
});

test('sanitizeExerciseForLearner hydrates guided starterCode when missing on code_writing exercises', () => {
  const baseExercise: PracticeExerciseFull = {
    id: 'chal-py-1',
    mode: 'guided',
    difficulty: 'Intermediate',
    format: 'code_writing',
    title: 'Build a RAG Payload Validator',
    prompt: "Implement a Pydantic model named 'SearchQueryPayload'.",
    instructions: ['Define fields with constraints', 'Handle invalid payloads'],
    estimatedMinutes: 10,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'PY-101',
    targetCompetencyTitle: 'Python Typing',
    selectionRationale: 'test',
    patternFingerprint: 'fp-1',
    codeLanguage: 'python',
    hints: [],
    expectedAnswer: 'hidden',
    rubricCriteria: [],
    partialCreditGuidance: 'partial',
    referenceSolution: 'hidden solution',
    explanation: 'hidden explanation',
    generatedByModel: 'test',
    generatedAt: '2026-12-08T00:00:00Z',
  };

  const pub = sanitizeExerciseForLearner(baseExercise, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });

  assert.ok(pub && pub.starterCode && pub.starterCode.includes('class SearchQueryPayload(BaseModel):'));
  assert.ok(pub.starterCode.includes('# TODO (Step 1/2):'));

  const withCustomStarter = sanitizeExerciseForLearner(
    { ...baseExercise, starterCode: '# Custom author starter\ndef custom():\n    pass' },
    { currentHintIndex: 0, workedSolutionRevealed: false, submitted: false }
  );
  assert.equal(
    withCustomStarter?.starterCode,
    '# Custom author starter\ndef custom():\n    pass'
  );
});
