import React, { useMemo, useRef, useState } from 'react';
import type {
  ChallengeExpectedExample,
  ChallengeVisibleCheck,
  LabLanguage,
} from '../../../shared/types';
import type {
  ExecutionMode,
  ExecutionProgressPhase,
  ExecutionRuntimeId,
  ExecutionTestCaseResult,
} from '../../../shared/executionContract';

export interface CodeTerminalOutput {
  executionId?: string;
  status: string;
  passed: boolean;
  executed?: boolean;
  mode?: ExecutionMode;
  runtimeId?: ExecutionRuntimeId;
  runtimeName?: string;
  runtimeVersion?: string;
  stdout: string;
  stderr: string;
  compilationError?: string;
  runtimeError?: string;
  testResults?: ExecutionTestCaseResult[];
  passedTests?: number;
  failedTests?: number;
  totalTests?: number;
  durationMs: number;
  unavailableReason?: string;
  unsupportedReason?: string;
  limitationNote?: string;
}

export interface CodeRuntimeBadge {
  label: string;
  supported: boolean;
  mode: ExecutionMode;
  reason?: string;
}

export interface CodeSubmissionBanner {
  attemptNumber: number;
  outcomeLabel: string;
  outcomeTone: 'success' | 'warning' | 'info' | 'error';
  onEditAndRetry: () => void;
  retrying?: boolean;
}

interface CodeIdeEditorProps {
  id?: string;
  fileName: string;
  language: LabLanguage;
  value: string;
  onChange: (next: string) => void;
  onRunShortcut?: () => void;
  readOnly?: boolean;
  submissionBanner?: CodeSubmissionBanner | null;
  /** Optional workbench terminal integration (Dometrain / VS Code style bottom panel) */
  terminalOutput?: CodeTerminalOutput | null;
  runningCode?: boolean;
  executionPhase?: ExecutionProgressPhase | null;
  executionPhaseDetail?: string | null;
  onRunCode?: () => void;
  onCancelRun?: () => void;
  onClearTerminal?: () => void;
  runtimeBadge?: CodeRuntimeBadge | null;
  starterCode?: string;
  onResetStarter?: () => void;
  editorHeightClass?: string;
  /** Full-bleed Dometrain studio mode: fills parent height without outer card borders */
  fullHeight?: boolean;
  onSubmitCode?: () => void;
  submittingCode?: boolean;
  submitDisabled?: boolean;
  submitLabel?: string;
  extraToolbarActions?: React.ReactNode;
  testCriteria?: string[];
  visibleChecks?: ChallengeVisibleCheck[];
  expectedExamples?: ChallengeExpectedExample[];
  submittedTestResults?: ExecutionTestCaseResult[];
  submittedTestSummary?: {
    passed: boolean;
    passedTests: number;
    totalTests: number;
    durationMs?: number;
    scorePercent?: number;
  } | null;
  resultTabContent?: React.ReactNode;
  resultTabBadge?: { label: string; tone: 'pass' | 'partial' | 'fail' } | null;
  resultVersion?: number;
}

