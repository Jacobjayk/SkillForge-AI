import { spawnSync } from 'node:child_process';
import { transformSync } from 'esbuild';
import type {
  Assessment,
  ChallengeExpectedExample,
  ChallengeInteractionType,
  ChallengePrivateTestCase,
  ChallengeRuntimeRequirements,
  ChallengeVisibleCheck,
  ConceptCheckBlankFull,
  ConceptCheckQuestionFull,
  Exercise,
  InstructionalFormat,
  LabLanguage,
  LearningPath,
  Lesson,
  PracticeExerciseOption,
  PublicLessonExercise,
} from '../../shared/types';
import {
  classifyLessonObjectiveForChallenge,
  extractStarterCodeAndCleanPrompt,
  extractTargetSignatureFromCode,
  extractTodoLocations,
  parseChallengeInteractionType,
  presentPublicSequenceItems,
  resolveChallengeInteractionType,
  splitStructuredCriteria,
} from '../../shared/challengeUtils';
import { synthesizeGuidedStarterCode } from './starterCodeScaffold';
import { verifyNumericalChallengeAnswer } from './mathVerifier';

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

  if (language === 'python') {
    // Mechanical repair: if a Python class/def header has ONLY indented # comments
    // in its body (common LLM scaffold omission), append an indented `pass` so it
    // parses cleanly without altering genuine syntax errors or empty broken headers.
    const pyLines = repaired.split('\n');
    const outLines: string[] = [];
    const blockStartRe = /^(\s*)(?:async\s+def|def|class)\s+[A-Za-z_][A-Za-z0-9_]*/;
    let i = 0;
    while (i < pyLines.length) {
      const line = pyLines[i];
      const headerMatch = line.match(blockStartRe);
      if (headerMatch) {
        const headerIndent = headerMatch[1].length;
        // Locate the closing line ending in ":" (supporting both single-line and multiline headers)
        let headerEndIdx = -1;
        let parenDepth = 0;
        let bracketDepth = 0;
        let inQuote: '"' | "'" | null = null;
        for (let h = i; h < pyLines.length; h++) {
          const hLine = pyLines[h];
          let codeEnd = hLine.length;
          for (let c = 0; c < hLine.length; c++) {
            const ch = hLine[c];
            if (inQuote) {
              if (ch === '\\') {
                c += 1;
                continue;
              }
              if (ch === inQuote) inQuote = null;
              continue;
            }
            if (ch === '#') {
              codeEnd = c;
              break;
            }
            if (ch === '"' || ch === "'") inQuote = ch;
            else if (ch === '(') parenDepth += 1;
            else if (ch === ')') parenDepth -= 1;
            else if (ch === '[') bracketDepth += 1;
            else if (ch === ']') bracketDepth -= 1;
          }
          const hCodePart = hLine.slice(0, codeEnd).trimEnd();
          if (parenDepth <= 0 && bracketDepth <= 0) {
            if (hCodePart.endsWith(':')) {
              headerEndIdx = h;
            }
            break;
          }
        }

        if (headerEndIdx !== -1) {
          for (let k = i; k <= headerEndIdx; k++) {
            outLines.push(pyLines[k]);
          }
          let j = headerEndIdx + 1;
          let lastCommentIdx = -1;
          let commentIndent = headerMatch[1] + '    ';
          let hasExecutableStmt = false;
          while (j < pyLines.length) {
            const nextLine = pyLines[j];
            const trimmed = nextLine.trim();
            if (!trimmed) {
              j += 1;
              continue;
            }
            const nextIndent = nextLine.length - nextLine.trimStart().length;
            if (nextIndent <= headerIndent) break;
            if (trimmed.startsWith('#')) {
              lastCommentIdx = j;
              commentIndent = nextLine.slice(0, nextIndent);
            } else {
              hasExecutableStmt = true;
              break;
            }
            j += 1;
          }
          if (!hasExecutableStmt && lastCommentIdx > headerEndIdx) {
            for (let k = headerEndIdx + 1; k <= lastCommentIdx; k++) {
              outLines.push(pyLines[k]);
            }
            outLines.push(`${commentIndent}pass`);
            i = lastCommentIdx + 1;
            continue;
          }
          i = headerEndIdx + 1;
          continue;
        }
      }
      outLines.push(line);
      i += 1;
    }
    repaired = outLines.join('\n');

    if (repaired.includes('datetime.utcnow()')) {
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
  let inCompoundHeader = false;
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
    if (isCompoundHeader) {
      if (bracketStack.length > 0) {
        inCompoundHeader = true;
      } else {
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
    } else if (inCompoundHeader && bracketStack.length === 0) {
      inCompoundHeader = false;
      const codePart = trimmed.replace(/#.*$/, '').trimEnd();
      const hasInlineSuite = /:(\s+\S.*)$/.test(codePart);
      if (!hasInlineSuite && codePart.endsWith(':')) {
        expectIndentNext = true;
      } else if (!hasInlineSuite) {
        errors.push(`Line ${lineNum}: compound statement header missing trailing ":".`);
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

export interface GeneratedChallengeValidationInput {
  interactionType?: ChallengeInteractionType | string | null;
  title: string;
  prompt: string;
  scenarioContext?: string;
  acceptanceCriteria?: string[];
  hints?: ReadonlyArray<string | { guidance?: string; prompt?: string }>;
  options?: ReadonlyArray<PracticeExerciseOption>;
  correctOptionIds?: ReadonlyArray<string>;
  blanks?: ReadonlyArray<ConceptCheckBlankFull>;
  conceptQuestions?: ReadonlyArray<ConceptCheckQuestionFull>;
  expectedNumericValue?: number;
  numericTolerance?: number;
  numericUnit?: string;
  calculationExpression?: string;
  roundingInstruction?: string;
  requireVerifiedExpression?: boolean;
  terminalPrompt?: string;
  acceptedCommands?: ReadonlyArray<string>;
  sequenceItems?: ReadonlyArray<PracticeExerciseOption>;
  correctSequenceIds?: ReadonlyArray<string>;
  starterCode?: string;
  language?: string;
  targetSignature?: string;
  expectedExamples?: ReadonlyArray<ChallengeExpectedExample>;
  visibleChecks?: ReadonlyArray<ChallengeVisibleCheck>;
  privateTestCases?: ReadonlyArray<ChallengePrivateTestCase>;
  sandboxTestCode?: string;
  referenceSolution?: string;
  runtimeRequirements?: ChallengeRuntimeRequirements;
  lessonContext?: {
    subject: string;
    lessonTitle: string;
    lessonFormat?: InstructionalFormat;
    objectives?: string[];
    exampleLanguages?: string[];
    nonProgramming?: boolean;
  };
  pythonAstCheck?: PythonAstCheckFn;
}

export interface GeneratedChallengeValidationResult {
  valid: boolean;
  interactionType?: ChallengeInteractionType;
  errors: string[];
}

const ARTIFICIAL_SIGNATURE_RE =
  /\b(?:def|function|func)\s+(?:verify_[a-z0-9_]+|apply_[a-z0-9_]+|practice_[a-z0-9_]+|solve_challenge|solveChallenge|using|aiohttp|venv|pip_install)\s*\(/i;

const NON_CODING_TODO_PROSE_RE =
  /(?:selects?\s+option\s+[a-f]\b|choose\s+option\s+[a-f]\b|solution\s+meets\s+all\s+functional\s+and\s+validation\s+requirements|complete\s+the\s+deliverable\s+so\s+it\s+satisfies)/i;

const DESCRIPTIVE_NON_EXECUTABLE_OUTPUT_RE =
  /^(?:html\s+page\s+containing\b|swagger\s+ui\s+(?:page|showing)\b|a\s+working\s+|selects?\s+option\s+[a-f]\b|server\s+(?:starts|runs|listens)\b|all\s+tests\s+pass\b|no\s+errors?\s+thrown\b|terminal\s+displays\b)/i;

const UNDECLARED_TEST_VAR_INPUT_RE =
  /^(?:client\.(?:get|post|put|delete|patch)\(|response\.(?:status_code|json\(\)|text)\b)/i;

const SHELL_ONLY_OPERATION_IN_CODE_RE =
  /(?:^|\n)\s*(?:source\s+\.?venv\/bin\/activate|\.?venv\\Scripts\\activate|python3?\s+-m\s+venv\b|pip3?\s+install\b|uvicorn\s+[a-zA-Z0-9_.:-]+\s+--reload\b)/i;

const GENERIC_HINT_RE =
  /^(?:focus\s+on\s+the\s+key\s+topics:|check\s+your\s+solution\s+directly\s+against:|solution\s+meets\s+all\s+functional)/i;

function normalizeLabLangStrict(raw?: string): LabLanguage | null {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'python' || key === 'py') return 'python';
  if (key === 'javascript' || key === 'js') return 'javascript';
  if (key === 'typescript' || key === 'ts') return 'typescript';
  if (key === 'go' || key === 'golang') return 'go';
  if (key === 'csharp' || key === 'c#' || key === 'cs') return 'csharp';
  return null;
}

/**
 * Strict pre-save / pre-publish semantic & structural validator for generated
 * challenges across all 10 explicit interaction types.
 * Rejects malformed or pedagogically mismatched challenges (such as non-coding
 * venv/CLI quizzes disguised as Python function stubs) so callers can retry
 * with specific feedback instead of silently degrading into broken coding stubs.
 */
export function validateGeneratedChallenge(
  input: GeneratedChallengeValidationInput
): GeneratedChallengeValidationResult {
  const errors: string[] = [];
  const parsedType = parseChallengeInteractionType(input.interactionType);
  if (!parsedType) {
    return {
      valid: false,
      errors: [
        `Challenge must explicitly declare a valid interactionType (received "${String(input.interactionType ?? '')}").`,
      ],
    };
  }

  const promptText = (input.prompt ?? '').trim();
  const criteriaList = (input.acceptanceCriteria ?? [])
    .map((c) => c.trim())
    .filter(Boolean);
  const criteriaJoined = criteriaList.join(' ');
  const combinedTaskText = `${input.title ?? ''} ${promptText} ${criteriaJoined}`;

  if (promptText.length < 10) {
    errors.push('Challenge prompt is missing or too short.');
  }

  // 1. Objective & subject alignment checks
  if (input.lessonContext) {
    const profile = classifyLessonObjectiveForChallenge(input.lessonContext);
    if (
      profile.forbidCodeEditor &&
      (parsedType === 'code_editor' || parsedType === 'debugging')
    ) {
      errors.push(
        `interactionType "${parsedType}" mismatches lesson objective "${input.lessonContext.lessonTitle}": ${profile.rationale} Allowed types: ${profile.allowedInteractionTypes.join(', ')}.`
      );
    }
    if (profile.forbidTerminalSimulator && parsedType === 'terminal_command') {
      errors.push(
        `interactionType "terminal_command" mismatches lesson objective "${input.lessonContext.lessonTitle}": ${profile.rationale} Allowed types: ${profile.allowedInteractionTypes.join(', ')}.`
      );
    }
  }

  // 2. Prompt-vs-format coherence (never allow MCQ prose without MCQ interactionType)
  const looksLikeOptionSelectionQuestion =
    /\b(?:selects?\s+option\s+[a-f]\b|choose\s+(?:the\s+correct\s+)?option\s+[a-f]\b|which\s+of\s+the\s+following\s+options?\b)/i.test(
      combinedTaskText
    ) ||
    (/^(?:which\s+command|which\s+statement|which\s+flag|which\s+http\s+status)\b/i.test(
      promptText
    ) &&
      parsedType !== 'terminal_command' &&
      parsedType !== 'short_text' &&
      parsedType !== 'multiple_choice' &&
      parsedType !== 'multiple_select');

  if (
    looksLikeOptionSelectionQuestion &&
    parsedType !== 'multiple_choice' &&
    parsedType !== 'multiple_select'
  ) {
    errors.push(
      `Task asks an option-selection question ("${promptText.slice(0, 80)}"), so interactionType must be "multiple_choice" or "multiple_select" (not "${parsedType}").`
    );
  }

  // Never allow virtual environment shell activation / pip install to be disguised as code_editor
  if (
    (parsedType === 'code_editor' || parsedType === 'debugging') &&
    /\b(?:activate\s+(?:a\s+|the\s+)?virtual\s+environment|source\s+\.?venv\/bin\/activate|\.?venv\\Scripts\\activate|python\s+-m\s+venv)\b/i.test(
      combinedTaskText
    ) &&
    !/\b(?:FastAPI|BaseModel|async\s+def|@app\.)\b/.test(promptText)
  ) {
    errors.push(
      'Virtual environment creation/activation is a shell operation not supported by Python/Pyodide code_editor; use "multiple_choice" or "terminal_command".'
    );
  }

  // 3. Per-interaction-type required fields & constraints
  if (parsedType === 'multiple_choice' || parsedType === 'multiple_select') {
    const opts = (input.options ?? []).filter(
      (o) => o?.id?.trim() && o?.label?.trim()
    );
    if (opts.length < 3) {
      errors.push(
        `${parsedType} requires at least 3 answer options with non-empty id and label (found ${opts.length}).`
      );
    }
    const idSet = new Set<string>();
    const labelSet = new Set<string>();
    for (const o of opts) {
      const idKey = o.id.trim().toLowerCase();
      const labelKey = o.label.trim().toLowerCase();
      if (idSet.has(idKey)) {
        errors.push(`${parsedType} contains duplicate option id "${o.id}".`);
      }
      idSet.add(idKey);
      if (labelSet.has(labelKey)) {
        errors.push(`${parsedType} contains duplicate option label "${o.label}".`);
      }
      labelSet.add(labelKey);
      if (/^option\s+[a-f0-9]$/i.test(o.label.trim())) {
        errors.push(`${parsedType} contains placeholder option label "${o.label}".`);
      }
    }
    const rawIds = new Set(opts.map((o) => o.id.trim()));
    const correctIds = (input.correctOptionIds ?? [])
      .map((id) => id.trim())
      .filter(Boolean);
    if (correctIds.length === 0) {
      errors.push(`${parsedType} must specify correctOptionIds.`);
    } else if (parsedType === 'multiple_choice' && correctIds.length !== 1) {
      errors.push(
        `multiple_choice must specify exactly 1 correctOptionId (found ${correctIds.length}).`
      );
    }
    for (const cid of correctIds) {
      if (!rawIds.has(cid)) {
        errors.push(
          `correctOptionId "${cid}" does not match any option id (${Array.from(rawIds).join(', ')}).`
        );
      }
    }
    if (input.starterCode && input.starterCode.trim().length > 0) {
      errors.push(`${parsedType} must not include starterCode.`);
    }
    if (input.runtimeRequirements) {
      errors.push(`${parsedType} must not declare code runtimeRequirements.`);
    }
  } else if (parsedType === 'fill_in_blank') {
    const blanks = (input.blanks ?? []).filter((b) => b?.id?.trim());
    if (blanks.length === 0) {
      errors.push('fill_in_blank requires at least 1 blank definition.');
    }
    const blankIds = new Set<string>();
    for (const b of blanks) {
      const idKey = b.id.trim().toLowerCase();
      if (blankIds.has(idKey)) {
        errors.push(`fill_in_blank contains duplicate blank id "${b.id}".`);
      }
      blankIds.add(idKey);
      const accepted = (b.acceptedAnswers ?? []).map((a) => a.trim()).filter(Boolean);
      if (accepted.length === 0) {
        errors.push(`fill_in_blank blank "${b.id}" must specify at least 1 acceptedAnswer.`);
      }
    }
    if (input.starterCode && input.starterCode.trim().length > 0) {
      errors.push('fill_in_blank must not include starterCode.');
    }
    if (input.runtimeRequirements) {
      errors.push('fill_in_blank must not declare code runtimeRequirements.');
    }
  } else if (parsedType === 'concept_check') {
    const qs = input.conceptQuestions ?? [];
    if (qs.length < 3) {
      errors.push(
        `concept_check requires at least 3 questions covering the lesson concepts (found ${qs.length}).`
      );
    } else if (qs.length > 8) {
      errors.push(`concept_check allows at most 8 questions (found ${qs.length}).`);
    }
    const seenIds = new Set<string>();
    const seenConcepts = new Set<string>();
    const seenPrompts = new Set<string>();
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const qId = (q?.id ?? '').trim();
      const conceptTag = (q?.conceptTag ?? '').trim();
      if (!qId) {
        errors.push(`conceptQuestions[${i}] requires a non-empty id.`);
      } else if (seenIds.has(qId.toLowerCase())) {
        errors.push(`conceptQuestions[${i}] duplicates id "${qId}".`);
      } else {
        seenIds.add(qId.toLowerCase());
      }
      if (!conceptTag) {
        errors.push(`conceptQuestions[${i}] requires a non-empty conceptTag.`);
      } else if (seenConcepts.has(conceptTag.toLowerCase())) {
        errors.push(
          `conceptQuestions[${i}] duplicates conceptTag "${conceptTag}"; each question should cover a distinct concept.`
        );
      } else {
        seenConcepts.add(conceptTag.toLowerCase());
      }
      const normalizedPrompt = (q?.prompt ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (normalizedPrompt.length < 8) {
        errors.push(`conceptQuestions[${i}] prompt is missing or too short.`);
      } else if (seenPrompts.has(normalizedPrompt)) {
        errors.push(
          `conceptQuestions[${i}] duplicates another question prompt; each question must test a distinct concept without redundancy.`
        );
      } else {
        seenPrompts.add(normalizedPrompt);
      }
      if (!(q?.explanation ?? '').trim()) {
        errors.push(`conceptQuestions[${i}] requires a non-empty explanation.`);
      }
      if (q.type === 'multiple_choice' || q.type === 'multiple_select') {
        const opts = (q.options ?? []).filter((o) => o?.id?.trim() && o?.label?.trim());
        if (opts.length < 3) {
          errors.push(
            `conceptQuestions[${i}] (${q.type}) requires at least 3 options (found ${opts.length}).`
          );
        }
        const optIds = new Set<string>();
        const optLabels = new Set<string>();
        for (const o of opts) {
          const ok = o.id.trim().toLowerCase();
          const lk = o.label.trim().toLowerCase();
          if (optIds.has(ok)) {
            errors.push(`conceptQuestions[${i}] has duplicate option id "${o.id}".`);
          }
          optIds.add(ok);
          if (optLabels.has(lk)) {
            errors.push(`conceptQuestions[${i}] has duplicate option label "${o.label}".`);
          }
          optLabels.add(lk);
          if (/^option\s+[a-f0-9]$/i.test(o.label.trim())) {
            errors.push(`conceptQuestions[${i}] contains placeholder option "${o.label}".`);
          }
        }
        const rawOptIds = new Set(opts.map((o) => o.id.trim()));
        const correctIds = (q.correctOptionIds ?? []).map((id) => id.trim()).filter(Boolean);
        if (correctIds.length === 0) {
          errors.push(`conceptQuestions[${i}] (${q.type}) must specify correctOptionIds.`);
        } else if (q.type === 'multiple_choice' && correctIds.length !== 1) {
          errors.push(
            `conceptQuestions[${i}] (multiple_choice) must specify exactly 1 correctOptionId.`
          );
        }
        for (const cid of correctIds) {
          if (!rawOptIds.has(cid)) {
            errors.push(
              `conceptQuestions[${i}] correctOptionId "${cid}" does not match any option id.`
            );
          }
        }
      } else if (q.type === 'fill_in_blank') {
        const blanks = (q.blanks ?? []).filter((b) => b?.id?.trim());
        if (blanks.length === 0) {
          errors.push(`conceptQuestions[${i}] (fill_in_blank) requires at least 1 blank.`);
        }
        const blankIds = new Set<string>();
        for (const b of blanks) {
          const bk = b.id.trim().toLowerCase();
          if (blankIds.has(bk)) {
            errors.push(`conceptQuestions[${i}] has duplicate blank id "${b.id}".`);
          }
          blankIds.add(bk);
          const accepted = (b.acceptedAnswers ?? []).map((a) => a.trim()).filter(Boolean);
          if (accepted.length === 0) {
            errors.push(
              `conceptQuestions[${i}] blank "${b.id}" must specify at least 1 acceptedAnswer.`
            );
          }
        }
      } else {
        errors.push(`conceptQuestions[${i}] has invalid type "${String(q.type)}".`);
      }
    }
    if (input.starterCode && input.starterCode.trim().length > 0) {
      errors.push('concept_check must not include starterCode.');
    }
    if (input.runtimeRequirements) {
      errors.push('concept_check must not declare code runtimeRequirements.');
    }
  } else if (parsedType === 'code_editor' || parsedType === 'debugging') {
    const lang = normalizeLabLangStrict(
      input.language ?? input.runtimeRequirements?.language
    );
    if (!lang) {
      errors.push(
        `${parsedType} requires a supported programming language (python, javascript, typescript, go, or csharp).`
      );
    }
    const rawStarter = (input.starterCode ?? '').trim();
    if (!rawStarter) {
      errors.push(`${parsedType} requires non-empty starterCode.`);
    } else if (lang) {
      const repaired = repairStarterCode(rawStarter, lang);
      const syntax = validateStarterCodeSyntax(repaired, lang, {
        pythonAstCheck: input.pythonAstCheck,
      });
      if (!syntax.valid) {
        errors.push(
          `${parsedType} starterCode failed ${lang} syntax validation: ${syntax.errors.join('; ')}`
        );
      }
      if (ARTIFICIAL_SIGNATURE_RE.test(repaired)) {
        errors.push(
          `${parsedType} starterCode uses an artificial/placeholder function name ("${(repaired.match(ARTIFICIAL_SIGNATURE_RE) ?? [''])[0]}"). Use a domain-meaningful signature matching the lesson task.`
        );
      }
      if (NON_CODING_TODO_PROSE_RE.test(repaired)) {
        errors.push(
          `${parsedType} starterCode embeds non-coding or generic rubric prose inside a TODO comment.`
        );
      }
      if (SHELL_ONLY_OPERATION_IN_CODE_RE.test(repaired)) {
        errors.push(
          `${parsedType} starterCode contains shell/CLI activation or package-install commands that cannot run in the ${lang} code runtime.`
        );
      }

      const sig =
        input.targetSignature?.trim() ||
        extractTargetSignatureFromCode(repaired, lang);
      if (!sig) {
        errors.push(
          `${parsedType} must define or expose a clear targetSignature (function, class, method, or route).`
        );
      } else if (ARTIFICIAL_SIGNATURE_RE.test(sig)) {
        errors.push(
          `${parsedType} targetSignature "${sig}" is artificial/placeholder.`
        );
      }
    }

    const examples = input.expectedExamples ?? [];
    for (const ex of examples) {
      if (DESCRIPTIVE_NON_EXECUTABLE_OUTPUT_RE.test((ex.output ?? '').trim())) {
        errors.push(
          `expectedExamples output "${ex.output}" is a prose description rather than a concrete testable value/payload.`
        );
      }
      if (UNDECLARED_TEST_VAR_INPUT_RE.test((ex.input ?? '').trim())) {
        errors.push(
          `expectedExamples input "${ex.input}" references undeclared test variables (use HTTP "GET /path" or direct function calls instead).`
        );
      }
    }
    for (const vc of input.visibleChecks ?? []) {
      if (
        vc.expectedOutput &&
        DESCRIPTIVE_NON_EXECUTABLE_OUTPUT_RE.test(vc.expectedOutput.trim())
      ) {
        errors.push(
          `visibleCheck expectedOutput "${vc.expectedOutput}" is a prose description rather than a concrete testable value.`
        );
      }
    }

    const hasHarness = Boolean(input.sandboxTestCode?.trim());
    const hasPrivateTests = Boolean(
      input.privateTestCases && input.privateTestCases.length > 0
    );
    const hasConcreteIoExamples =
      examples.length > 0 &&
      examples.every(
        (ex) =>
          Boolean(ex.input?.trim()) &&
          Boolean(ex.output?.trim()) &&
          !DESCRIPTIVE_NON_EXECUTABLE_OUTPUT_RE.test(ex.output.trim())
      );
    const hasConcreteVisibleChecks = Boolean(
      input.visibleChecks &&
        input.visibleChecks.some(
          (vc) => Boolean(vc.input?.trim()) && Boolean(vc.expectedOutput?.trim())
        )
    );

    if (
      lang &&
      ['python', 'javascript', 'typescript'].includes(lang) &&
      !hasHarness &&
      !hasPrivateTests &&
      !hasConcreteIoExamples &&
      !hasConcreteVisibleChecks
    ) {
      errors.push(
        `${parsedType} in ${lang} must include executable checks (sandboxTestCode, privateTestCases, or concrete input/output expectedExamples).`
      );
    }

    if (hasHarness) {
      const harness = input.sandboxTestCode!.trim();
      if (/\b(?:__import__\s*\(|eval\s*\(|exec\s*\(|subprocess\b|os\.system\s*\()/.test(harness)) {
        errors.push(
          'sandboxTestCode contains prohibited dynamic execution or subprocess primitives.'
        );
      }
      if (lang === 'python') {
        const harnessSyntax = validateStarterCodeSyntax(harness, 'python', {
          pythonAstCheck: input.pythonAstCheck,
        });
        if (!harnessSyntax.valid) {
          errors.push(
            `sandboxTestCode failed Python syntax validation: ${harnessSyntax.errors.join('; ')}`
          );
        }
      }
    }
  } else if (parsedType === 'terminal_command') {
    const cmds = (input.acceptedCommands ?? [])
      .map((c) => c.trim())
      .filter(Boolean);
    if (cmds.length === 0) {
      errors.push(
        'terminal_command requires acceptedCommands with at least 1 valid expected CLI command.'
      );
    }
    for (const cmd of cmds) {
      if (/^(?:def\s+|function\s+|class\s+)/.test(cmd)) {
        errors.push(
          `terminal_command acceptedCommand "${cmd}" looks like application source code rather than a shell command.`
        );
      }
    }
    if (input.starterCode && /\b(?:def\s+|function\s+|class\s+)/.test(input.starterCode)) {
      errors.push('terminal_command must not include a function/class starterCode stub.');
    }
    if (input.runtimeRequirements) {
      errors.push('terminal_command must not declare Python/JS code runtimeRequirements.');
    }
  } else if (parsedType === 'numerical') {
    if (
      typeof input.expectedNumericValue !== 'number' ||
      !Number.isFinite(input.expectedNumericValue)
    ) {
      errors.push('numerical challenge requires a finite expectedNumericValue.');
    }
    if (
      typeof input.numericTolerance !== 'number' ||
      !Number.isFinite(input.numericTolerance) ||
      input.numericTolerance < 0
    ) {
      errors.push(
        'numerical challenge requires an explicit non-negative finite numericTolerance.'
      );
    }
    if (input.starterCode?.trim()) {
      errors.push('numerical challenge must not include code starterCode.');
    }
    if (
      (input.requireVerifiedExpression || input.calculationExpression !== undefined) &&
      typeof input.expectedNumericValue === 'number' &&
      Number.isFinite(input.expectedNumericValue) &&
      typeof input.numericTolerance === 'number' &&
      Number.isFinite(input.numericTolerance) &&
      input.numericTolerance >= 0
    ) {
      const mathCheck = verifyNumericalChallengeAnswer({
        calculationExpression: input.calculationExpression,
        expectedNumericValue: input.expectedNumericValue,
        numericTolerance: input.numericTolerance,
        numericUnit: input.numericUnit,
        roundingInstruction: input.roundingInstruction,
        prompt: promptText,
      });
      if (!mathCheck.verified) {
        errors.push(...mathCheck.errors);
      }
    }
  } else if (parsedType === 'sequence') {
    const items = (input.sequenceItems ?? []).filter(
      (it) => it?.id?.trim() && it?.label?.trim()
    );
    const correctIds = (input.correctSequenceIds ?? [])
      .map((id) => id.trim())
      .filter(Boolean);
    if (items.length < 3) {
      errors.push(
        `sequence challenge requires at least 3 sequenceItems (found ${items.length}).`
      );
    }
    const itemIdSet = new Set(items.map((it) => it.id.trim()));
    if (itemIdSet.size !== items.length) {
      errors.push('sequence challenge contains duplicate sequenceItems ids.');
    }
    if (correctIds.length !== items.length) {
      errors.push(
        `sequence challenge correctSequenceIds length (${correctIds.length}) must match sequenceItems length (${items.length}).`
      );
    } else {
      const correctSet = new Set(correctIds);
      if (
        correctSet.size !== items.length ||
        correctIds.some((id) => !itemIdSet.has(id))
      ) {
        errors.push(
          'sequence challenge correctSequenceIds must be an exact permutation of sequenceItems ids.'
        );
      }
    }
    if (input.starterCode?.trim()) {
      errors.push('sequence challenge must not include code starterCode.');
    }
  } else if (parsedType === 'scenario') {
    const contextLen =
      (input.scenarioContext ?? '').trim().length + promptText.length;
    if (contextLen < 35) {
      errors.push(
        'scenario challenge requires a realistic situational prompt or scenarioContext.'
      );
    }
    if (criteriaList.length < 2) {
      errors.push(
        'scenario challenge requires a defined evaluation rubric with at least 2 acceptanceCriteria.'
      );
    }
    if (input.starterCode && ARTIFICIAL_SIGNATURE_RE.test(input.starterCode)) {
      errors.push('scenario challenge must not include artificial starterCode stubs.');
    }
  } else if (
    parsedType === 'short_text' ||
    parsedType === 'structured_response'
  ) {
    if (criteriaList.length < 1) {
      errors.push(
        `${parsedType} challenge requires defined evaluation criteria (acceptanceCriteria).`
      );
    }
    if (input.starterCode && ARTIFICIAL_SIGNATURE_RE.test(input.starterCode)) {
      errors.push(`${parsedType} challenge must not include artificial starterCode stubs.`);
    }
  }

  // 4. Hints quality & alignment check
  const hintTexts = (input.hints ?? [])
    .map((h) =>
      typeof h === 'string'
        ? h.trim()
        : (h?.guidance ?? h?.prompt ?? '').trim()
    )
    .filter(Boolean);

  if (hintTexts.length === 0) {
    errors.push('Challenge must include at least 1 actionable hint.');
  } else {
    for (const h of hintTexts) {
      if (GENERIC_HINT_RE.test(h)) {
        errors.push(`Hint "${h.slice(0, 60)}" is generic filler and does not help solve the challenge.`);
      }
      if (
        (parsedType === 'code_editor' || parsedType === 'debugging') &&
        /\bselect\s+option\s+[a-f]\b/i.test(h)
      ) {
        errors.push(`Hint "${h.slice(0, 60)}" refers to multiple-choice options on a coding challenge.`);
      }
      if (
        (parsedType === 'multiple_choice' ||
          parsedType === 'multiple_select' ||
          parsedType === 'terminal_command') &&
        /\b(?:return\s+type\s+of\s+your\s+function|def\s+verify_)\b/i.test(h)
      ) {
        errors.push(`Hint "${h.slice(0, 60)}" refers to a function implementation on a ${parsedType} challenge.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    interactionType: parsedType,
    errors,
  };
}

/**
 * Explicit allowlist serializer for an embedded Lesson Exercise.
 * Strictly separates public examples/checks from server-private answer keys,
 * rubrics, reference solutions, and hidden assertions.
 */
export function toPublicLessonExercise(exe: Exercise): PublicLessonExercise {
  const examples = exe.publicExamples ?? exe.expectedExamples;
  const resolvedInteractionType = resolveChallengeInteractionType({
    interactionType: exe.interactionType,
    responseFormat: exe.responseFormat,
    options: exe.options,
    correctOptionIds: exe.correctOptionIds,
    blanks: exe.blanks,
    conceptQuestions: exe.conceptQuestions,
    expectedNumericValue: exe.expectedNumericValue,
    acceptedCommands: exe.acceptedCommands,
    sequenceItems: exe.sequenceItems,
    starterCode: exe.starterCode,
    type: exe.type,
  });
  return {
    id: exe.id,
    lessonId: exe.lessonId,
    title: exe.title,
    type: exe.type,
    interactionType: resolvedInteractionType,
    prompt: exe.prompt,
    ...(exe.scenarioContext !== undefined ? { scenarioContext: exe.scenarioContext } : {}),
    ...(exe.starterCode !== undefined ? { starterCode: exe.starterCode } : {}),
    ...(exe.language !== undefined ? { language: exe.language } : {}),
    ...(exe.entryFileName !== undefined ? { entryFileName: exe.entryFileName } : {}),
    acceptanceCriteria: [...exe.acceptanceCriteria],
    hints: [...exe.hints],
    verificationMode: exe.verificationMode,
    ...(exe.responseFormat !== undefined ? { responseFormat: exe.responseFormat } : {}),
    ...(exe.options ? { options: exe.options.map((o) => ({ id: o.id, label: o.label })) } : {}),
    ...(exe.blanks
      ? {
          blanks: exe.blanks.map((b) => ({
            id: b.id,
            ...(b.label !== undefined ? { label: b.label } : {}),
            ...(b.placeholder !== undefined ? { placeholder: b.placeholder } : {}),
          })),
        }
      : {}),
    ...(exe.conceptQuestions
      ? {
          conceptQuestions: exe.conceptQuestions.map((q) => ({
            id: q.id,
            conceptTag: q.conceptTag,
            type: q.type,
            prompt: q.prompt,
            ...(q.options
              ? { options: q.options.map((o) => ({ id: o.id, label: o.label })) }
              : {}),
            ...(q.blanks
              ? {
                  blanks: q.blanks.map((b) => ({
                    id: b.id,
                    ...(b.label !== undefined ? { label: b.label } : {}),
                    ...(b.placeholder !== undefined ? { placeholder: b.placeholder } : {}),
                  })),
                }
              : {}),
          })),
        }
      : {}),
    ...(exe.numericUnit !== undefined ? { numericUnit: exe.numericUnit } : {}),
    ...(exe.roundingInstruction !== undefined
      ? { roundingInstruction: exe.roundingInstruction }
      : {}),
    ...(exe.terminalPrompt !== undefined ? { terminalPrompt: exe.terminalPrompt } : {}),
    ...(exe.starterCommand !== undefined ? { starterCommand: exe.starterCommand } : {}),
    ...(exe.sequenceItems
      ? {
          sequenceItems: presentPublicSequenceItems(
            exe.sequenceItems,
            exe.correctSequenceIds,
            exe.id
          ),
        }
      : {}),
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
    exercises: lesson.exercises.map(sanitizeExerciseForClient) as Exercise[],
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
