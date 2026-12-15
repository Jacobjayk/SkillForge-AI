import { spawnSync } from 'node:child_process';
import { transformSync } from 'esbuild';
import type {
  Assessment,
  ChallengeExpectedExample,
  ChallengeRuntimeRequirements,
  ChallengeVisibleCheck,
  Exercise,
  LabLanguage,
  LearningPath,
  Lesson,
  PublicLessonExercise,
} from '../../shared/types';
import {
  extractStarterCodeAndCleanPrompt,
  extractTargetSignatureFromCode,
  extractTodoLocations,
  splitStructuredCriteria,
} from '../../shared/challengeUtils';
import { synthesizeGuidedStarterCode } from './starterCodeScaffold';

export type StarterCodeValidationKind = 'syntax' | 'structural' | 'execution';

export interface StarterCodeValidationResult {
  valid: boolean;
  errors: string[];
  validationKind: StarterCodeValidationKind;
  validatorTool?: string;
  limitation?: string;
}

export type PythonAstCheckFn = (code: string) => {
  available: boolean;
  valid?: boolean;
  error?: string;
};

export interface NormalizedChallengeTask {
  prompt: string;
  starterCode?: string;
  instructions: string[];
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks: ChallengeVisibleCheck[];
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
/**
 * Renumbers `TODO (Step X/Y)` comments so the denominator `Y` always matches the
 * actual number of TODO step lines present in the starter code (e.g. `1/2`, `2/2`
 * instead of `1/3`, `2/3` when only 2 code TODOs exist).
 */
export function normalizeTodoStepNumbering(
  code: string,
  language: LabLanguage
): string {
  const commentPrefix = language === 'python' ? '#' : '//';
  const escapedPrefix = commentPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const todoStepRe = new RegExp(
    `^(\\s*${escapedPrefix}\\s*)TODO\\s*\\(\\s*Step\\s+\\d+\\s*/\\s*\\d+\\s*\\)(.*)$`,
    'i'
  );
  const lines = (code ?? '').replace(/\r\n/g, '\n').split('\n');
  const matchIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (todoStepRe.test(lines[i])) {
      matchIndices.push(i);
    }
  }
  if (matchIndices.length === 0) return code;
  const total = matchIndices.length;
  matchIndices.forEach((lineIdx, stepIdx) => {
    const m = lines[lineIdx].match(todoStepRe);
    if (m) {
      lines[lineIdx] = `${m[1]}TODO (Step ${stepIdx + 1}/${total})${m[2]}`;
    }
  });
  return lines.join('\n');
}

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

  return normalizeTodoStepNumbering(repaired, language);
}

let cachedPythonCmd: { cmd: string; prefixArgs: string[] } | null | undefined;

function detectPythonCommand(): { cmd: string; prefixArgs: string[] } | null {
  if (cachedPythonCmd !== undefined) return cachedPythonCmd;
  const candidates: Array<{ cmd: string; prefixArgs: string[] }> = [
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
  ];
  for (const candidate of candidates) {
    try {
      const res = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
      });
      const out = `${res.stdout ?? ''} ${res.stderr ?? ''}`;
      if (res.status === 0 && !res.error && /\bPython\s+3\.\d+/i.test(out)) {
        cachedPythonCmd = candidate;
        return candidate;
      }
    } catch {
      // ignore missing interpreter
    }
  }
  cachedPythonCmd = null;
  return null;
}

export const defaultPythonAstCheck: PythonAstCheckFn = (code: string) => {
  const py = detectPythonCommand();
  if (!py) return { available: false };
  try {
    const res = spawnSync(
      py.cmd,
      [
        ...py.prefixArgs,
        '-c',
        'import ast, sys; ast.parse(sys.stdin.read())',
      ],
      {
        input: code,
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      }
    );
    if (res.error) return { available: false };
    if (res.status === 0) return { available: true, valid: true };
    const stderr = (res.stderr || res.stdout || '').trim();
    const lines = stderr.split('\n').filter(Boolean);
    return {
      available: true,
      valid: false,
      error: lines.slice(-2).join(' ') || 'Python SyntaxError',
    };
  } catch {
    return { available: false };
  }
};

