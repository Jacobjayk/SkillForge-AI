import { transformSync } from 'esbuild';
import type {
  ChallengeExpectedExample,
  ChallengeRuntimeRequirements,
  ChallengeTestCasePublic,
  Exercise,
  LabLanguage,
  LearningPath,
  Lesson,
} from '../../shared/types';
import {
  extractStarterCodeAndCleanPrompt,
  extractTargetSignatureFromCode,
  extractTodoLocations,
  splitStructuredCriteria,
} from '../../shared/challengeUtils';
import { synthesizeGuidedStarterCode } from './starterCodeScaffold';

export interface StarterCodeValidationResult {
  valid: boolean;
  errors: string[];
}

export interface NormalizedChallengeTask {
  prompt: string;
  starterCode?: string;
  instructions: string[];
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  testCases: ChallengeTestCasePublic[];
  todoLocations: string[];
  runtimeRequirements?: ChallengeRuntimeRequirements;
}

function unescapeInlineNewlines(raw: string): string {
  const norm = raw.replace(/\r\n/g, '\n');
  if (!norm.includes('\n') && norm.includes('\\n')) {
    return norm
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '  ');
  }
  return norm;
}

/**
 * Repairs safe, mechanical starter-code defects before validation:
 * - strips wrapping markdown code fences
 * - unescapes single-line escaped `\n` newlines
 * - turns accidental uncommented `- ...` / `* ...` / `• ...` prose bullets into valid comments
 * - replaces deprecated `datetime.utcnow()` calls with `datetime.now(timezone.utc)`
 */
export function repairStarterCode(
  code: string,
  language: LabLanguage
): string {
  let repaired = unescapeInlineNewlines(code ?? '').trim();
  if (!repaired) return '';

  const fenceMatch = repaired.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```$/);
  if (fenceMatch) {
    repaired = fenceMatch[1].trim();
  }

  const commentPrefix = language === 'python' ? '#' : '//';
  const lines = repaired.split('\n').map((line) => {
    const bulletMatch = line.match(/^(\s*)([-*•]\s+[A-Za-z0-9"'`(].*)$/);
    if (bulletMatch) {
      return `${bulletMatch[1]}${commentPrefix} ${bulletMatch[2]}`;
    }
    const bareTodoMatch = line.match(/^(\s*)(TODO\b.*)$/i);
    if (bareTodoMatch) {
      return `${bareTodoMatch[1]}${commentPrefix} ${bareTodoMatch[2]}`;
    }
    return line;
  });
  repaired = lines.join('\n');

  if (language === 'python' && repaired.includes('datetime.utcnow()')) {
    repaired = repaired.replace(/datetime\.utcnow\(\)/g, 'datetime.now(timezone.utc)');
    if (
      /from datetime import datetime\b/.test(repaired) &&
      !/from datetime import [^\n]*timezone\b/.test(repaired)
    ) {
      repaired = repaired.replace(
        /from datetime import datetime\b/,
        'from datetime import datetime, timezone'
      );
    }
  }

  return repaired;
}