const KEYWORDS_BY_LANG: Record<LabLanguage, Set<string>> = {
  javascript: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'default', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from',
    'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of',
    'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
    'typeof', 'undefined', 'var', 'void', 'while', 'yield',
  ]),
  typescript: new Set([
    'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class',
    'const', 'continue', 'default', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in',
    'instanceof', 'interface', 'keyof', 'let', 'never', 'new', 'null', 'number',
    'of', 'private', 'protected', 'public', 'readonly', 'return', 'static',
    'string', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
    'typeof', 'undefined', 'unknown', 'var', 'void', 'while',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
    'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass',
    'raise', 'return', 'True', 'try', 'while', 'with', 'yield',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
    'fallthrough', 'false', 'for', 'func', 'go', 'goto', 'if', 'import',
    'interface', 'map', 'nil', 'package', 'range', 'return', 'select', 'struct',
    'switch', 'true', 'type', 'var', 'error', 'string', 'int', 'bool', 'byte',
  ]),
  csharp: new Set([
    'abstract', 'as', 'async', 'await', 'base', 'bool', 'break', 'byte', 'case',
    'catch', 'char', 'class', 'const', 'continue', 'decimal', 'default', 'do',
    'double', 'else', 'enum', 'false', 'finally', 'float', 'for', 'foreach', 'if',
    'in', 'int', 'interface', 'internal', 'is', 'lock', 'long', 'namespace', 'new',
    'null', 'object', 'override', 'private', 'protected', 'public', 'readonly',
    'record', 'ref', 'return', 'sealed', 'static', 'string', 'struct', 'switch',
    'this', 'throw', 'true', 'try', 'typeof', 'using', 'var', 'virtual', 'void',
    'while',
  ]),
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightCodeHtml(code: string, language: LabLanguage): string {
  const keywords = KEYWORDS_BY_LANG[language] ?? KEYWORDS_BY_LANG.javascript;
  const commentRegex =
    language === 'python'
      ? /#[^\n]*/g
      : /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

  // Tokenize comments, strings, numbers, identifiers, and other text safely
  const tokenRegex = new RegExp(
    `(${commentRegex.source})|("([^"\\\\]|\\\\.)*"|'([^'\\\\]|\\\\.)*'|\`([^\`\\\\]|\\\\.)*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*\\b)`,
    'g'
  );

  let out = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }
    const [full, comment, str, , , , num, ident] = match;
    if (comment) {
      if (/\bTODO\b/i.test(full)) {
        out += `<span class="text-amber-300/95 bg-amber-500/10 rounded px-0.5 italic">${escapeHtml(full)}</span>`;
      } else {
        out += `<span class="text-slate-500 italic">${escapeHtml(full)}</span>`;
      }
    } else if (str) {
      out += `<span class="text-emerald-300">${escapeHtml(full)}</span>`;
    } else if (num) {
      out += `<span class="text-amber-300">${escapeHtml(full)}</span>`;
    } else if (ident) {
      if (keywords.has(ident)) {
        out += `<span class="text-violet-300 font-medium">${escapeHtml(full)}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident)) {
        out += `<span class="text-cyan-300">${escapeHtml(full)}</span>`;
      } else {
        out += escapeHtml(full);
      }
    } else {
      out += escapeHtml(full);
    }
    lastIdx = tokenRegex.lastIndex;
  }

  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  // Trailing newline ensures overlay height stays aligned with textarea
  return out + (code.endsWith('\n') ? ' ' : '');
}

interface CompletionItem {
  label: string;
  insertText?: string;
  kind: 'kw' | 'cls' | 'fn' | 'var' | 'prop';
  detail?: string;
}

const INTELLISENSE_BY_LANG: Record<LabLanguage, CompletionItem[]> = {
  python: [
    { label: 'BaseModel', kind: 'cls', detail: 'pydantic.BaseModel' },
    { label: 'Field', insertText: 'Field(', kind: 'fn', detail: 'pydantic.Field(default=..., ge=..., le=...)' },
    { label: 'field_validator', insertText: 'field_validator(', kind: 'fn', detail: 'pydantic v2 validator decorator' },
    { label: 'model_validator', insertText: 'model_validator(', kind: 'fn', detail: 'pydantic v2 model validator' },
    { label: 'ValidationError', kind: 'cls', detail: 'pydantic.ValidationError' },
    { label: 'ConfigDict', insertText: 'ConfigDict(', kind: 'cls', detail: 'pydantic.ConfigDict' },
    { label: 'FastAPI', insertText: 'FastAPI()', kind: 'cls', detail: 'fastapi.FastAPI app' },
    { label: 'APIRouter', insertText: 'APIRouter()', kind: 'cls', detail: 'fastapi.APIRouter' },
    { label: 'Depends', insertText: 'Depends(', kind: 'fn', detail: 'fastapi.Depends' },
    { label: 'HTTPException', insertText: 'HTTPException(status_code=400, detail="")', kind: 'cls', detail: 'fastapi.HTTPException' },
    { label: 'BackgroundTasks', kind: 'cls', detail: 'fastapi.BackgroundTasks' },
    { label: 'StreamingResponse', insertText: 'StreamingResponse(', kind: 'cls', detail: 'fastapi.responses.StreamingResponse' },
    { label: 'Optional', insertText: 'Optional[', kind: 'cls', detail: 'typing.Optional' },
    { label: 'List', insertText: 'List[', kind: 'cls', detail: 'typing.List' },
    { label: 'Dict', insertText: 'Dict[', kind: 'cls', detail: 'typing.Dict' },
    { label: 'Annotated', insertText: 'Annotated[', kind: 'cls', detail: 'typing.Annotated' },
    { label: 'OrderedDict', insertText: 'OrderedDict()', kind: 'cls', detail: 'collections.OrderedDict' },
    { label: 'from pydantic import BaseModel, Field', kind: 'kw', detail: 'import Pydantic core' },
    { label: 'from fastapi import FastAPI, Depends, HTTPException', kind: 'kw', detail: 'import FastAPI core' },
    { label: 'from typing import List, Optional, Dict', kind: 'kw', detail: 'import typing helpers' },
    { label: 'async def', insertText: 'async def ', kind: 'kw', detail: 'async function' },
    { label: 'def', insertText: 'def ', kind: 'kw', detail: 'function definition' },
    { label: 'class', insertText: 'class ', kind: 'kw', detail: 'class definition' },
    { label: 'return', insertText: 'return ', kind: 'kw', detail: 'return statement' },
    { label: 'raise ValueError', insertText: 'raise ValueError("")', kind: 'fn', detail: 'raise ValueError' },
    { label: 'isinstance', insertText: 'isinstance(', kind: 'fn', detail: 'type check' },
    { label: 'enumerate', insertText: 'enumerate(', kind: 'fn', detail: 'indexed iteration' },
    { label: 'range', insertText: 'range(', kind: 'fn', detail: 'integer range' },
    { label: 'len', insertText: 'len(', kind: 'fn', detail: 'sequence length' },
    { label: 'move_to_end', insertText: 'move_to_end(', kind: 'prop', detail: 'OrderedDict.move_to_end(key)' },
    { label: 'popitem', insertText: 'popitem(last=False)', kind: 'prop', detail: 'OrderedDict.popitem' },
    { label: 'model_dump', insertText: 'model_dump()', kind: 'prop', detail: 'Pydantic v2 dict export' },
    { label: 'model_validate', insertText: 'model_validate(', kind: 'prop', detail: 'Pydantic v2 validation' },
  ],
  javascript: [
    { label: 'function', insertText: 'function ', kind: 'kw', detail: 'function declaration' },
    { label: 'const', insertText: 'const ', kind: 'kw', detail: 'constant binding' },
    { label: 'let', insertText: 'let ', kind: 'kw', detail: 'mutable binding' },
    { label: 'return', insertText: 'return ', kind: 'kw', detail: 'return statement' },
    { label: 'async', insertText: 'async ', kind: 'kw', detail: 'async function' },
    { label: 'await', insertText: 'await ', kind: 'kw', detail: 'await promise' },
    { label: 'Math.min', insertText: 'Math.min(', kind: 'fn', detail: 'minimum value' },
    { label: 'Math.max', insertText: 'Math.max(', kind: 'fn', detail: 'maximum value' },
    { label: 'Number', insertText: 'Number(', kind: 'fn', detail: 'number conversion' },
    { label: 'Promise', kind: 'cls', detail: 'Promise constructor' },
    { label: 'Map', insertText: 'new Map()', kind: 'cls', detail: 'Map collection' },
    { label: 'Set', insertText: 'new Set()', kind: 'cls', detail: 'Set collection' },
    { label: 'JSON.stringify', insertText: 'JSON.stringify(', kind: 'fn', detail: 'serialize JSON' },
    { label: 'JSON.parse', insertText: 'JSON.parse(', kind: 'fn', detail: 'parse JSON' },
    { label: 'module.exports', insertText: 'module.exports = { ', kind: 'kw', detail: 'CommonJS export' },
    { label: 'toFixed', insertText: 'toFixed(', kind: 'prop', detail: 'Number.toFixed(digits)' },
    { label: 'filter', insertText: 'filter((item) => )', kind: 'prop', detail: 'Array.prototype.filter' },
    { label: 'map', insertText: 'map((item) => )', kind: 'prop', detail: 'Array.prototype.map' },
    { label: 'reduce', insertText: 'reduce((acc, item) => , 0)', kind: 'prop', detail: 'Array.prototype.reduce' },
    { label: 'trim', insertText: 'trim()', kind: 'prop', detail: 'String.prototype.trim' },
  ],
  typescript: [
    { label: 'interface', insertText: 'interface ', kind: 'kw', detail: 'TypeScript interface' },
    { label: 'type', insertText: 'type ', kind: 'kw', detail: 'TypeScript type alias' },
    { label: 'export', insertText: 'export ', kind: 'kw', detail: 'ES module export' },
    { label: 'private readonly', insertText: 'private readonly ', kind: 'kw', detail: 'class member' },
    { label: 'Record', insertText: 'Record<string, unknown>', kind: 'cls', detail: 'TS Record utility' },
    { label: 'Partial', insertText: 'Partial<', kind: 'cls', detail: 'TS Partial utility' },
    { label: 'Promise', insertText: 'Promise<', kind: 'cls', detail: 'async Promise type' },
    { label: 'function', insertText: 'function ', kind: 'kw', detail: 'function declaration' },
    { label: 'const', insertText: 'const ', kind: 'kw', detail: 'constant binding' },
    { label: 'return', insertText: 'return ', kind: 'kw', detail: 'return statement' },
    { label: 'throw new Error', insertText: 'throw new Error("")', kind: 'fn', detail: 'throw Error' },
    { label: 'Math.min', insertText: 'Math.min(', kind: 'fn', detail: 'minimum value' },
    { label: 'Math.max', insertText: 'Math.max(', kind: 'fn', detail: 'maximum value' },
    { label: 'toFixed', insertText: 'toFixed(', kind: 'prop', detail: 'Number.toFixed(digits)' },
  ],
  csharp: [
    { label: 'IServiceScopeFactory', kind: 'cls', detail: 'DI scope factory' },
    { label: 'CreateAsyncScope', insertText: 'CreateAsyncScope()', kind: 'prop', detail: 'create AsyncServiceScope' },
    { label: 'GetRequiredService', insertText: 'GetRequiredService<', kind: 'prop', detail: 'resolve DI service' },
    { label: 'CancellationToken', kind: 'cls', detail: 'System.Threading.CancellationToken' },
    { label: 'BackgroundService', kind: 'cls', detail: 'Microsoft.Extensions.Hosting' },
    { label: 'await using var', insertText: 'await using var ', kind: 'kw', detail: 'async disposable scope' },
  ],
  go: [
    { label: 'context.Context', kind: 'cls', detail: 'Go context interface' },
    { label: 'sync.WaitGroup', kind: 'cls', detail: 'Go WaitGroup' },
    { label: 'make(chan', insertText: 'make(chan ', kind: 'fn', detail: 'create channel' },
    { label: 'defer wg.Done()', kind: 'kw', detail: 'signal worker done' },
    { label: 'ctx.Done()', kind: 'prop', detail: 'context cancellation channel' },
  ],
};

const AUTO_CLOSE_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
};

export interface CodeDiagnostic {
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

const PYTHON_TYPING_EXPORTS = new Set([
  'Any', 'Annotated', 'Callable', 'ClassVar', 'Concatenate', 'Dict', 'Final',
  'FrozenSet', 'Generic', 'Iterable', 'Iterator', 'List', 'Literal', 'Mapping',
  'MutableMapping', 'MutableSequence', 'NamedTuple', 'NewType', 'NoReturn',
  'Optional', 'ParamSpec', 'Protocol', 'Self', 'Sequence', 'Set', 'Tuple',
  'Type', 'TypeAlias', 'TypeGuard', 'TypeVar', 'TypedDict', 'Union', 'cast',
  'overload',
]);

export function analyzeCodeDiagnostics(
  code: string,
  language: LabLanguage
): CodeDiagnostic[] {
  if (!code.trim()) return [];
  const diagnostics: CodeDiagnostic[] = [];
  const lines = code.split('\n');

  // 1. Bracket/parenthesis and string balance check across all languages,
  // tracking Python triple-quoted docstrings ("""...""", '''...'''),
  // C-style block comments (/*...*/), and JS/TS template literals (`...`) across lines.
  const stack: Array<{ ch: string; line: number }> = [];
  const matchOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const multilineIgnoredLines = new Set<number>();

  let pyTripleQuote: '"""' | "'''" | null = null;
  let pyTripleOpenLine = 1;
  let inBlockComment = false;
  let inTemplateLiteral = false;
  let templateOpenLine = 1;

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    let lineEnteredMultiline = pyTripleQuote !== null || inBlockComment || inTemplateLiteral;

    for (let j = 0; j < lineText.length; j++) {
      const ch = lineText[j];
      const next = lineText[j + 1] ?? '';
      const next2 = lineText[j + 2] ?? '';

      if (language === 'python') {
        if (pyTripleQuote) {
          lineEnteredMultiline = true;
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\') {
            escaped = true;
            continue;
          }
          if (ch === pyTripleQuote[0] && next === pyTripleQuote[1] && next2 === pyTripleQuote[2]) {
            pyTripleQuote = null;
            j += 2;
          }
          continue;
        }
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (!inSingle && !inDouble) {
          if (ch === '#') break;
          if (ch === '"' && next === '"' && next2 === '"') {
            pyTripleQuote = '"""';
            pyTripleOpenLine = i + 1;
            lineEnteredMultiline = true;
            j += 2;
            continue;
          }
          if (ch === "'" && next === "'" && next2 === "'") {
            pyTripleQuote = "'''";
            pyTripleOpenLine = i + 1;
            lineEnteredMultiline = true;
            j += 2;
            continue;
          }
        }
        if (!inDouble && ch === "'") {
          inSingle = !inSingle;
          continue;
        }
        if (!inSingle && ch === '"') {
          inDouble = !inDouble;
          continue;
        }
        if (inSingle || inDouble) continue;
      } else {
        if (inBlockComment) {
          lineEnteredMultiline = true;
          if (ch === '*' && next === '/') {
            inBlockComment = false;
            j++;
          }
          continue;
        }
        if (inTemplateLiteral) {
          lineEnteredMultiline = true;
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\') {
            escaped = true;
            continue;
          }
          if (ch === '`') {
            inTemplateLiteral = false;
          }
          continue;
        }
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (!inSingle && !inDouble) {
          if (ch === '/' && next === '/') break;
          if (ch === '/' && next === '*') {
            inBlockComment = true;
            lineEnteredMultiline = true;
            j++;
            continue;
          }
          if ((language === 'javascript' || language === 'typescript') && ch === '`') {
            inTemplateLiteral = true;
            templateOpenLine = i + 1;
            lineEnteredMultiline = true;
            continue;
          }
        }
        if (!inDouble && ch === "'") {
          inSingle = !inSingle;
          continue;
        }
        if (!inSingle && ch === '"') {
          inDouble = !inDouble;
          continue;
        }
        if (inSingle || inDouble) continue;
      }

      if (ch === '(' || ch === '[' || ch === '{') {
        stack.push({ ch, line: i + 1 });
      } else if (ch === ')' || ch === ']' || ch === '}') {
        const top = stack[stack.length - 1];
        if (!top || top.ch !== matchOpen[ch]) {
          diagnostics.push({
            line: i + 1,
            severity: 'error',
            message: `Unexpected closing "${ch}"`,
          });
        } else {
          stack.pop();
        }
      }
    }

    if (lineEnteredMultiline) {
      multilineIgnoredLines.add(i);
    }

    if (inSingle || inDouble) {
      diagnostics.push({
        line: i + 1,
        severity: 'error',
        message: 'Unclosed string literal',
      });
    }
  }
  if (pyTripleQuote !== null) {
    diagnostics.push({
      line: pyTripleOpenLine,
      severity: 'error',
      message: `Unclosed multiline string (${pyTripleQuote})`,
    });
  }
  if (inTemplateLiteral) {
    diagnostics.push({
      line: templateOpenLine,
      severity: 'error',
      message: 'Unclosed template literal',
    });
  }
  for (const unclosed of stack) {
    diagnostics.push({
      line: unclosed.line,
      severity: 'error',
      message: `Unclosed "${unclosed.ch}"`,
    });
  }

  // 2. Python-specific live checks (imports, colons, typing, Pydantic Field bounds)
  if (language === 'python') {
    for (let i = 0; i < lines.length; i++) {
      if (multilineIgnoredLines.has(i)) continue;
      const raw = lines[i];
      const trimmed = raw.replace(/#.*$/, '').trim();
      if (!trimmed) continue;

      if (/^from\s+[A-Za-z0-9_.]+\s+(?!import\b)[A-Za-z_]/.test(trimmed)) {
        diagnostics.push({
          line: i + 1,
          severity: 'error',
          message: 'SyntaxError: missing "import" keyword in "from ... import ..." statement',
        });
      }

      const typingMatch = trimmed.match(/^from\s+typing\s+import\s+(.+)$/);
      if (typingMatch) {
        const names = typingMatch[1]
          .replace(/[()]/g, '')
          .split(',')
          .map((n) => n.trim().split(/\s+as\s+/)[0].trim())
          .filter(Boolean);
        for (const name of names) {
          if (name !== '*' && !PYTHON_TYPING_EXPORTS.has(name)) {
            diagnostics.push({
              line: i + 1,
              severity: 'error',
              message: `ImportError: "${name}" does not exist in Python's "typing" module`,
            });
          }
        }
      }

      if (
        /^(async\s+def|def|class|if|elif|else|for|while|try|except|finally|with)\b/.test(
          trimmed
        ) &&
        !trimmed.endsWith(':') &&
        !trimmed.endsWith('\\') &&
        !trimmed.endsWith('(') &&
        !trimmed.endsWith(',')
      ) {
        diagnostics.push({
          line: i + 1,
          severity: 'error',
          message: 'SyntaxError: expected ":" at end of block header',
        });
      }

      // Pydantic Field(ge=..., le=...) inverted range check
      const geMatch = trimmed.match(/\bge\s*=\s*(-?\d+(?:\.\d+)?)/);
      const leMatch = trimmed.match(/\ble\s*=\s*(-?\d+(?:\.\d+)?)/);
      if (geMatch && leMatch && Number(geMatch[1]) > Number(leMatch[1])) {
        diagnostics.push({
          line: i + 1,
          severity: 'warning',
          message: `Inverted bounds: ge=${geMatch[1]} is greater than le=${leMatch[1]} (no value can satisfy both)`,
        });
      }
      const gtMatch = trimmed.match(/\bgt\s*=\s*(-?\d+(?:\.\d+)?)/);
      const ltMatch = trimmed.match(/\blt\s*=\s*(-?\d+(?:\.\d+)?)/);
      if (gtMatch && ltMatch && Number(gtMatch[1]) >= Number(ltMatch[1])) {
        diagnostics.push({
          line: i + 1,
          severity: 'warning',
          message: `Inverted bounds: gt=${gtMatch[1]} must be less than lt=${ltMatch[1]}`,
        });
      }

      // Common pydantic import typos (e.g. BaseModelodel)
      const pydanticMatch = trimmed.match(/^from\s+pydantic\s+import\s+(.+)$/);
      if (pydanticMatch) {
        const knownPydantic = new Set([
          'BaseModel', 'Field', 'ValidationError', 'ConfigDict', 'EmailStr',
          'HttpUrl', 'AnyUrl', 'SecretStr', 'StrictInt', 'StrictStr',
          'PositiveInt', 'NegativeInt', 'NonNegativeInt', 'conint', 'constr',
          'field_validator', 'model_validator', 'validator', 'root_validator',
          'computed_field', 'TypeAdapter', 'BaseSettings',
        ]);
        const importedNames = pydanticMatch[1]
          .replace(/[()]/g, '')
          .split(',')
          .map((n) => n.trim().split(/\s+as\s+/)[0].trim())
          .filter(Boolean);
        for (const name of importedNames) {
          if (name !== '*' && !knownPydantic.has(name)) {
            const suggestion = /basemodel/i.test(name)
              ? ' — did you mean "BaseModel"?'
              : /validation/i.test(name)
                ? ' — did you mean "ValidationError"?'
                : /field/i.test(name)
                  ? ' — did you mean "Field"?'
                  : '';
            diagnostics.push({
              line: i + 1,
              severity: 'error',
              message: `ImportError: "${name}" is not a standard pydantic export${suggestion}`,
            });
          }
        }
      }

      // Invalid trailing "for ..." outside a comprehension (e.g., top_k: int = Field(...) for top_k)
      if (
        /^[^#]*=\s*[^[\]{}]+\)\s+for\s+[A-Za-z_][A-Za-z0-9_]*\s*$/.test(trimmed)
      ) {
        diagnostics.push({
          line: i + 1,
          severity: 'error',
          message:
            'SyntaxError: unexpected "for ..." after assignment expression (remove trailing "for ...")',
        });
      }
    }

    // Check for undefined PascalCase types in type annotations (e.g. List[Filter])
    const definedOrImported = new Set<string>([
      'Any', 'Dict', 'List', 'Optional', 'Set', 'Tuple', 'Union', 'Literal',
      'Sequence', 'Mapping', 'Callable', 'Iterable', 'Annotated', 'Final',
      'Exception', 'ValueError', 'TypeError', 'KeyError', 'RuntimeError',
      'NotImplementedError', 'None', 'True', 'False', 'BaseModel', 'Field',
      'ValidationError',
    ]);
    for (const raw of lines) {
      const t = raw.replace(/#.*$/, '').trim();
      const cls = t.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (cls) definedOrImported.add(cls[1]);
      const impFrom = t.match(/^from\s+[A-Za-z0-9_.]+\s+import\s+(.+)$/);
      if (impFrom) {
        for (const part of impFrom[1].replace(/[()]/g, '').split(',')) {
          const alias = part.trim().split(/\s+as\s+/).pop()?.trim();
          if (alias) definedOrImported.add(alias);
        }
      }
      const impPlain = t.match(/^import\s+(.+)$/);
      if (impPlain) {
        for (const part of impPlain[1].split(',')) {
          const alias = part.trim().split(/\s+as\s+/).pop()?.trim();
          if (alias) definedOrImported.add(alias);
        }
      }
    }
    for (let i = 0; i < lines.length; i++) {
      if (multilineIgnoredLines.has(i)) continue;
      const t = lines[i].replace(/#.*$/, '').trim();
      if (!t || t.startsWith('from ') || t.startsWith('import ')) continue;
      const bracketTypes = t.match(/\[([A-Z][A-Za-z0-9_]*)\]/g) ?? [];
      for (const match of bracketTypes) {
        const typeName = match.slice(1, -1);
        if (!definedOrImported.has(typeName)) {
          diagnostics.push({
            line: i + 1,
            severity: 'error',
            message: `NameError: "${typeName}" is not defined or imported (define class ${typeName} or use a built-in type like str)`,
          });
        }
      }
    }
  }

  return diagnostics.slice(0, 8);
}

function extractFileIdentifiers(code: string): string[] {
  const seen = new Set<string>();
  const matches = code.match(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g);
  if (matches) {
    for (const m of matches) seen.add(m);
  }
  return Array.from(seen);
}

interface CodeTodoItem {
  line: number;
  text: string;
}

function extractTodoItems(code: string, language: LabLanguage): CodeTodoItem[] {
  const lines = code.split('\n');
  const items: CodeTodoItem[] = [];
  const pattern =
    language === 'python'
      ? /#\s*TODO\b[:\s-]*(.*)$/i
      : /\/\/\s*TODO\b[:\s-]*(.*)$/i;
  lines.forEach((raw, idx) => {
    const m = raw.match(pattern);
    if (m) {
      const cleaned = m[1].trim() || 'Implement this step';
      items.push({ line: idx + 1, text: cleaned });
    }
  });
  return items;
}

export const CodeIdeEditor: React.FC<CodeIdeEditorProps> = ({
  id = 'lab-code-editor',
  fileName,
  language,
  value,
  onChange,
  onRunShortcut,
  readOnly = false,
  submissionBanner = null,
  terminalOutput = null,
  runningCode = false,
  executionPhase = null,
  executionPhaseDetail = null,
  onRunCode,
  onCancelRun,
  onClearTerminal,
  runtimeBadge = null,
  starterCode,
  onResetStarter,
  editorHeightClass = 'h-75 lg:h-85',
  fullHeight = false,
  onSubmitCode,
  submittingCode = false,
  submitDisabled = false,
  submitLabel = 'Submit',
  extraToolbarActions,
  testCriteria = [],
  visibleChecks = [],
  expectedExamples = [],
  submittedTestResults = [],
  submittedTestSummary = null,
  resultTabContent,
  resultTabBadge = null,
  resultVersion = 0,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [suggestions, setSuggestions] = useState<CompletionItem[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [wordStartOffset, setWordStartOffset] = useState(0);
  const extraExamples = useMemo(
    () =>
      expectedExamples.filter(
        (ex) =>
          !visibleChecks.some(
            (vc) =>
              (vc.input ?? '').trim() === (ex.input ?? '').trim() &&
              (vc.expectedOutput ?? '').trim() === (ex.output ?? '').trim()
          )
      ),
    [expectedExamples, visibleChecks]
  );
  const effectiveChecksCount =
    (visibleChecks.length > 0 ? visibleChecks.length : testCriteria.length) +
    extraExamples.length;
  const [panelTab, setPanelTab] = useState<
    'cases' | 'todos' | 'problems' | 'terminal' | 'result'
  >(() =>
    effectiveChecksCount > 0
      ? 'cases'
      : /\bTODO\b/i.test(value)
        ? 'todos'
        : 'problems'
  );
  const [consoleCollapsed, setConsoleCollapsed] = useState(false);
  const [bannerPulse, setBannerPulse] = useState(false);

  // Always keep Test Cases tab active when running or when a run finishes
  React.useEffect(() => {
    if (runningCode || terminalOutput) {
      setPanelTab('cases');
      setConsoleCollapsed(false);
    }
  }, [terminalOutput, runningCode]);

  // Auto-switch to Result tab whenever a new submission result arrives
  React.useEffect(() => {
    if (resultVersion > 0 && resultTabContent) {
      setPanelTab('result');
      setConsoleCollapsed(false);
    }
  }, [resultVersion]);

  const lines = useMemo(() => value.split('\n'), [value]);
  const highlightedHtml = useMemo(
    () => highlightCodeHtml(value, language),
    [value, language]
  );
  const todoItems = useMemo(
    () => extractTodoItems(value, language),
    [value, language]
  );
  const diagnostics = useMemo(
    () => analyzeCodeDiagnostics(value, language),
    [value, language]
  );
  const jumpToLine = (lineNum: number) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const lineOffsets = value.split('\n');
    let offset = 0;
    for (let k = 0; k < Math.min(lineNum - 1, lineOffsets.length); k++) {
      offset += lineOffsets[k].length + 1;
    }
    ta.focus();
    ta.selectionStart = ta.selectionEnd = offset;
    setCursor({ line: lineNum, col: 1 });
  };
  const diagnosticByLine = useMemo(() => {
    const map = new Map<number, CodeDiagnostic>();
    for (const d of diagnostics) {
      const existing = map.get(d.line);
      if (!existing || (existing.severity !== 'error' && d.severity === 'error')) {
        map.set(d.line, d);
      }
    }
    return map;
  }, [diagnostics]);

  const computeCompletions = (
    text: string,
    caretPos: number,
    forceOpen = false
  ) => {
    if (readOnly) {
      setSuggestions([]);
      return;
    }
    const before = text.slice(0, caretPos);
    const wordMatch = before.match(/[A-Za-z_][A-Za-z0-9_]*$/);
    const prefix = wordMatch ? wordMatch[0] : '';
    const dotTriggered = !prefix && before.endsWith('.');

    if (!forceOpen && !dotTriggered && prefix.length < 2) {
      setSuggestions([]);
      return;
    }

    const startOffset = caretPos - prefix.length;
    const lowerPrefix = prefix.toLowerCase();

    const staticItems = INTELLISENSE_BY_LANG[language] ?? [];
    const kwItems: CompletionItem[] = Array.from(
      KEYWORDS_BY_LANG[language] ?? []
    ).map((kw) => ({ label: kw, kind: 'kw' }));
    const fileItems: CompletionItem[] = extractFileIdentifiers(text)
      .filter((ident) => ident !== prefix)
      .map((ident) => ({ label: ident, kind: 'var', detail: 'in file' }));

    const mergedMap = new Map<string, CompletionItem>();
    for (const item of [...staticItems, ...kwItems, ...fileItems]) {
      if (!mergedMap.has(item.label)) {
        mergedMap.set(item.label, item);
      }
    }

    const filtered = Array.from(mergedMap.values())
      .filter((item) => {
        if (dotTriggered) return item.kind === 'prop' || item.kind === 'fn';
        if (!lowerPrefix) return true;
        const lowerLabel = item.label.toLowerCase();
        return lowerLabel.startsWith(lowerPrefix) && lowerLabel !== lowerPrefix;
      })
      .slice(0, 8);

    setWordStartOffset(startOffset);
    setSuggestions(filtered);
    setSelectedIdx(0);
  };

  const applyCompletion = (item: CompletionItem) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const endPos = ta.selectionEnd ?? ta.selectionStart ?? value.length;
    const insert = item.insertText ?? item.label;
    const next = value.slice(0, wordStartOffset) + insert + value.slice(endPos);
    onChange(next);
    setSuggestions([]);
    const nextPos = wordStartOffset + insert.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.selectionStart = ta.selectionEnd = nextPos;
      const before = next.slice(0, nextPos);
      setCursor({
        line: before.split('\n').length,
        col: nextPos - before.lastIndexOf('\n'),
      });
    });
  };

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const updateCursor = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const pos = ta.selectionStart ?? 0;
    const before = value.slice(0, pos);
    const line = before.split('\n').length;
    const lastNl = before.lastIndexOf('\n');
    const col = pos - lastNl;
    setCursor({ line, col });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      setSuggestions([]);
      onRunShortcut?.();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.code === 'Space') {
      e.preventDefault();
      computeCompletions(value, e.currentTarget.selectionStart ?? 0, true);
      return;
    }

    if (suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyCompletion(suggestions[selectedIdx] ?? suggestions[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggestions([]);
        return;
      }
    }

    if (readOnly) return;
    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    // Auto-close brackets and quotes
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key in AUTO_CLOSE_PAIRS &&
      start === end
    ) {
      const closing = AUTO_CLOSE_PAIRS[e.key];
      const nextChar = value[start];
      if ((e.key === '"' || e.key === "'") && nextChar === e.key) {
        e.preventDefault();
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + 1;
        });
        return;
      }
      e.preventDefault();
      const next = value.slice(0, start) + e.key + closing + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 1;
      });
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const indent = language === 'python' ? '    ' : '  ';
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const linePrefix = value.slice(lineStart, start);
        const spacesToRemove = linePrefix.startsWith(indent)
          ? indent.length
          : linePrefix.startsWith(' ')
            ? 1
            : 0;
        if (spacesToRemove > 0) {
          const next =
            value.slice(0, lineStart) + value.slice(lineStart + spacesToRemove);
          onChange(next);
          requestAnimationFrame(() => {
            ta.selectionStart = Math.max(lineStart, start - spacesToRemove);
            ta.selectionEnd = Math.max(lineStart, end - spacesToRemove);
          });
        }
      } else {
        const next = value.slice(0, start) + indent + value.slice(end);
        onChange(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + indent.length;
        });
      }
      return;
    }

    if (e.key === 'Enter') {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const currentLine = value.slice(lineStart, start);
      const leadingSpaces = currentLine.match(/^\s*/)?.[0] ?? '';
      const trimmed = currentLine.trimEnd();
      const extraIndent =
        trimmed.endsWith('{') || trimmed.endsWith(':')
          ? language === 'python'
            ? '    '
            : '  '
          : '';
      if (leadingSpaces || extraIndent) {
        e.preventDefault();
        const insert = `\n${leadingSpaces}${extraIndent}`;
        const next = value.slice(0, start) + insert + value.slice(end);
        onChange(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + insert.length;
        });
      }
    }
  };

  const liveRunResults = terminalOutput?.testResults ?? [];
  const activeTestResults =
    liveRunResults.length > 0 ? liveRunResults : submittedTestResults;
  const usingSubmittedResults =
    liveRunResults.length === 0 &&
    activeTestResults.length > 0 &&
    Boolean(submittedTestSummary);
  const showWorkbenchConsole = Boolean(
    onRunCode ||
      terminalOutput ||
      activeTestResults.length > 0 ||
      diagnostics.length > 0 ||
      todoItems.length > 0 ||
      effectiveChecksCount > 0 ||
      resultTabContent
  );
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.length - errorCount;
  const canResetStarter = Boolean(
    onResetStarter && starterCode && starterCode.trim() && value !== starterCode && !readOnly
  );

  return (
    <div
      className={
        fullHeight
          ? 'h-full flex flex-col bg-[#07090E] overflow-hidden'
          : 'flex flex-col rounded-xl border border-white/12 bg-[#07090E] overflow-hidden'
      }
    >
      {/* Top Workbench Tab Bar */}
      <div className="h-11 shrink-0 px-3 border-b border-white/8 bg-[#0B0E15] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2.5 py-1 rounded-md bg-[#07090E] border border-white/10 text-xs font-mono text-slate-100 whitespace-nowrap">
            {fileName}
          </span>
          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-full bg-cyan-500/12 border border-cyan-400/20 text-cyan-300 shrink-0">
            {language}
          </span>
          {runtimeBadge && (
            <span
              data-testid="ide-runtime-badge"
              title={
                runtimeBadge.reason ??
                (runtimeBadge.mode === 'browser_formative'
                  ? 'Formative browser execution using public examples only'
                  : 'Server sandbox execution')
              }
              className={`hidden md:inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap ${
                runtimeBadge.supported
                  ? runtimeBadge.mode === 'browser_formative'
                    ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-300'
                    : 'bg-indigo-500/10 border-indigo-400/25 text-indigo-300'
                  : 'bg-amber-500/10 border-amber-400/25 text-amber-300'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  runtimeBadge.supported
                    ? runtimeBadge.mode === 'browser_formative'
                      ? 'bg-emerald-400'
                      : 'bg-indigo-400'
                    : 'bg-amber-400'
                }`}
              />
              {runtimeBadge.label}
            </span>
          )}
          {todoItems.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setPanelTab('todos');
                jumpToLine(todoItems[0].line);
              }}
              className="hidden sm:inline-flex text-[11px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap"
              title="Jump to next TODO"
            >
              ☐ {todoItems.length} TODO{todoItems.length === 1 ? '' : 's'}
            </button>
          )}
          {errorCount > 0 && (
            <button
              type="button"
              onClick={() => setPanelTab('problems')}
              className="text-[11px] font-mono text-red-300 hover:underline whitespace-nowrap"
            >
              ● {errorCount} error{errorCount === 1 ? '' : 's'}
            </button>
          )}
          {warningCount > 0 && (
            <button
              type="button"
              onClick={() => setPanelTab('problems')}
              className="text-[11px] font-mono text-amber-300 hover:underline whitespace-nowrap"
            >
              ▲ {warningCount}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {extraToolbarActions}
          {canResetStarter && (
            <button
              type="button"
              onClick={onResetStarter}
              className="inline-flex items-center justify-center px-2 py-1 rounded-md border border-white/10 bg-white/3 hover:bg-white/8 text-slate-300 text-xs font-medium transition-colors"
              title="Reset editor back to starter template"
            >
              ↺
            </button>
          )}
          {onRunCode && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                data-testid="ide-run-button"
                disabled={runningCode || !value.trim()}
                onClick={onRunCode}
                title={
                  runtimeBadge?.reason ??
                  'Run public example checks (formative check; submit for authoritative evaluation)'
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-medium transition-colors whitespace-nowrap"
              >
                <span>{runningCode ? 'Running...' : '▶ Run'}</span>
              </button>
              {runningCode && onCancelRun && (
                <button
                  type="button"
                  data-testid="ide-cancel-run-button"
                  onClick={onCancelRun}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-600/80 hover:bg-red-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                  title="Cancel active code execution"
                >
                  ■ Cancel
                </button>
              )}
            </div>
          )}
          {onSubmitCode && (
            <button
              type="button"
              disabled={submitDisabled || submittingCode}
              onClick={onSubmitCode}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              <span>{submittingCode ? 'Checking...' : submitLabel}</span>
            </button>
          )}
        </div>
      </div>

      {/* Explicit Submitted Lock Banner */}
      {readOnly && submissionBanner && (
        <div
          data-testid="ide-submission-banner"
          className={`px-3.5 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
            bannerPulse
              ? 'ring-2 ring-inset ring-blue-400/70 '
              : ''
          }${
            submissionBanner.outcomeTone === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-100'
              : submissionBanner.outcomeTone === 'warning'
                ? 'border-amber-500/30 bg-amber-500/8 text-amber-100'
                : submissionBanner.outcomeTone === 'info'
                  ? 'border-blue-500/30 bg-blue-500/8 text-blue-100'
                  : 'border-red-500/30 bg-red-500/8 text-red-100'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold">
              Attempt #{submissionBanner.attemptNumber} submitted ({submissionBanner.outcomeLabel})
            </span>
            <span className="text-slate-300 hidden sm:inline">
              — Editor is read-only to preserve your submission history.
            </span>
          </div>
          <button
            type="button"
            data-testid="ide-edit-retry-btn"
            disabled={submissionBanner.retrying}
            onClick={submissionBanner.onEditAndRetry}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors shrink-0"
          >
            <span>{submissionBanner.retrying ? 'Unlocking...' : 'Edit & Retry'}</span>
          </button>
        </div>
      )}

      {/* Main Code Canvas */}
      <div
        className={`relative flex ${
          fullHeight ? 'flex-1 min-h-50' : editorHeightClass
        } overflow-hidden font-mono text-[13px] leading-6`}
      >
        {/* Line numbers gutter */}
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="select-none overflow-hidden bg-[#0c1018] border-r border-white/8 text-right px-3 py-3 text-slate-600 shrink-0 min-w-13"
        >
          {lines.map((_, idx) => {
            const lineNum = idx + 1;
            const diag = diagnosticByLine.get(lineNum);
            return (
              <div
                key={idx}
                title={diag?.message}
                className={`flex items-center justify-end gap-1 ${
                  diag?.severity === 'error'
                    ? 'text-red-400 font-semibold'
                    : diag?.severity === 'warning'
                      ? 'text-amber-400 font-medium'
                      : lineNum === cursor.line
                        ? 'text-slate-300 font-medium'
                        : ''
                }`}
              >
                {diag && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      diag.severity === 'error' ? 'bg-red-400' : 'bg-amber-400'
                    }`}
                  />
                )}
                <span>{lineNum}</span>
              </div>
            );
          })}
        </div>

        {/* Highlighted code overlay + interactive textarea */}
        <div className="relative flex-1 overflow-hidden">
          <pre
            ref={preRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 p-3 overflow-hidden whitespace-pre text-slate-200 font-mono text-[13px] leading-6"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          <label htmlFor={id} className="sr-only">
            Code editor for {fileName}
          </label>
          <textarea
            ref={textareaRef}
            id={id}
            value={value}
            readOnly={readOnly}
            title={
              readOnly && submissionBanner
                ? 'Click Edit & Retry above to unlock the editor'
                : undefined
            }
            onMouseDown={() => {
              if (readOnly && submissionBanner) {
                setBannerPulse(true);
                window.setTimeout(() => setBannerPulse(false), 900);
              }
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              const nextPos = e.target.selectionStart ?? nextVal.length;
              onChange(nextVal);
              computeCompletions(nextVal, nextPos);
            }}
            onBlur={() => {
              setTimeout(() => setSuggestions([]), 120);
            }}
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            onClick={() => {
              updateCursor();
              setSuggestions([]);
            }}
            onKeyUp={updateCursor}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="absolute inset-0 w-full h-full resize-none bg-transparent p-3 text-transparent caret-blue-400 selection:bg-blue-500/30 font-mono text-[13px] leading-6 whitespace-pre overflow-auto focus:outline-none"
          />

          {/* IntelliSense Autocomplete Popup */}
          {suggestions.length > 0 && !readOnly && (
            <div
              role="listbox"
              aria-label="Code completions"
              style={{
                top: `${Math.min(
                  210,
                  Math.max(
                    32,
                    cursor.line * 24 - (textareaRef.current?.scrollTop ?? 0) + 14
                  )
                )}px`,
                left: `${Math.min(260, Math.max(12, cursor.col * 7.8))}px`,
              }}
              className="absolute z-30 w-72 max-w-[90%] rounded-lg border border-blue-500/35 bg-[#121826] shadow-2xl overflow-hidden py-1"
            >
              {suggestions.map((item, idx) => (
                <button
                  key={`${item.label}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === selectedIdx}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCompletion(item);
                  }}
                  className={`w-full text-left px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 transition-colors ${
                    idx === selectedIdx
                      ? 'bg-blue-600/30 text-white'
                      : 'text-slate-300 hover:bg-white/6'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[10px] px-1 rounded font-mono uppercase shrink-0 ${
                        item.kind === 'cls'
                          ? 'bg-amber-500/20 text-amber-300'
                          : item.kind === 'fn'
                            ? 'bg-sky-500/20 text-sky-300'
                            : item.kind === 'kw'
                              ? 'bg-violet-500/20 text-violet-300'
                              : item.kind === 'prop'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {item.kind}
                    </span>
                    <span className="truncate font-mono">{item.label}</span>
                  </span>
                  {item.detail && (
                    <span className="text-[10px] text-slate-400 truncate max-w-27.5">
                      {item.detail}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* SkillForge Bottom Workbench Console (collapsible) */}
      {showWorkbenchConsole && (
        <div
          className={`border-t border-white/10 bg-[#080B12] flex flex-col transition-[height] duration-150 ${
            fullHeight
              ? consoleCollapsed
                ? 'h-9 shrink-0'
                : 'h-58.75 shrink-0'
              : ''
          }`}
        >
          <div className="h-9 px-3 border-b border-white/8 bg-[#0B0E15] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1 overflow-x-auto" role="tablist">
              {(effectiveChecksCount > 0 || activeTestResults.length > 0 || Boolean(onRunCode)) && (
                <button
                  type="button"
                  role="tab"
                  data-testid="ide-test-cases-tab"
                  aria-selected={panelTab === 'cases' && !consoleCollapsed}
                  onClick={() => {
                    setPanelTab('cases');
                    setConsoleCollapsed(false);
                  }}
                  className={`px-2.5 py-2 text-[11px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    panelTab === 'cases' && !consoleCollapsed
                      ? 'border-cyan-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>
                    Test Cases (
                    {activeTestResults.length > 0
                      ? activeTestResults.length
                      : effectiveChecksCount}
                    )
                  </span>
                  {activeTestResults.length > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                        (liveRunResults.length > 0
                          ? terminalOutput?.passed
                          : submittedTestSummary?.passed)
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-red-500/20 text-red-300'
                      }`}
                    >
                      {liveRunResults.length > 0
                        ? `${
                            terminalOutput?.passedTests ??
                            liveRunResults.filter((t) => t.passed).length
                          }/${terminalOutput?.totalTests ?? liveRunResults.length}`
                        : `${
                            submittedTestSummary?.passedTests ??
                            activeTestResults.filter((t) => t.passed).length
                          }/${submittedTestSummary?.totalTests ?? activeTestResults.length}`}
                    </span>
                  )}
                </button>
              )}
              {resultTabContent && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'result' && !consoleCollapsed}
                  onClick={() => {
                    setPanelTab('result');
                    setConsoleCollapsed(false);
                  }}
                  className={`px-2.5 py-2 text-[11px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    panelTab === 'result' && !consoleCollapsed
                      ? 'border-cyan-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>Test Results</span>
                  {resultTabBadge && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                        resultTabBadge.tone === 'pass'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : resultTabBadge.tone === 'partial'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-red-500/20 text-red-300'
                      }`}
                    >
                      {resultTabBadge.label}
                    </span>
                  )}
                </button>
              )}
              {onRunCode && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'terminal' && !consoleCollapsed}
                  onClick={() => {
                    setPanelTab('terminal');
                    setConsoleCollapsed(false);
                  }}
                  className={`px-2.5 py-2 text-[11px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    panelTab === 'terminal' && !consoleCollapsed
                      ? 'border-cyan-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>Console</span>
                  {terminalOutput && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        terminalOutput.passed &&
                        terminalOutput.executed !== false &&
                        terminalOutput.status !== 'executed_no_tests'
                          ? 'bg-emerald-400'
                          : terminalOutput.status === 'executed_no_tests'
                            ? 'bg-cyan-400'
                            : terminalOutput.executed === false
                              ? 'bg-amber-400'
                              : 'bg-red-400'
                      }`}
                    />
                  )}
                </button>
              )}
              {(todoItems.length > 0 ||
                (starterCode && /\bTODO\b/i.test(starterCode))) && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'todos' && !consoleCollapsed}
                  onClick={() => {
                    setPanelTab('todos');
                    setConsoleCollapsed(false);
                  }}
                  className={`px-2.5 py-2 text-[11px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                    panelTab === 'todos' && !consoleCollapsed
                      ? 'border-cyan-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  TODOs ({todoItems.length})
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'problems' && !consoleCollapsed}
                onClick={() => {
                  setPanelTab('problems');
                  setConsoleCollapsed(false);
                }}
                className={`px-2.5 py-2 text-[11px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                  panelTab === 'problems' && !consoleCollapsed
                    ? 'border-cyan-400 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Problems ({diagnostics.length})
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!consoleCollapsed &&
                panelTab === 'terminal' &&
                terminalOutput &&
                onClearTerminal && (
                  <button
                    type="button"
                    onClick={onClearTerminal}
                    className="text-[11px] text-slate-500 hover:text-slate-200"
                  >
                    Clear
                  </button>
                )}
              <button
                type="button"
                onClick={() => setConsoleCollapsed((v) => !v)}
                aria-label={consoleCollapsed ? 'Expand console' : 'Shrink console'}
                title={consoleCollapsed ? 'Expand console' : 'Minimize console'}
                className="px-1.5 py-0.5 rounded text-[11px] font-mono text-slate-400 hover:text-white hover:bg-white/6"
              >
                {consoleCollapsed ? '▴' : '▾'}
              </button>
            </div>
          </div>

          {!consoleCollapsed && (
          <div
            className={`p-3 overflow-y-auto text-xs space-y-2 ${
              fullHeight ? 'flex-1 min-h-0' : 'min-h-23 max-h-48'
            }`}
          >
            {panelTab === 'cases' ? (
              <div className="space-y-2" data-testid="ide-test-cases-panel">
                {runningCode ? (
                  <div
                    data-testid="ide-run-loading-banner"
                    aria-live="polite"
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-cyan-500/35 bg-cyan-500/10 text-[11px] font-medium text-cyan-200"
                  >
                    <span>
                      Running test cases...{' '}
                      <span className="font-mono opacity-85">
                        {executionPhaseDetail ||
                          (executionPhase === 'loading_runtime'
                            ? 'Loading Python runtime...'
                            : executionPhase === 'installing_packages'
                              ? 'Installing packages...'
                              : executionPhase === 'transpiling'
                                ? 'Transpiling TypeScript...'
                                : 'Executing...')}
                      </span>
                    </span>
                    {onCancelRun && (
                      <button
                        type="button"
                        onClick={onCancelRun}
                        className="px-2 py-0.5 rounded bg-red-600/80 hover:bg-red-500 text-white text-[10px]"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ) : terminalOutput ? (
                  <div
                    data-testid="ide-run-status-banner"
                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border text-[11px] font-medium ${
                      terminalOutput.passed &&
                      terminalOutput.executed !== false &&
                      terminalOutput.status !== 'executed_no_tests'
                        ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200'
                        : terminalOutput.status === 'executed_no_tests'
                          ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
                          : 'border-red-500/40 bg-red-500/12 text-red-200'
                    }`}
                  >
                    <span>
                      {terminalOutput.passed &&
                      terminalOutput.executed !== false &&
                      terminalOutput.status !== 'executed_no_tests'
                        ? `✓ Passed (${terminalOutput.passedTests ?? 0}/${terminalOutput.totalTests ?? 0} test cases in ${terminalOutput.durationMs}ms) — Click Submit to complete and unlock Next Lesson.`
                        : terminalOutput.status === 'executed_no_tests'
                          ? `Ran cleanly (${terminalOutput.durationMs}ms) — no runnable public test cases; inspect Console or click Submit.`
                          : terminalOutput.totalTests && terminalOutput.totalTests > 0
                            ? `✕ Failed (${terminalOutput.passedTests ?? 0}/${terminalOutput.totalTests} test cases passed) — Compare Expected vs Your Output below.`
                            : `✕ Run did not pass (${terminalOutput.status}) — inspect Console for details.`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPanelTab('terminal')}
                      className="text-[10px] font-mono underline opacity-85 hover:opacity-100 shrink-0"
                    >
                      View Console
                    </button>
                  </div>
                ) : usingSubmittedResults && submittedTestSummary ? (
                  <div
                    data-testid="ide-submitted-status-banner"
                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border text-[11px] font-medium ${
                      submittedTestSummary.passed
                        ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200'
                        : 'border-red-500/40 bg-red-500/12 text-red-200'
                    }`}
                  >
                    <span>
                      {submittedTestSummary.passed
                        ? `✓ Passed (${submittedTestSummary.passedTests}/${submittedTestSummary.totalTests} sandbox tests${
                            submittedTestSummary.durationMs !== undefined
                              ? ` in ${submittedTestSummary.durationMs}ms`
                              : ''
                          } · ${Math.round(submittedTestSummary.scorePercent ?? 100)}%)`
                        : `✕ ${submittedTestSummary.passedTests}/${submittedTestSummary.totalTests} sandbox tests passed — inspect test results below.`}
                    </span>
                    {resultTabContent && (
                      <button
                        type="button"
                        onClick={() => setPanelTab('result')}
                        className="text-[10px] font-mono underline opacity-85 hover:opacity-100 shrink-0"
                      >
                        View Test Results
                      </button>
                    )}
                  </div>
                ) : null}

                {!runningCode &&
                  terminalOutput &&
                  (terminalOutput.compilationError || terminalOutput.runtimeError) && (
                    <div
                      data-testid="ide-cases-error-box"
                      className="px-3 py-2 rounded-lg border border-red-500/35 bg-red-500/10 space-y-1 font-mono"
                    >
                      <div className="text-[10px] uppercase tracking-wider text-red-300 font-semibold">
                        {terminalOutput.compilationError
                          ? 'Compilation / Syntax Error'
                          : 'Runtime Error / Traceback'}
                      </div>
                      <pre className="text-[11px] text-red-200 whitespace-pre-wrap overflow-x-auto">
                        {terminalOutput.compilationError ?? terminalOutput.runtimeError}
                      </pre>
                    </div>
                  )}

                {activeTestResults.length > 0 ? (
                  <div className="space-y-1.5">
                    {activeTestResults.map((tr) => (
                      <div
                        key={tr.id}
                        data-testid={`ide-test-case-${tr.passed ? 'pass' : 'fail'}`}
                        className={`px-3 py-2 rounded-lg border space-y-1.5 ${
                          tr.passed
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
                            : 'border-red-500/40 bg-red-500/10 text-red-100'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-5 h-5 rounded border flex items-center justify-center text-[10px] font-mono font-bold shrink-0 ${
                                tr.passed
                                  ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                                  : 'bg-red-500/25 border-red-400/50 text-red-200'
                              }`}
                            >
                              {tr.passed ? '✓' : '✕'}
                            </span>
                            <span className="text-xs font-medium truncate">{tr.name}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 font-mono text-[10px]">
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold uppercase ${
                                tr.passed
                                  ? 'bg-emerald-500/20 text-emerald-200'
                                  : 'bg-red-500/20 text-red-200'
                              }`}
                            >
                              {tr.passed ? 'Passed' : 'Failed'}
                            </span>
                            <span className="opacity-75">{tr.durationMs}ms</span>
                          </div>
                        </div>

                        {(tr.input !== undefined ||
                          tr.expected !== undefined ||
                          tr.actual !== undefined) && (
                          <div className="grid gap-1 font-mono text-[11px] pl-7">
                            {tr.input !== undefined && (
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="text-slate-400">Input:</span>
                                <code className="text-cyan-200 break-all">{tr.input}</code>
                              </div>
                            )}
                            {tr.expected !== undefined && (
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="text-slate-400">Expected:</span>
                                <code className="text-emerald-200 break-all">{tr.expected}</code>
                              </div>
                            )}
                            {tr.actual !== undefined && (
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="text-slate-400">Your Output:</span>
                                <code
                                  className={`break-all ${
                                    tr.passed ? 'text-emerald-200' : 'text-red-200'
                                  }`}
                                >
                                  {tr.actual}
                                </code>
                              </div>
                            )}
                          </div>
                        )}

                        {tr.message && (!tr.passed || tr.actual === undefined) && (
                          <div
                            className={`pl-7 text-[11px] font-mono break-all ${
                              tr.passed ? 'text-emerald-200/80' : 'text-red-200/90'
                            }`}
                          >
                            {tr.message}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {visibleChecks.length > 0
                      ? visibleChecks.map((tc, idx) => (
                          <div
                            key={tc.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-white/8 bg-[#101624] text-slate-200"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-5 h-5 rounded bg-white/6 border border-white/10 flex items-center justify-center text-[10px] font-mono text-slate-400 shrink-0">
                                {idx + 1}
                              </span>
                              <span className="text-xs leading-snug">{tc.label}</span>
                            </div>
                            {(tc.input || tc.expectedOutput) && (
                              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                                {tc.input && (
                                  <span className="px-1.5 py-0.5 rounded bg-white/5 text-slate-300">
                                    IN <span className="text-cyan-300">{tc.input}</span>
                                  </span>
                                )}
                                {tc.expectedOutput && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-200">
                                    OUT <span>{tc.expectedOutput}</span>
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ))
                      : testCriteria.map((criterion, idx) => (
                          <div
                            key={idx}
                            className="flex items-center gap-3 px-3 py-2 rounded-lg border border-white/8 bg-[#101624] text-slate-200"
                          >
                            <span className="w-5 h-5 rounded bg-white/6 border border-white/10 flex items-center justify-center text-[10px] font-mono text-slate-400 shrink-0">
                              {idx + 1}
                            </span>
                            <span className="text-xs leading-snug">{criterion}</span>
                          </div>
                        ))}
                    {extraExamples.map((ex, idx) => (
                      <div
                        key={`ex-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-cyan-500/20 bg-cyan-500/4 font-mono text-[11px]"
                      >
                        <span className="text-slate-300">
                          IN <span className="text-cyan-300">{ex.input}</span>
                        </span>
                        <span className="text-emerald-200">OUT {ex.output}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : panelTab === 'result' && resultTabContent ? (
              <div>{resultTabContent}</div>
            ) : panelTab === 'todos' ? (
              todoItems.length === 0 ? (
                <div className="text-emerald-300/90 text-[11px] font-mono">
                  ✓ All TODO steps implemented — click ▶ Run or Submit to verify your solution.
                </div>
              ) : (
                todoItems.map((todo, idx) => (
                  <button
                    key={`${todo.line}-${idx}`}
                    type="button"
                    onClick={() => jumpToLine(todo.line)}
                    className="w-full text-left flex items-start gap-2 px-2.5 py-1.5 rounded-lg border border-amber-500/15 bg-amber-500/4 hover:bg-amber-500/9 text-amber-200 font-mono"
                  >
                    <span className="shrink-0 font-semibold text-amber-400">
                      ☐ Ln {todo.line}
                    </span>
                    <span className="leading-relaxed">{todo.text}</span>
                  </button>
                ))
              )
            ) : panelTab === 'problems' ? (
              diagnostics.length === 0 ? (
                <div className="text-emerald-300/90 text-[11px] font-mono">
                  ✓ No live syntax or static issues detected.
                </div>
              ) : (
                diagnostics.map((d, idx) => (
                  <button
                    key={`${d.line}-${idx}`}
                    type="button"
                    onClick={() => jumpToLine(d.line)}
                    className={`w-full text-left flex items-start gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/4 font-mono ${
                      d.severity === 'error' ? 'text-red-300' : 'text-amber-300'
                    }`}
                  >
                    <span className="shrink-0 font-semibold">
                      {d.severity === 'error' ? '✕' : '▲'} Ln {d.line}
                    </span>
                    <span className="leading-relaxed">{d.message}</span>
                  </button>
                ))
              )
            ) : runningCode ? (
              <div
                aria-live="polite"
                className="flex flex-wrap items-center justify-between gap-2 text-slate-300 text-[11px] font-mono"
              >
                <span>
                  $ {language === 'python' ? `python ${fileName}` : `node ${fileName}`} —{' '}
                  {executionPhaseDetail ||
                    (executionPhase === 'loading_runtime'
                      ? 'loading Python WebAssembly runtime...'
                      : executionPhase === 'installing_packages'
                        ? 'installing packages...'
                        : executionPhase === 'transpiling'
                          ? 'transpiling TypeScript...'
                          : 'executing...')}
                </span>
                {onCancelRun && (
                  <button
                    type="button"
                    onClick={onCancelRun}
                    className="px-2 py-0.5 rounded bg-red-600/80 hover:bg-red-500 text-white text-[10px]"
                  >
                    Cancel
                  </button>
                )}
              </div>
            ) : !terminalOutput ? (
              <div className="text-slate-500 text-[11px] font-mono space-y-1">
                <div>
                  Click <strong className="text-slate-300">▶ Run</strong> to run {fileName} against public examples and inspect stdout / stderr.
                </div>
                {runtimeBadge && (
                  <div className={runtimeBadge.supported ? 'text-slate-400' : 'text-amber-300'}>
                    Runtime: {runtimeBadge.label}
                    {runtimeBadge.reason ? ` — ${runtimeBadge.reason}` : ''}
                  </div>
                )}
              </div>
            ) : (
              <div aria-live="polite" data-testid="ide-console-output" className="space-y-2.5 font-mono">
                {(() => {
                  const isExecutedNoTests =
                    terminalOutput.status === 'executed_no_tests' &&
                    terminalOutput.executed !== false;
                  const effectivePassed =
                    terminalOutput.passed &&
                    terminalOutput.executed !== false &&
                    !isExecutedNoTests;
                  const isNonExecutedNotice = terminalOutput.executed === false;
                  const noticeText =
                    terminalOutput.unsupportedReason ??
                    terminalOutput.unavailableReason ??
                    terminalOutput.limitationNote;
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            $ {language === 'python' ? `python ${fileName}` : `node ${fileName}`}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              effectivePassed
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : isExecutedNoTests
                                  ? 'bg-cyan-500/15 text-cyan-200'
                                  : isNonExecutedNotice
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-red-500/15 text-red-300'
                            }`}
                          >
                            {effectivePassed
                              ? `passed (${terminalOutput.durationMs}ms)`
                              : isExecutedNoTests
                                ? `executed · no public tests (${terminalOutput.durationMs}ms)`
                                : isNonExecutedNotice
                                  ? `${terminalOutput.status} — not executed`
                                  : `${terminalOutput.status} (${terminalOutput.durationMs}ms)`}
                          </span>
                          {terminalOutput.runtimeName && (
                            <span className="px-1.5 py-0.5 rounded bg-white/5 text-slate-300 text-[10px]">
                              {terminalOutput.runtimeName}
                              {terminalOutput.runtimeVersion
                                ? ` v${terminalOutput.runtimeVersion}`
                                : ''}
                            </span>
                          )}
                        </div>
                        {terminalOutput.mode && (
                          <span
                            data-testid="ide-execution-mode-label"
                            className={`px-1.5 py-0.5 rounded text-[10px] border ${
                              terminalOutput.mode === 'browser_formative'
                                ? 'border-cyan-500/25 bg-cyan-500/10 text-cyan-200'
                                : 'border-indigo-500/25 bg-indigo-500/10 text-indigo-200'
                            }`}
                          >
                            {terminalOutput.mode === 'browser_formative'
                              ? 'Formative Browser Run · Submit for grading'
                              : 'Server Sandbox Run'}
                          </span>
                        )}
                      </div>

                      {noticeText && (
                        <div className="px-2.5 py-2 rounded border border-amber-500/25 bg-amber-500/8 text-amber-200 whitespace-pre-wrap text-[11px]">
                          {noticeText}
                        </div>
                      )}

                      {terminalOutput.compilationError && (
                        <div
                          data-testid="ide-compilation-error"
                          className="px-2.5 py-2 rounded border border-red-500/30 bg-red-500/8 space-y-1"
                        >
                          <div className="text-[10px] uppercase tracking-wider text-red-300 font-semibold">
                            Compilation / Syntax Error
                          </div>
                          <pre className="text-red-200 whitespace-pre-wrap overflow-x-auto text-[11px]">
                            {terminalOutput.compilationError}
                          </pre>
                        </div>
                      )}

                      {terminalOutput.runtimeError && (
                        <div
                          data-testid="ide-runtime-error"
                          className="px-2.5 py-2 rounded border border-red-500/30 bg-red-500/8 space-y-1"
                        >
                          <div className="text-[10px] uppercase tracking-wider text-red-300 font-semibold">
                            Runtime Error / Traceback
                          </div>
                          <pre className="text-red-200 whitespace-pre-wrap overflow-x-auto text-[11px]">
                            {terminalOutput.runtimeError}
                          </pre>
                        </div>
                      )}

                      {terminalOutput.testResults && terminalOutput.testResults.length > 0 && (
                        <div data-testid="ide-test-results" className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-400">
                            Public Checks ({terminalOutput.passedTests ?? 0}/
                            {terminalOutput.totalTests ?? terminalOutput.testResults.length}{' '}
                            passed)
                          </div>
                          <div className="space-y-1">
                            {terminalOutput.testResults.map((tr) => (
                              <div
                                key={tr.id}
                                className={`px-2.5 py-1.5 rounded border text-[11px] space-y-0.5 ${
                                  tr.passed
                                    ? 'border-emerald-500/25 bg-emerald-500/6 text-emerald-200'
                                    : 'border-red-500/25 bg-red-500/6 text-red-200'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold">
                                    {tr.passed ? '✓' : '✕'} {tr.name}
                                  </span>
                                  <span className="text-[10px] opacity-75">
                                    {tr.durationMs}ms
                                  </span>
                                </div>
                                {tr.expected !== undefined && (
                                  <div className="text-[10px] text-slate-300">
                                    Expected: {tr.expected}
                                    {tr.actual !== undefined ? ` · Actual: ${tr.actual}` : ''}
                                  </div>
                                )}
                                {tr.message && (
                                  <div className="text-[10px] text-slate-300">
                                    {tr.message}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {terminalOutput.stdout && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-slate-400">
                            stdout
                          </div>
                          <pre className="p-2 rounded bg-[#0c1018] border border-white/8 text-slate-200 whitespace-pre-wrap overflow-x-auto text-[11px]">
                            {terminalOutput.stdout}
                          </pre>
                        </div>
                      )}

                      {terminalOutput.stderr && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-red-300">
                            stderr
                          </div>
                          <pre className="p-2 rounded bg-[#160b0f] border border-red-500/20 text-red-300 whitespace-pre-wrap overflow-x-auto text-[11px]">
                            {terminalOutput.stderr}
                          </pre>
                        </div>
                      )}

                      {(effectivePassed || isExecutedNoTests) &&
                        !terminalOutput.stdout &&
                        !terminalOutput.stderr &&
                        !(terminalOutput.testResults && terminalOutput.testResults.length > 0) &&
                        !noticeText && (
                          <div className={effectivePassed ? 'text-emerald-300 text-[11px]' : 'text-cyan-200 text-[11px]'}>
                            {effectivePassed
                              ? '✓ Executed cleanly and passed public checks.'
                              : 'Executed cleanly with zero errors, but no runnable public assertions exist for this lesson — click Submit for server evaluation.'}
                          </div>
                        )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {/* IDE Status Bar */}
      <div className="px-3.5 py-1.5 border-t border-white/8 bg-[#0c1018] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
        <div className="flex items-center gap-3">
          <span className="text-slate-300">{fileName}</span>
          <span className="uppercase text-blue-400">{language}</span>
          <span>
            Ln {cursor.line}, Col {cursor.col}
          </span>
          {runtimeBadge && (
            <span className="hidden sm:inline text-slate-400">
              · {runtimeBadge.label}
            </span>
          )}
        </div>
        <div className="text-slate-500">
          Ctrl+Space: IntelliSense · Tab: indent · Ctrl+Enter: submit
        </div>
      </div>
    </div>
  );
};