function hasMixedIndentChars(indentStr: string): boolean {
  return indentStr.includes('\t') && indentStr.includes(' ');
}

function validatePythonParamList(rawParams: string): string | null {
  const cleaned = rawParams.replace(/#[^\n]*/g, '').trim();
  if (!cleaned) return null;
  // Split top-level commas only
  const parts: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (quote) {
      if (ch === quote && cleaned[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(cleaned.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(cleaned.slice(start));

  for (let idx = 0; idx < parts.length; idx++) {
    const seg = parts[idx].trim();
    const isTrailingComma = idx === parts.length - 1 && seg === '';
    if (isTrailingComma) continue;
    if (!seg) return 'empty parameter slot or extra comma in parameter list.';
    if (seg === '*' || seg === '/') continue;
    const beforeDefault = seg.split('=')[0].trim();
    const paramNamePart = beforeDefault.split(':')[0].trim().replace(/^\*{1,2}/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(paramNamePart)) {
      return `invalid parameter declaration "${seg.slice(0, 40)}" (missing comma or identifier).`;
    }
  }
  return null;
}

function validatePythonStructure(code: string): string[] {
  const errors: string[] = [];

  if (/\b(?:async\s+)?def\s+__main__\s*\(/.test(code)) {
    errors.push('Invalid entry function name "__main__"; use "if __name__ == \\"__main__\\":".');
  }

  const lines = code.split('\n');
  let stringDelim: '"""' | "'''" | '"' | "'" | null = null;
  const bracketStack: Array<{ ch: string; line: number }> = [];
  const matchingClose: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  const indentStack: number[] = [0];
  let expectIndentNext = false;
  let indentStyle: 'spaces' | 'tabs' | null = null;
  let prevWasTodoComment = false;
  let prevLineContinuation = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const line = lines[idx];
    const startedInString = stringDelim !== null;
    const prevBracketDepth = bracketStack.length;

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
        i += 2;
        continue;
      }

      if (ch === '"' || ch === "'") {
        stringDelim = ch;
        continue;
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

    if (startedInString) {
      prevWasTodoComment = false;
      prevLineContinuation = false;
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      prevWasTodoComment = false;
      continue;
    }

    if (trimmed.startsWith('#')) {
      prevWasTodoComment = /\bTODO\b/i.test(trimmed);
      prevLineContinuation = false;
      continue;
    }

    // Reject multiline TODO prose that dropped the leading comment hash
    if (
      prevWasTodoComment &&
      (/^[A-Za-z0-9"'`(].*/.test(trimmed) &&
        !/^(?:from|import|def|async|class|return|yield|raise|assert|if|elif|else|for|while|with|try|except|finally|pass|break|continue|match|case|@|[A-Za-z_]\w*\s*(?:=|\(|\[|:|\.))/.test(
          trimmed
        ))
    ) {
      errors.push(
        `Line ${lineNum}: multiline TODO continuation must begin with "#": "${trimmed.slice(0, 60)}".`
      );
      prevWasTodoComment = true;
      continue;
    }
    prevWasTodoComment = false;

    if (/^[-*•]\s+/.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented bullet prose "${trimmed.slice(0, 60)}".`);
      continue;
    }
    if (/^TODO\b/i.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented TODO text must start with "#".`);
      continue;
    }

    // Track indentation invariants on top-level/statement lines outside open brackets
    const leadingMatch = line.match(/^([ \t]*)/);
    const leadingWs = leadingMatch?.[1] ?? '';
    if (hasMixedIndentChars(leadingWs)) {
      errors.push(`Line ${lineNum}: mixed tabs and spaces in indentation.`);
    } else if (leadingWs.length > 0) {
      const curStyle = leadingWs.includes('\t') ? 'tabs' : 'spaces';
      if (indentStyle && indentStyle !== curStyle) {
        errors.push(`Line ${lineNum}: inconsistent ${curStyle} indentation (file uses ${indentStyle}).`);
      } else if (!indentStyle) {
        indentStyle = curStyle;
      }
    }

    if (prevBracketDepth === 0 && !prevLineContinuation) {
      const indentWidth = leadingWs.length;
      const topIndent = indentStack[indentStack.length - 1];
      if (expectIndentNext) {
        if (indentWidth <= topIndent) {
          errors.push(`Line ${lineNum}: expected an indented block.`);
        } else {
          indentStack.push(indentWidth);
        }
        expectIndentNext = false;
      } else if (indentWidth > topIndent) {
        errors.push(`Line ${lineNum}: unexpected indentation.`);
      } else if (indentWidth < topIndent) {
        while (indentStack.length > 1 && indentStack[indentStack.length - 1] > indentWidth) {
          indentStack.pop();
        }
        if (indentStack[indentStack.length - 1] !== indentWidth) {
          errors.push(`Line ${lineNum}: unindent does not match any outer indentation level.`);
        }
      }
    }

    prevLineContinuation = /\\\s*$/.test(line) && !trimmed.startsWith('#');

    // Invalid function / class declarations
    if (/^(?:async\s+)?def\b/.test(trimmed)) {
      const fnHeaderMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\((.*)$/);
      if (!fnHeaderMatch) {
        errors.push(`Line ${lineNum}: invalid Python function declaration "${trimmed.slice(0, 60)}".`);
      } else if (bracketStack.length === 0) {
        const closeIdx = fnHeaderMatch[2].lastIndexOf(')');
        if (closeIdx !== -1) {
          const rawParams = fnHeaderMatch[2].slice(0, closeIdx);
          const paramErr = validatePythonParamList(rawParams);
          if (paramErr) {
            errors.push(`Line ${lineNum}: ${paramErr}`);
          }
        }
      }
    } else if (/^class\b/.test(trimmed)) {
      if (!/^class\s+[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?\s*:/.test(trimmed)) {
        errors.push(`Line ${lineNum}: invalid Python class declaration "${trimmed.slice(0, 60)}".`);
      }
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
        const hasUnclosedParen =
          (codePart.match(/\(/g)?.length ?? 0) > (codePart.match(/\)/g)?.length ?? 0);
        if (!hasUnclosedParen) {
          errors.push(`Line ${lineNum}: compound statement header missing trailing ":".`);
        }
      } else if (codePart.endsWith(':')) {
        expectIndentNext = true;
      }
    }
  }

  if (expectIndentNext) {
    errors.push('Unexpected end of file: expected an indented block after ":".');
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
  const errors: string[] = [];
  const lines = code.split('\n');
  let prevWasTodoComment = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      prevWasTodoComment = false;
      continue;
    }
    if (trimmed.startsWith('//')) {
      prevWasTodoComment = /\bTODO\b/i.test(trimmed);
      continue;
    }
    if (prevWasTodoComment && /^[-*•]\s+/.test(trimmed)) {
      errors.push(`Line ${idx + 1}: multiline TODO continuation must begin with "//".`);
    }
    prevWasTodoComment = false;
  }

  try {
    transformSync(code, {
      loader: language === 'typescript' ? 'ts' : 'js',
      target: 'es2022',
    });
  } catch (err) {
    const parseErr = err as { errors?: Array<{ text?: string; location?: { line?: number } }> };
    if (Array.isArray(parseErr.errors) && parseErr.errors.length > 0) {
      for (const e of parseErr.errors) {
        errors.push(
          e.location?.line
            ? `Line ${e.location.line}: ${e.text ?? 'Syntax error'}`
            : e.text ?? 'Syntax error'
        );
      }
    } else {
      errors.push(err instanceof Error ? err.message : 'Invalid JavaScript/TypeScript syntax');
    }
  }
  return errors;
}

function validateBraceLanguageStructure(
  code: string,
  language: 'go' | 'csharp'
): string[] {
  const errors: string[] = [];
  const lines = code.split('\n');
  const delimiterStack: Array<{ ch: string; line: number }> = [];
  const closeToOpen: Record<string, string> = { '}': '{', ')': '(', ']': '[' };
  const openToClose: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  let inBlockComment = false;
  let blockCommentStartLine = 0;
  let prevWasTodoComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      prevWasTodoComment = false;
      continue;
    }

    if (inBlockComment) {
      if (trimmed.includes('*/')) {
        inBlockComment = false;
      }
      prevWasTodoComment = false;
      continue;
    }
    if (trimmed.startsWith('//')) {
      prevWasTodoComment = /\bTODO\b/i.test(trimmed);
      continue;
    }

    if (
      prevWasTodoComment &&
      (/^[A-Za-z0-9"'`(].*/.test(trimmed) &&
        !/^(?:package|import|using|namespace|func|public|private|internal|protected|class|struct|interface|record|return|if|else|for|foreach|while|switch|var|const|try|catch|throw|defer|go|[{}])/.test(
          trimmed
        ))
    ) {
      errors.push(
        `Line ${lineNum}: multiline TODO continuation must begin with "//": "${trimmed.slice(0, 60)}".`
      );
      prevWasTodoComment = true;
      continue;
    }
    prevWasTodoComment = false;

    if (/^[-*•]\s+[A-Za-z]/.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented bullet prose "${trimmed.slice(0, 60)}".`);
    }
    if (/^TODO\b/i.test(trimmed)) {
      errors.push(`Line ${lineNum}: uncommented TODO text must start with "//".`);
    }

    if (language === 'go' && /^\s*func\b/.test(lines[idx])) {
      if (/^func\s*\(/.test(lines[idx])) {
        errors.push(`Line ${lineNum}: unnamed top-level Go func missing function identifier.`);
      } else if (
        !/^\s*func\s+(?:\([^)]*\)\s+)?[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(lines[idx]) &&
        !/^\s*func\s*\(/.test(lines[idx])
      ) {
        errors.push(`Line ${lineNum}: invalid Go function declaration "${trimmed.slice(0, 60)}".`);
      }
    }

    if (language === 'csharp' && /\bclass\b/.test(trimmed)) {
      if (!/^(?:(?:public|private|internal|protected|static|sealed|abstract|partial)\s+)*class\s+[A-Za-z_][A-Za-z0-9_]*/.test(trimmed)) {
        errors.push(`Line ${lineNum}: invalid C# class declaration "${trimmed.slice(0, 60)}".`);
      }
    }

    let quote: '"' | "'" | '`' | null = null;
    for (let i = 0; i < lines[idx].length; i++) {
      const ch = lines[idx][i];
      if (!quote && ch === '/' && lines[idx][i + 1] === '*') {
        inBlockComment = true;
        blockCommentStartLine = lineNum;
        i++;
        continue;
      }
      if (inBlockComment) {
        if (ch === '*' && lines[idx][i + 1] === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (!quote && ch === '/' && lines[idx][i + 1] === '/') break;
      if (quote) {
        if (quote !== '`' && ch === '\\') {
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || (language === 'go' && ch === '`')) {
        quote = ch;
        continue;
      }
      if (ch === '{' || ch === '(' || ch === '[') {
        delimiterStack.push({ ch, line: lineNum });
      } else if (ch === '}' || ch === ')' || ch === ']') {
        const expected = closeToOpen[ch];
        const top = delimiterStack[delimiterStack.length - 1];
        if (!top || top.ch !== expected) {
          errors.push(`Line ${lineNum}: unexpected closing "${ch}".`);
        } else {
          delimiterStack.pop();
        }
      }
    }

    if (quote === '"' || quote === "'") {
      errors.push(`Line ${lineNum}: unterminated string or char literal.`);
    }
  }

  if (inBlockComment) {
    errors.push(`Line ${blockCommentStartLine}: unclosed "/*" block comment.`);
  }
  for (const unclosed of delimiterStack) {
    errors.push(
      `Line ${unclosed.line}: unclosed "${unclosed.ch}" (missing "${openToClose[unclosed.ch]}").`
    );
  }
  return errors;
}

/**
 * Validates starter code and distinguishes real parser syntax checks (esbuild for
 * JS/TS, CPython ast.parse when Python 3 is installed) from structural heuristics
 * when no native compiler/interpreter is available on PATH.
 */
export function validateStarterCodeSyntax(
  code: string,
  language: LabLanguage,
  options?: { pythonAstCheck?: PythonAstCheckFn }
): StarterCodeValidationResult {
  const trimmed = (code ?? '').trim();
  const baseKind: StarterCodeValidationKind =
    language === 'javascript' || language === 'typescript' ? 'syntax' : 'structural';

  if (!trimmed) {
    return {
      valid: false,
      errors: ['Starter code is empty.'],
      validationKind: baseKind,
    };
  }
  if (/```/.test(trimmed)) {
    return {
      valid: false,
      errors: ['Starter code contains raw markdown code fences.'],
      validationKind: baseKind,
    };
  }
  if (!trimmed.includes('\n') && /\\n/.test(trimmed)) {
    return {
      valid: false,
      errors: ['Starter code contains unexpanded literal "\\n" escape sequences.'],
      validationKind: baseKind,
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
      validationKind: baseKind,
    };
  }

  if (language === 'typescript' || language === 'javascript') {
    const errors = validateJsOrTsSyntax(trimmed, language);
    return {
      valid: errors.length === 0,
      errors,
      validationKind: 'syntax',
      validatorTool: 'esbuild',
    };
  }

  if (language === 'python') {
    const structuralErrors = validatePythonStructure(trimmed);
    const astChecker = options?.pythonAstCheck ?? defaultPythonAstCheck;
    const astRes = astChecker(trimmed);
    if (astRes.available) {
      const combinedErrors = [
        ...structuralErrors,
        ...(astRes.valid === false && astRes.error ? [astRes.error] : []),
      ];
      return {
        valid: combinedErrors.length === 0,
        errors: combinedErrors,
        validationKind: 'syntax',
        validatorTool: 'python-ast',
      };
    }

    return {
      valid: structuralErrors.length === 0,
      errors: structuralErrors,
      validationKind: 'structural',
      validatorTool: 'python-structural',
      limitation:
        'Python interpreter unavailable on PATH; validated structurally rather than via full CPython AST parsing.',
    };
  }

  const braceErrors = validateBraceLanguageStructure(trimmed, language);
  return {
    valid: braceErrors.length === 0,
    errors: braceErrors,
    validationKind: 'structural',
    validatorTool: `${language}-structural`,
    limitation:
      language === 'go'
        ? 'Go compiler/parser unavailable; validated structurally rather than via go/parser.'
        : '.NET C# compiler unavailable; validated structurally rather than via Roslyn.',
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
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks?: ChallengeVisibleCheck[];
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

  const rawExamples = input.publicExamples ?? input.expectedExamples;
  const seenExampleKeys = new Set<string>();
  const explicitExamples = rawExamples?.filter((ex) => {
    const inp = ex.input?.trim() ?? '';
    const out = ex.output?.trim() ?? '';
    if (!inp || !out) return false;
    const key = `${inp.toLowerCase()}||${out.toLowerCase()}`;
    if (seenExampleKeys.has(key)) return false;
    seenExampleKeys.add(key);
    return true;
  });

  const codeFocusedInstructions = language
    ? (() => {
        const filtered = instructions.filter(
          (criterion) =>
            !/^(?:install\b|pip\s+install\b|poetry\s+add\b|npm\s+install\b|run\s+the\s+file\s+with\b|start\s+uvicorn\b)/i.test(
              criterion.trim()
            )
        );
        return filtered.length > 0 ? filtered : instructions;
      })()
    : instructions;

  const visibleChecks: ChallengeVisibleCheck[] =
    input.visibleChecks && input.visibleChecks.length > 0
      ? input.visibleChecks.map((vc, idx) => ({
          id: vc.id || `chk-${idx + 1}`,
          label: vc.label,
          ...(vc.input ? { input: vc.input } : {}),
          ...(vc.expectedOutput ? { expectedOutput: vc.expectedOutput } : {}),
        }))
      : explicitExamples && explicitExamples.length > 0
        ? explicitExamples.map((ex, idx) => ({
            id: `ex-chk-${idx + 1}`,
            label: ex.description?.trim() || `Example check ${idx + 1}`,
            input: ex.input.trim(),
            expectedOutput: ex.output.trim(),
          }))
        : codeFocusedInstructions.map((criterion, idx) => ({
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
      ? {
          expectedExamples: explicitExamples,
          publicExamples: explicitExamples,
        }
      : {}),
    visibleChecks,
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
      code: fallbackCheck.valid ? fallback : '',
      repaired: true,
      usedFallback: true,
      errors: fallbackCheck.errors,
      todoLocations: fallbackCheck.valid ? extractTodoLocations(fallback) : [],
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
    code: fallbackCheck.valid ? fallback : '',
    repaired: false,
    usedFallback: true,
    errors: fallbackCheck.errors,
    todoLocations: fallbackCheck.valid ? extractTodoLocations(fallback) : [],
  };
}

/**
 * Explicit allowlist serializer for an embedded Lesson Exercise.
 * Strictly separates public examples/checks from server-private answer keys,
 * rubrics, reference solutions, and hidden assertions.
 */
export function toPublicLessonExercise(exe: Exercise): PublicLessonExercise {
  const examples = exe.publicExamples ?? exe.expectedExamples;
  return {
    id: exe.id,
    lessonId: exe.lessonId,
    title: exe.title,
    type: exe.type,
    prompt: exe.prompt,
    ...(exe.starterCode !== undefined ? { starterCode: exe.starterCode } : {}),
    ...(exe.language !== undefined ? { language: exe.language } : {}),
    ...(exe.entryFileName !== undefined ? { entryFileName: exe.entryFileName } : {}),
    acceptanceCriteria: [...exe.acceptanceCriteria],
    hints: [...exe.hints],
    verificationMode: exe.verificationMode,
    ...(exe.responseFormat !== undefined ? { responseFormat: exe.responseFormat } : {}),
    ...(exe.options ? { options: exe.options.map((o) => ({ id: o.id, label: o.label })) } : {}),
    ...(exe.numericUnit !== undefined ? { numericUnit: exe.numericUnit } : {}),
    ...(exe.targetSignature !== undefined ? { targetSignature: exe.targetSignature } : {}),
    ...(examples
      ? {
          expectedExamples: examples.map((e) => ({ ...e })),
          publicExamples: examples.map((e) => ({ ...e })),
        }
      : {}),
    ...(exe.visibleChecks
      ? { visibleChecks: exe.visibleChecks.map((v) => ({ ...v })) }
      : {}),
    ...(exe.todoLocations ? { todoLocations: [...exe.todoLocations] } : {}),
    ...(exe.runtimeRequirements
      ? {
          runtimeRequirements: {
            language: exe.runtimeRequirements.language,
            executionMode: exe.runtimeRequirements.executionMode,
            ...(exe.runtimeRequirements.packages
              ? { packages: [...exe.runtimeRequirements.packages] }
              : {}),
          },
        }
      : {}),
  };
}

export function sanitizeExerciseForClient(exe: Exercise): PublicLessonExercise {
  return toPublicLessonExercise(exe);
}

/**
 * Strips server-private answer keys, rubrics, and grading criteria from
 * module Assessment questions before returning them to the learner client.
 */
export function sanitizeAssessmentForClient(assessment: Assessment): Assessment {
  return {
    id: assessment.id,
    learningPathId: assessment.learningPathId,
    moduleId: assessment.moduleId,
    title: assessment.title,
    learningObjectives: [...assessment.learningObjectives],
    passThresholdPercent: assessment.passThresholdPercent,
    createdAt: assessment.createdAt,
    questions: assessment.questions.map((q) => ({
      id: q.id,
      assessmentId: q.assessmentId,
      orderIndex: q.orderIndex,
      type: q.type,
      competencyId: q.competencyId,
      difficulty: q.difficulty,
      prompt: q.prompt,
      ...(q.codeSnippet !== undefined ? { codeSnippet: q.codeSnippet } : {}),
      ...(q.language !== undefined ? { language: q.language } : {}),
      ...(q.options ? { options: q.options.map((o) => ({ id: o.id, text: o.text })) } : {}),
      maxPoints: q.maxPoints,
    })) as Assessment['questions'],
  };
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