function validatePythonSyntax(code: string): string[] {
  const errors: string[] = [];

  if (/\b(?:async\s+)?def\s+__main__\s*\(/.test(code)) {
    errors.push('Invalid entry function name "__main__"; use "if __name__ == \\"__main__\\":".');
  }

  const lines = code.split('\n');
  let stringDelim: '"""' | "'''" | '"' | "'" | null = null;
  const bracketStack: Array<{ ch: string; line: number }> = [];
  const matchingClose: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  const isCodeLineArray: boolean[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const line = lines[idx];
    const startedInString = stringDelim !== null;
    let hadCodeTokens = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];

      if (stringDelim) {
        if (stringDelim.length === 3) {
          if (line.slice(i, i + 3) === stringDelim) {
            stringDelim = null;
            i += 2;
          }
        } else {
          if (ch === '\\') {
            i++;
            continue;
          }
          if (ch === stringDelim) {
            stringDelim = null;
          }
        }
        continue;
      }

      if (ch === '#') {
        break;
      }

      if (line.slice(i, i + 3) === '"""' || line.slice(i, i + 3) === "'''") {
        stringDelim = line.slice(i, i + 3) as '"""' | "'''";
        hadCodeTokens = true;
        i += 2;
        continue;
      }

      if (ch === '"' || ch === "'") {
        stringDelim = ch;
        hadCodeTokens = true;
        continue;
      }

      if (!/\s/.test(ch)) {
        hadCodeTokens = true;
      }

      if (ch === '(' || ch === '[' || ch === '{') {
        bracketStack.push({ ch, line: lineNum });
      } else if (ch === ')' || ch === ']' || ch === '}') {
        const expectedOpen = closeToOpen[ch];
        const top = bracketStack[bracketStack.length - 1];
        if (!top || top.ch !== expectedOpen) {
          errors.push(`Line ${lineNum}: unmatched closing "${ch}".`);
        } else {
          bracketStack.pop();
        }
      }
    }

    if (stringDelim === '"' || stringDelim === "'") {
      errors.push(`Line ${lineNum}: unterminated string literal.`);
      stringDelim = null;
    }

    isCodeLineArray.push(!startedInString && hadCodeTokens);

    if (!startedInString) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      if (/^[-*•]\s+/.test(trimmed)) {
        errors.push(`Line ${lineNum}: uncommented bullet prose "${trimmed.slice(0, 60)}".`);
        continue;
      }
      if (/^TODO\b/i.test(trimmed)) {
        errors.push(`Line ${lineNum}: uncommented TODO text must start with "#".`);
        continue;
      }

      // Catch raw multi-word English prose accidentally dropped outside comments/strings
      const startsWithKeyword =
        /^(?:from|import|def|async|class|return|yield|raise|assert|if|elif|else|for|while|with|try|except|finally|pass|break|continue|del|global|nonlocal|match|case|print|@|["'])/.test(
          trimmed
        );
      if (
        !startsWithKeyword &&
        !/[=+\-*/%<>!&|^~(){}\[\]:.;]/.test(trimmed) &&
        /^[A-Za-z]+\s+[A-Za-z]+\s+[A-Za-z]+/.test(trimmed)
      ) {
        errors.push(`Line ${lineNum}: raw prose outside comments/strings ("${trimmed.slice(0, 60)}").`);
      }

      // Check block header colons and indented body when outside brackets
      const isCompoundHeader =
        /^(?:async\s+def|def|class|if|elif|else|for|async\s+for|while|try|except|finally|with|async\s+with)\b/.test(
          trimmed
        );
      if (isCompoundHeader && bracketStack.length === 0) {
        const codePart = trimmed.replace(/#.*$/, '').trimEnd();
        const hasInlineSuite = /:(\s+\S.*)$/.test(codePart);
        if (!hasInlineSuite && !codePart.endsWith(':')) {
          const hasUnclosedParen = (codePart.match(/\(/g)?.length ?? 0) > (codePart.match(/\)/g)?.length ?? 0);
          if (!hasUnclosedParen) {
            errors.push(`Line ${lineNum}: compound statement header missing trailing ":".`);
          }
        } else if (codePart.endsWith(':')) {
          // Ensure an indented statement or inline suite exists
          const headerIndent = line.search(/\S/);
          let foundBody = false;
          for (let k = idx + 1; k < lines.length; k++) {
            const nextTrim = lines[k].trim();
            if (!nextTrim || nextTrim.startsWith('#')) continue;
            const nextIndent = lines[k].search(/\S/);
            if (nextIndent > headerIndent) {
              foundBody = true;
            }
            break;
          }
          if (!foundBody) {
            errors.push(`Line ${lineNum}: expected an indented block after "${codePart}".`);
          }
        }
      }
    }
  }

  if (stringDelim !== null) {
    errors.push(`Unterminated triple-quoted string (${stringDelim}).`);
  }
  for (const unclosed of bracketStack) {
    errors.push(
      `Line ${unclosed.line}: unclosed "${unclosed.ch}" (missing "${matchingClose[unclosed.ch]}").`
    );
  }

  return errors;
}

function validateJsOrTsSyntax(code: string, language: 'javascript' | 'typescript'): string[] {
  try {
    transformSync(code, {
      loader: language === 'typescript' ? 'ts' : 'js',
      target: 'es2022',
    });
    return [];
  } catch (err) {
    const parseErr = err as { errors?: Array<{ text?: string; location?: { line?: number } }> };
    if (Array.isArray(parseErr.errors) && parseErr.errors.length > 0) {
      return parseErr.errors.map((e) =>
        e.location?.line ? `Line ${e.location.line}: ${e.text ?? 'Syntax error'}` : e.text ?? 'Syntax error'
      );
    }
    return [err instanceof Error ? err.message : 'Invalid JavaScript/TypeScript syntax'];
  }
}

function validateBraceLanguageSyntax(code: string): string[] {
  const errors: string[] = [];
  const lines = code.split('\n');
  let depth = 0;
  let inBlockComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;

    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }
    if (trimmed.startsWith('//')) continue;

    if (/^[-*•]\s+[A-Za-z]/.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented bullet prose "${trimmed.slice(0, 60)}".`);
    }
    if (/^TODO\b/i.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented TODO text must start with "//".`);
    }

    let quote: '"' | "'" | '`' | null = null;
    for (let i = 0; i < lines[idx].length; i++) {
      const ch = lines[idx][i];
      if (!quote && ch === '/' && lines[idx][i + 1] === '/') break;
      if (quote) {
        if (ch === quote && lines[idx][i - 1] !== '\\') quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth < 0) {
          errors.push(`Line ${lineNum}: unexpected closing "}".`);
          depth = 0;
        }
      }
    }
  }

  if (depth > 0) {
    errors.push(`Unclosed "{" brace (${depth} remaining).`);
  }
  return errors;
}

/**
 * Validates starter code syntax per language so broken/uncommented starter code
 * is caught before reaching the learner workspace.
 */
export function validateStarterCodeSyntax(
  code: string,
  language: LabLanguage
): StarterCodeValidationResult {
  const trimmed = (code ?? '').trim();
  if (!trimmed) {
    return { valid: false, errors: ['Starter code is empty.'] };
  }
  if (/```/.test(trimmed)) {
    return { valid: false, errors: ['Starter code contains raw markdown code fences.'] };
  }
  if (!trimmed.includes('\n') && /\\n/.test(trimmed)) {
    return {
      valid: false,
      errors: ['Starter code contains unexpanded literal "\\n" escape sequences.'],
    };
  }

  // Always catch stray uncommented rubric bullets in every language
  const bulletLines = trimmed
    .split('\n')
    .map((line, i) => ({ line: line.trim(), num: i + 1 }))
    .filter(({ line }) => /^[-*•]\s+[A-Z]/.test(line));
  if (bulletLines.length > 0 && language !== 'python') {
    return {
      valid: false,
      errors: bulletLines.map(
        ({ line, num }) => `Line ${num}: uncommented bullet prose "${line.slice(0, 60)}".`
      ),
    };
  }

  let errors: string[] = [];
  if (language === 'python') {
    errors = validatePythonSyntax(trimmed);
  } else if (language === 'typescript' || language === 'javascript') {
    errors = validateJsOrTsSyntax(trimmed, language);
  } else {
    errors = validateBraceLanguageSyntax(trimmed);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

const KNOWN_THIRD_PARTY_PACKAGES = [
  'fastapi',
  'pydantic',
  'uvicorn',
  'httpx',
  'pytest',
  'transformers',
  'torch',
  'numpy',
  'pandas',
  'openai',
  'anthropic',
  'express',
  'zod',
];

export function inferRuntimeRequirements(
  language: LabLanguage,
  code: string,
  executionMode: 'sandbox' | 'rubric_fallback' = 'sandbox'
): ChallengeRuntimeRequirements {
  const haystack = (code ?? '').toLowerCase();
  const packages = KNOWN_THIRD_PARTY_PACKAGES.filter((pkg) =>
    new RegExp(`\\b${pkg}\\b`, 'i').test(haystack)
  );
  return {
    language,
    ...(packages.length > 0 ? { packages } : {}),
    executionMode,
  };
}

/**
 * Normalizes task prose, extracts embedded starter code cleanly, splits inline
 * criteria bullets, and derives structured contract fields without truncating text.
 */
export function extractAndNormalizeChallengeTask(input: {
  prompt: string;
  starterCode?: string;
  acceptanceCriteria?: string[];
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  testCases?: ChallengeTestCasePublic[];
  language?: LabLanguage;
  executionMode?: 'sandbox' | 'rubric_fallback';
}): NormalizedChallengeTask {
  const { cleanPrompt, extractedStarterCode } = extractStarterCodeAndCleanPrompt(
    input.prompt,
    input.starterCode
  );
  const splitCriteria = splitStructuredCriteria(input.acceptanceCriteria ?? []);
  const instructions =
    splitCriteria.length > 0 ? splitCriteria : ['Address all requirements clearly and accurately.'];

  const language = input.language;
  const repairedCode =
    extractedStarterCode && language
      ? repairStarterCode(extractedStarterCode, language)
      : extractedStarterCode;

  const explicitExamples = input.expectedExamples?.filter(
    (ex) => ex.input?.trim().length > 0 && ex.output?.trim().length > 0
  );

  const testCases: ChallengeTestCasePublic[] =
    input.testCases && input.testCases.length > 0
      ? input.testCases
      : explicitExamples && explicitExamples.length > 0
        ? explicitExamples.map((ex, idx) => ({
            id: `tc-${idx + 1}`,
            label: ex.description?.trim() || `Example check ${idx + 1}`,
            input: ex.input.trim(),
            expectedOutput: ex.output.trim(),
          }))
        : instructions.map((criterion, idx) => ({
            id: `chk-${idx + 1}`,
            label: criterion,
          }));

  const targetSignature =
    input.targetSignature?.trim() ||
    (repairedCode ? extractTargetSignatureFromCode(repairedCode, language) : undefined);

  const todoLocations = repairedCode ? extractTodoLocations(repairedCode) : [];
  const runtimeRequirements = language
    ? inferRuntimeRequirements(
        language,
        repairedCode ?? '',
        input.executionMode ?? 'sandbox'
      )
    : undefined;

  return {
    prompt: cleanPrompt,
    ...(repairedCode ? { starterCode: repairedCode } : {}),
    instructions,
    ...(targetSignature ? { targetSignature } : {}),
    ...(explicitExamples && explicitExamples.length > 0
      ? { expectedExamples: explicitExamples }
      : {}),
    testCases,
    todoLocations,
    ...(runtimeRequirements ? { runtimeRequirements } : {}),
  };
}

/**
 * Validates meaningful author-provided starter code (preserving it when valid)
 * or repairs/synthesizes lesson-specific fallback starter code when missing or broken.
 */
export function validateAndPrepareStarterCode(params: {
  language: LabLanguage;
  starterCode?: string;
  title: string;
  prompt: string;
  instructions?: string[];
  subject?: string;
  lessonTitle?: string;
  targetSignature?: string;
  allowFallbackScaffold?: boolean;
}): {
  ok: boolean;
  code: string;
  repaired: boolean;
  usedFallback: boolean;
  errors: string[];
  todoLocations: string[];
} {
  const raw = params.starterCode?.trim() ?? '';
  if (raw.length > 0) {
    const repairedCode = repairStarterCode(raw, params.language);
    const check = validateStarterCodeSyntax(repairedCode, params.language);
    if (check.valid) {
      return {
        ok: true,
        code: repairedCode,
        repaired: repairedCode !== raw,
        usedFallback: false,
        errors: [],
        todoLocations: extractTodoLocations(repairedCode),
      };
    }

    if (params.allowFallbackScaffold === false) {
      return {
        ok: false,
        code: repairedCode,
        repaired: repairedCode !== raw,
        usedFallback: false,
        errors: check.errors,
        todoLocations: extractTodoLocations(repairedCode),
      };
    }

    const fallback = synthesizeGuidedStarterCode({
      language: params.language,
      title: params.title,
      prompt: params.prompt,
      instructions: params.instructions,
      subject: params.subject,
      lessonTitle: params.lessonTitle,
      targetSignature: params.targetSignature,
    });
    const fallbackCheck = validateStarterCodeSyntax(fallback, params.language);
    return {
      ok: fallbackCheck.valid,
      code: fallback,
      repaired: true,
      usedFallback: true,
      errors: fallbackCheck.errors,
      todoLocations: extractTodoLocations(fallback),
    };
  }

  if (params.allowFallbackScaffold === false) {
    return {
      ok: false,
      code: '',
      repaired: false,
      usedFallback: false,
      errors: ['Starter code is missing.'],
      todoLocations: [],
    };
  }

  const fallback = synthesizeGuidedStarterCode({
    language: params.language,
    title: params.title,
    prompt: params.prompt,
    instructions: params.instructions,
    subject: params.subject,
    lessonTitle: params.lessonTitle,
    targetSignature: params.targetSignature,
  });
  const fallbackCheck = validateStarterCodeSyntax(fallback, params.language);
  return {
    ok: fallbackCheck.valid,
    code: fallback,
    repaired: false,
    usedFallback: true,
    errors: fallbackCheck.errors,
    todoLocations: extractTodoLocations(fallback),
  };
}

/**
 * Strips all server-private answer keys and reference solutions from an embedded
 * lesson Exercise before returning it in any learner-facing HTTP payload.
 */
export function sanitizeExerciseForClient(exe: Exercise): Exercise {
  const {
    correctOptionIds: _c,
    expectedNumericValue: _n,
    numericTolerance: _tol,
    referenceSolution: _r,
    sandboxTestCode: _t,
    ...publicExercise
  } = exe;
  return publicExercise;
}

export function sanitizeLessonForClient(lesson: Lesson): Lesson {
  return {
    ...lesson,
    exercises: lesson.exercises.map(sanitizeExerciseForClient),
  };
}

export function sanitizeLearningPathForClient(pathObj: LearningPath): LearningPath {
  return {
    ...pathObj,
    milestones: pathObj.milestones.map((ms) => ({
      ...ms,
      modules: ms.modules.map((mod) => ({
        ...mod,
        lessons: mod.lessons.map(sanitizeLessonForClient),
      })),
    })),
    ...(pathObj.draftVersions
      ? {
          draftVersions: pathObj.draftVersions.map((dv) => ({
            ...dv,
            milestones: dv.milestones.map((ms) => ({
              ...ms,
              modules: ms.modules.map((mod) => ({
                ...mod,
                lessons: mod.lessons.map(sanitizeLessonForClient),
              })),
            })),
          })),
        }
      : {}),
  };
}
