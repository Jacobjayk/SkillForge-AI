import {
  CHALLENGE_INTERACTION_TYPES,
  type ChallengeInteractionType,
  type InstructionalFormat,
  type LabLanguage,
  type PracticeExerciseFormat,
  type PracticeExerciseOption,
} from './types';

function unescapeCodeNewlines(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.includes('\n') && normalized.includes('\\n')) {
    return normalized
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '  ');
  }
  return normalized;
}

/**
 * Splits multiline criteria strings and inline bullet chains (such as
 * `"The code runs cleanly. - The timestamp matches ISO-8601. - Async route."`)
 * into individual clean criterion strings without breaking quoted strings or CLI flags.
 */
export function splitStructuredCriteria(rawItems: string[]): string[] {
  const splitInlineBulletsOutsideQuotes = (line: string): string[] => {
    const out: string[] = [];
    let start = 0;
    let quote: '"' | "'" | '`' | null = null;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const prev = i > 0 ? line[i - 1] : '';

      if (quote) {
        if (ch === quote && prev !== '\\') {
          quote = null;
        }
        continue;
      }

      if (ch === '"' || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === "'" && !/[A-Za-z0-9]/.test(prev)) {
        quote = ch;
        continue;
      }

      // Match sentence-ending punctuation (or colon/semicolon) followed by whitespace and bullet symbol
      if (
        (ch === '-' || ch === '*' || ch === '•') &&
        i >= 2 &&
        /\s/.test(line[i - 1]) &&
        /\s/.test(line[i + 1] ?? '')
      ) {
        // Look back across whitespace to find preceding non-space character
        let j = i - 1;
        while (j >= start && /\s/.test(line[j])) j--;
        const beforeSpace = j >= start ? line[j] : '';
        const atBulletChainStart = line.slice(start, j + 1).trimStart().startsWith('- ');
        if (
          beforeSpace === '.' ||
          beforeSpace === '!' ||
          beforeSpace === '?' ||
          beforeSpace === ';' ||
          beforeSpace === ':' ||
          atBulletChainStart
        ) {
          const segment = line.slice(start, i).trim();
          if (segment) out.push(segment);
          start = i + 1;
        }
      }
    }

    const tail = line.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  };

  const results: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'string') continue;
    const expanded = unescapeCodeNewlines(raw);
    const lines = expanded.split('\n');
    for (const rawLine of lines) {
      const pieces = splitInlineBulletsOutsideQuotes(rawLine);
      for (const piece of pieces) {
        const cleaned = piece
          .replace(/^(?:[-*•]+|\d+[.)])\s+/, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(cleaned);
      }
    }
  }

  return results;
}

const CODE_SIGNAL_RE =
  /(?:```|\b(?:from\s+[A-Za-z_][\w.]*\s+import|import\s+[A-Za-z_{]|async\s+def\s+|def\s+[a-zA-Z_]|class\s+[A-Z]|function\s+[a-zA-Z_]|export\s+(?:async\s+)?(?:function|class|interface|const)|const\s+[a-zA-Z_]\w*\s*=|let\s+[a-zA-Z_]\w*\s*=|public\s+(?:class|static|async)|package\s+main|func\s+[a-zA-Z_]|@[A-Za-z_][\w.]*\.(?:get|post|put|delete|patch)\s*\())/;

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\r?\n?([\s\S]*?)```$/);
  if (match) {
    return unescapeCodeNewlines(match[1]).trim();
  }
  return unescapeCodeNewlines(trimmed).trim();
}

function repairDanglingPrefix(prefix: string): string {
  let cleaned = prefix.replace(/\s+$/, '');
  if (!cleaned) return '';

  // Repair trailing hanging phrase like "Implement the '/health' route in the provided"
  if (/\b(?:in|using|from|within|of|with|to)\s+the\s+provided$/i.test(cleaned)) {
    cleaned = `${cleaned} starter code.`;
  } else if (/\bthe\s+provided$/i.test(cleaned)) {
    cleaned = `${cleaned} starter code.`;
  } else if (/\b(?:in|using|from|within)\s+the$/i.test(cleaned)) {
    cleaned = `${cleaned} starter code below.`;
  } else if (/[:\-–—]\s*$/.test(cleaned)) {
    cleaned = cleaned.replace(/[:\-–—]\s*$/, '.');
  }

  return cleaned.trim();
}

/**
 * Cleanly extracts inline/fenced starter code embedded in a prompt without
 * truncating prose mid-sentence or stripping legitimate prose mentions of
 * the words "Starter Code".
 */
export function extractStarterCodeAndCleanPrompt(
  prompt: string,
  existingStarterCode?: string
): { cleanPrompt: string; extractedStarterCode?: string } {
  const rawPrompt = (prompt ?? '').trim();
  if (!rawPrompt) {
    return {
      cleanPrompt: '',
      ...(existingStarterCode?.trim()
        ? { extractedStarterCode: unescapeCodeNewlines(existingStarterCode).trim() }
        : {}),
    };
  }

  let extractedCode: string | undefined;
  let cleanPrompt = rawPrompt;

  // 1. Check explicit fenced block optionally preceded by "Starter Code:"
  const fencedRegex =
    /(?:\*\*?\s*)?(?:Starter\s+Code\s*:?\s*(?:\*\*?\s*)?)?```[a-zA-Z0-9_-]*\s*\r?\n?([\s\S]*?)```/i;
  const fencedMatch = fencedRegex.exec(rawPrompt);
  if (fencedMatch) {
    const candidateCode = unescapeCodeNewlines(fencedMatch[1]).trim();
    if (candidateCode.length > 0 && (CODE_SIGNAL_RE.test(candidateCode) || fencedMatch[0].includes('```'))) {
      extractedCode = candidateCode;
      const before = rawPrompt.slice(0, fencedMatch.index);
      const after = rawPrompt.slice(fencedMatch.index + fencedMatch[0].length).trim();
      const repairedBefore = repairDanglingPrefix(before);
      cleanPrompt = [repairedBefore, after].filter(Boolean).join(' ').trim();
    }
  } else {
    // 2. Check inline "Starter Code:" label ONLY when followed by actual code tokens
    const labelRegex = /\b(?:\*\*)?Starter\s+Code(?:\*\*)?\s*:\s*/i;
    const labelMatch = labelRegex.exec(rawPrompt);
    if (labelMatch) {
      const remainder = rawPrompt.slice(labelMatch.index + labelMatch[0].length).trim();
      if (remainder && CODE_SIGNAL_RE.test(remainder)) {
        extractedCode = stripCodeFence(remainder);
        const before = rawPrompt.slice(0, labelMatch.index);
        cleanPrompt = repairDanglingPrefix(before) || rawPrompt;
      }
    }
  }

  const finalCode =
    existingStarterCode && existingStarterCode.trim().length > 0
      ? stripCodeFence(existingStarterCode)
      : extractedCode;

  return {
    cleanPrompt: cleanPrompt || rawPrompt,
    ...(finalCode ? { extractedStarterCode: finalCode } : {}),
  };
}

/**
 * Extracts comment lines marked with TODO so learners and UI checks can pinpoint editable spots.
 */
export function extractTodoLocations(code: string): string[] {
  if (!code) return [];
  return unescapeCodeNewlines(code)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /\bTODO\b/i.test(line))
    .slice(0, 12);
}

/**
 * Extracts a concise target signature (route + def, class, or function signature) from starter code.
 */
export function extractTargetSignatureFromCode(
  code: string,
  language?: LabLanguage | string
): string | undefined {
  if (!code || !code.trim()) return undefined;
  const lines = unescapeCodeNewlines(code).split('\n');
  const lang = (language ?? '').toLowerCase();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    // Python / FastAPI route + function
    if (!lang || lang === 'python') {
      if (line.startsWith('@') && i + 1 < lines.length) {
        const next = lines[i + 1].trim();
        if (/^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/.test(next)) {
          return `${line}\n${next.replace(/:\s*$/, '')}`;
        }
      }
      if (/^(?:async\s+)?def\s+(?!__main__\b)[A-Za-z_]\w*\s*\(/.test(line)) {
        return line.replace(/:\s*$/, '');
      }
      if (/^class\s+[A-Za-z_]\w*(?:\([^)]*\))?\s*:/.test(line)) {
        return line.replace(/:\s*$/, '');
      }
    }

    // JS/TS
    if (lang === 'typescript' || lang === 'javascript') {
      if (/^(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_]\w*\s*\(/.test(line)) {
        return line.replace(/\s*\{\s*$/, '');
      }
    }

    // Go / C#
    if (lang === 'go' && /^func\s+/.test(line)) {
      return line.replace(/\s*\{\s*$/, '');
    }
    if (
      lang === 'csharp' &&
      /^(?:public|private|internal|protected)\s+(?:static\s+)?(?:async\s+)?[A-Za-z_<>\[\]?]+\s+[A-Za-z_]\w*\s*\(/.test(
        line
      )
    ) {
      return line.replace(/\s*\{\s*$/, '');
    }
  }

  return undefined;
}

const DEFAULT_ENTRY_FILES: Record<LabLanguage, string> = {
  python: 'solution.py',
  javascript: 'solution.js',
  typescript: 'solution.ts',
  go: 'solution.go',
  csharp: 'Solution.cs',
};

const EXPECTED_EXTENSIONS: Record<LabLanguage, string> = {
  python: '.py',
  javascript: '.js',
  typescript: '.ts',
  go: '.go',
  csharp: '.cs',
};

const KNOWN_NON_LOCAL_PYTHON_MODULES = new Set([
  'fastapi',
  'pydantic',
  'pytest',
  'unittest',
  'json',
  'sys',
  'os',
  'math',
  're',
  'datetime',
  'typing',
  'asyncio',
  'starlette',
  'httpx',
  'uvicorn',
  'collections',
  'itertools',
  'functools',
  'time',
  'pathlib',
  'dataclasses',
  'enum',
  'abc',
  'inspect',
  'ast',
]);

/**
 * Validates and sanitizes an explicit challenge entry-point filename so it is a
 * plain workspace-local filename (never a path traversal, directory, or `__harness__.*`).
 */
export function sanitizeEntryFileName(
  raw: string | undefined,
  language: LabLanguage
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }
  if (/^__harness__/i.test(trimmed)) {
    return null;
  }
  const expectedExt = EXPECTED_EXTENSIONS[language];
  if (!/^[a-zA-Z_][a-zA-Z0-9_.-]*\.(py|js|ts|go|cs)$/i.test(trimmed)) {
    return null;
  }
  if (!trimmed.toLowerCase().endsWith(expectedExt)) {
    return null;
  }
  return trimmed;
}

/**
 * Resolves the canonical entry-point filename for a coding challenge
 * (e.g. `main.py` when declared by targetSignature/prompt/checks, else `solution.py`).
 */
export function resolveChallengeEntryFileName(params: {
  language: LabLanguage;
  entryFileName?: string;
  targetSignature?: string;
  prompt?: string;
  visibleChecks?: Array<{ input?: string }>;
  publicExamples?: Array<{ input?: string }>;
}): string {
  const explicit = sanitizeEntryFileName(params.entryFileName, params.language);
  if (explicit) return explicit;

  const expectedExt = EXPECTED_EXTENSIONS[params.language];
  const escapedExt = expectedExt.replace('.', '\\.');
  const fileMentionRe = new RegExp(
    `\\b([a-zA-Z_][a-zA-Z0-9_-]*${escapedExt})\\b`,
    'g'
  );

  for (const source of [params.targetSignature, params.prompt]) {
    if (!source) continue;
    const matches = Array.from(source.matchAll(fileMentionRe));
    for (const m of matches) {
      const candidate = sanitizeEntryFileName(m[1], params.language);
      if (candidate && !/^test_/i.test(candidate)) {
        return candidate;
      }
    }
  }

  if (params.language === 'python') {
    const checkInputs = [
      ...(params.visibleChecks ?? []).map((c) => c.input ?? ''),
      ...(params.publicExamples ?? []).map((e) => e.input ?? ''),
    ];
    for (const rawInput of checkInputs) {
      const matches = Array.from(
        rawInput.matchAll(/(?:^|[;\n])\s*(?:import|from)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/g)
      );
      for (const m of matches) {
        const mod = m[1];
        if (KNOWN_NON_LOCAL_PYTHON_MODULES.has(mod) || /^test_/i.test(mod)) {
          continue;
        }
        const candidate = sanitizeEntryFileName(`${mod}.py`, 'python');
        if (candidate) return candidate;
      }
    }
  }

  return DEFAULT_ENTRY_FILES[params.language];
}

const VALID_INTERACTION_TYPE_SET = new Set<string>(CHALLENGE_INTERACTION_TYPES);

/**
 * Normalizes loose/alias strings from AI output or legacy records into an
 * explicit ChallengeInteractionType, or returns undefined if unrecognized.
 */
export function parseChallengeInteractionType(
  raw?: string | null
): ChallengeInteractionType | undefined {
  const key = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return undefined;
  if (VALID_INTERACTION_TYPE_SET.has(key)) {
    return key as ChallengeInteractionType;
  }
  switch (key) {
    case 'code':
    case 'code_writing':
    case 'coding':
    case 'ide':
      return 'code_editor';
    case 'debug':
    case 'bug_fix':
    case 'bugfix':
      return 'debugging';
    case 'mcq':
    case 'single_choice':
    case 'radio':
      return 'multiple_choice';
    case 'multi_select':
    case 'checkbox':
    case 'checkboxes':
      return 'multiple_select';
    case 'fill_in_blank':
    case 'fill_in':
    case 'fill_in_the_blank':
    case 'cloze':
      return 'fill_in_blank';
    case 'concept_check':
    case 'concept_quiz':
    case 'mcq_and_fill_in':
      return 'concept_check';
    case 'short_written':
    case 'short_answer':
    case 'concise_text':
      return 'short_text';
    case 'numeric':
    case 'number':
    case 'calculation':
      return 'numerical';
    case 'terminal':
    case 'cli':
    case 'cli_command':
    case 'shell_command':
    case 'bash_command':
      return 'terminal_command';
    case 'ordering':
    case 'order':
    case 'step_ordering':
    case 'arrange_steps':
      return 'sequence';
    case 'case_study':
    case 'error_identification':
    case 'architecture_decision':
      return 'scenario';
    case 'practical_task':
    case 'configuration_analysis':
    case 'extended_written':
    case 'mathematical_derivation':
    case 'structured_analysis':
      return 'structured_response';
    default:
      return undefined;
  }
}

/**
 * Maps an explicit ChallengeInteractionType to its corresponding PracticeExerciseFormat
 * used by the Adaptive Practice session, evaluator, and evidence engine.
 */
export function interactionTypeToPracticeFormat(
  interactionType: ChallengeInteractionType
): PracticeExerciseFormat {
  switch (interactionType) {
    case 'code_editor':
      return 'code_writing';
    case 'debugging':
      return 'debugging';
    case 'multiple_choice':
      return 'multiple_choice';
    case 'multiple_select':
      return 'multiple_select';
    case 'fill_in_blank':
      return 'fill_in_blank';
    case 'concept_check':
      return 'concept_check';
    case 'short_text':
      return 'short_written';
    case 'numerical':
      return 'numerical';
    case 'terminal_command':
      return 'terminal_command';
    case 'sequence':
      return 'sequence';
    case 'scenario':
      return 'scenario';
    case 'structured_response':
      return 'practical_task';
  }
}

/**
 * Resolves the explicit ChallengeInteractionType for any Exercise or PracticeExercise,
 * honoring an explicit `interactionType` first and falling back cleanly to format/fields.
 */
export function resolveChallengeInteractionType(input: {
  interactionType?: ChallengeInteractionType | string | null;
  format?: PracticeExerciseFormat | string | null;
  responseFormat?: PracticeExerciseFormat | string | null;
  options?: ReadonlyArray<PracticeExerciseOption>;
  correctOptionIds?: ReadonlyArray<string>;
  blanks?: ReadonlyArray<{ id: string }>;
  conceptQuestions?: ReadonlyArray<{ id: string }>;
  expectedNumericValue?: number;
  acceptedCommands?: ReadonlyArray<string>;
  sequenceItems?: ReadonlyArray<PracticeExerciseOption>;
  starterCode?: string;
  type?: 'guided' | 'independent' | 'debugging' | 'design';
}): ChallengeInteractionType {
  const direct = parseChallengeInteractionType(input.interactionType);
  if (direct) return direct;

  if (input.conceptQuestions && input.conceptQuestions.length > 0) {
    return 'concept_check';
  }
  if (input.blanks && input.blanks.length > 0) {
    return 'fill_in_blank';
  }
  if (input.sequenceItems && input.sequenceItems.length >= 2) {
    return 'sequence';
  }
  if (input.acceptedCommands && input.acceptedCommands.length >= 1) {
    return 'terminal_command';
  }
  if (input.options && input.options.length >= 2) {
    const fromFmt = parseChallengeInteractionType(input.format ?? input.responseFormat);
    if (fromFmt === 'multiple_select') return 'multiple_select';
    if (input.correctOptionIds && input.correctOptionIds.length > 1) {
      return 'multiple_select';
    }
    return 'multiple_choice';
  }
  if (typeof input.expectedNumericValue === 'number' && Number.isFinite(input.expectedNumericValue)) {
    return 'numerical';
  }

  const fromFormat = parseChallengeInteractionType(
    input.format ?? input.responseFormat
  );
  if (fromFormat) return fromFormat;

  if (input.type === 'debugging' && input.starterCode?.trim()) {
    return 'debugging';
  }
  if (input.starterCode?.trim()) {
    return 'code_editor';
  }
  if (input.type === 'design') {
    return 'scenario';
  }
  return 'structured_response';
}

export interface LessonObjectiveChallengeProfile {
  category:
    | 'environment_and_cli'
    | 'conceptual_or_protocol'
    | 'quantitative_calculation'
    | 'workflow_sequence'
    | 'non_programming_analysis'
    | 'code_debugging'
    | 'code_implementation';
  recommendedInteractionType: ChallengeInteractionType;
  allowedInteractionTypes: ChallengeInteractionType[];
  forbidCodeEditor: boolean;
  forbidTerminalSimulator: boolean;
  rationale: string;
}

/**
 * Classifies a lesson's actual learning objective to determine the pedagogically
 * appropriate ChallengeInteractionType (and forbid inappropriate formats such as
 * forcing a Python IDE / Pyodide function stub onto a virtualenv or CLI lesson,
 * or using a terminal simulator for writing application code).
 */
export function classifyLessonObjectiveForChallenge(params: {
  subject: string;
  lessonTitle: string;
  lessonFormat?: InstructionalFormat;
  objectives?: string[];
  exampleLanguages?: string[];
  nonProgramming?: boolean;
}): LessonObjectiveChallengeProfile {
  const titleLower = (params.lessonTitle ?? '').trim().toLowerCase();
  const objLower = (params.objectives ?? []).join(' ').toLowerCase();
  const combined = `${titleLower} ${objLower}`;
  const exLangs = (params.exampleLanguages ?? []).map((l) => l.trim().toLowerCase());
  const allExamplesAreShellOrConfig =
    exLangs.length > 0 &&
    exLangs.every((l) =>
      ['bash', 'sh', 'shell', 'zsh', 'powershell', 'cmd', 'console', 'terminal', 'yaml', 'yml', 'toml', 'ini', 'dockerfile', 'text'].includes(l)
    );

  // 1. Non-programming disciplines
  if (params.nonProgramming) {
    if (
      /\b(calculate|compute|estimate\s+(?:cost|capacity|latency|throughput|tokens?)|formula|equation|probability|ratio|percentage|budget|sizing)\b/.test(
        combined
      )
    ) {
      return {
        category: 'quantitative_calculation',
        recommendedInteractionType: 'numerical',
        allowedInteractionTypes: [
          'numerical',
          'concept_check',
          'multiple_choice',
          'multiple_select',
          'fill_in_blank',
          'short_text',
          'structured_response',
        ],
        forbidCodeEditor: true,
        forbidTerminalSimulator: true,
        rationale:
          'Non-programming quantitative objective requires numerical calculation or structured analytical assessment, never a code IDE.',
      };
    }
    if (
      /\b(order\s+of|sequence\s+of|lifecycle\s+stages|arrange|pipeline\s+order|step-by-step\s+order|phases\s+of)\b/.test(
        combined
      )
    ) {
      return {
        category: 'workflow_sequence',
        recommendedInteractionType: 'sequence',
        allowedInteractionTypes: [
          'sequence',
          'concept_check',
          'multiple_choice',
          'multiple_select',
          'fill_in_blank',
          'scenario',
          'structured_response',
        ],
        forbidCodeEditor: true,
        forbidTerminalSimulator: true,
        rationale:
          'Process/ordering objective in a non-programming subject maps to sequence ordering or scenario selection.',
      };
    }
    if (
      params.lessonFormat === 'conceptual_and_mathematical' ||
      /\b(define|distinguish|identify|compare|classify|what\s+is|difference\s+between)\b/.test(
        titleLower
      )
    ) {
      return {
        category: 'non_programming_analysis',
        recommendedInteractionType: 'concept_check',
        allowedInteractionTypes: [
          'concept_check',
          'multiple_choice',
          'multiple_select',
          'fill_in_blank',
          'short_text',
          'scenario',
          'numerical',
          'sequence',
          'structured_response',
        ],
        forbidCodeEditor: true,
        forbidTerminalSimulator: true,
        rationale:
          'Conceptual non-programming objective should test all lesson concepts using multi-question MCQ and/or fill-in-the-blank checks.',
      };
    }
    return {
      category: 'non_programming_analysis',
      recommendedInteractionType: 'concept_check',
      allowedInteractionTypes: [
        'concept_check',
        'multiple_choice',
        'multiple_select',
        'fill_in_blank',
        'scenario',
        'structured_response',
        'short_text',
        'sequence',
        'numerical',
      ],
      forbidCodeEditor: true,
      forbidTerminalSimulator: true,
      rationale:
        'Non-programming lesson should assess understanding of every concept with multi-question MCQ and/or fill-in-the-blank checks (or scenario analysis).',
    };
  }

  // Detect genuine application-code authoring signals
  const explicitAppCodeSignal =
    /\b(write\s+(?:a\s+|an\s+)?(?:python|async|sync|js|ts|javascript|typescript|go|c#)?\s*(?:function|class|method|coroutine|generator|validator|decorator|middleware|endpoint|route|handler|model|schema|test)|implement\s+(?:a\s+|an\s+|the\s+)?(?!venv|virtual\s+env)(?:[a-z0-9_]+\s+){0,3}(?:function|class|method|endpoint|route|handler|model|schema|client|retry|backoff|parser|fetcher|pipeline|middleware|dependency)|define\s+(?:a\s+|an\s+|the\s+)?(?:get|post|put|delete|patch|pydantic|basemodel|dataclass|route|endpoint|class|function|model|schema)|pydantic\s+basemodel|basemodel|@app\.(?:get|post|put|delete|patch)|asyncio\.gather|async\s+def|streamingresponse|field_validator|model_validator|depends\(|httpexception)\b/i.test(
      combined
    );

  // 2. Environment setup, virtualenv, package installation, CLI tools & shell operations
  const envOrCliSignal =
    /\b(venv|virtualenv|virtual\s+environment|\.venv|activate\b|pyenv|conda|poetry\s+(?:init|install|add|env)|pipenv|uv\s+(?:venv|pip|init|add)|pypi|pip\s+(?:install|list|freeze)|npm\s+(?:init|install)|pnpm\s+(?:add|install)|nvm\b|install\s+(?:python|git|node|docker|fastapi|uvicorn|packages|dependencies|vscode|vs\s*code|cli|sdk)|configure\s+(?:python\s+)?environment|git\s+(?:init|clone|add|commit|branch|push|rebase|merge)|curl\b|httpie\b|docker\s+(?:build|run|compose|ps|exec)|kubectl\b|terraform\s+(?:init|plan|apply)|auth\s+login|start(?:ing)?\s+(?:the\s+)?(?:dev\s+)?server\s+with\s+uvicorn|run(?:ning)?\s+(?:the\s+app\s+)?with\s+uvicorn)\b/i.test(
      combined
    );

  if ((envOrCliSignal && !explicitAppCodeSignal) || (allExamplesAreShellOrConfig && !explicitAppCodeSignal)) {
    const prefersTerminal =
      /\b(curl\b|httpie\b|git\s+(?:init|add|commit|branch|status)|docker\s+(?:build|run|cli|command|container)|build,\s*tag,\s*and\s*run\s+a\s+docker|kubectl\b|run\s+with\s+uvicorn|test\s+(?:via|with)\s+curl|via\s+cli\b|command-line\s+operations?)\b/i.test(
        titleLower
      );
    return {
      category: 'environment_and_cli',
      recommendedInteractionType: prefersTerminal ? 'terminal_command' : 'concept_check',
      allowedInteractionTypes: [
        'concept_check',
        'multiple_choice',
        'multiple_select',
        'fill_in_blank',
        'terminal_command',
        'sequence',
        'short_text',
      ],
      forbidCodeEditor: true,
      forbidTerminalSimulator: false,
      rationale:
        'Virtual environment, package manager, or shell/CLI command lessons cannot run inside a Python/Pyodide code editor and must use multi-question MCQ/fill-in concept checks, simulated terminal_command, or step sequence.',
    };
  }

  // 3. Quantitative / token-cost / capacity / latency math lessons
  if (
    !explicitAppCodeSignal &&
    /\b(calculate\s+(?:token|cost|latency|throughput|memory|vram)|estimate\s+(?:token|vram|cost|capacity)|big-o\s+complexity|sla\s+math)\b/i.test(
      combined
    )
  ) {
    return {
      category: 'quantitative_calculation',
      recommendedInteractionType: 'numerical',
      allowedInteractionTypes: [
        'numerical',
        'multiple_choice',
        'scenario',
        'code_editor',
      ],
      forbidCodeEditor: false,
      forbidTerminalSimulator: true,
      rationale:
        'Quantitative engineering calculation maps naturally to numerical tolerance verification or scenario/code.',
    };
  }

  // 4. Conceptual / HTTP / architectural / protocol lessons in tech courses
  const conceptualSignal =
    !explicitAppCodeSignal &&
    (params.lessonFormat === 'conceptual_and_mathematical' ||
      params.lessonFormat === 'architecture_and_design' ||
      /\b(http\s+(?:concepts|methods|verbs|status\s+codes|headers|lifecycle|protocol)|rest\s+(?:principles|constraints|architecture)|asgi\s+vs\.?\s+wsgi|sync\s+vs\.?\s+async\s+(?:concepts|architecture|overview)|when\s+to\s+use|trade-?offs?\s+between|understanding\s+|overview\s+of|how\s+http\s+works|anatomy\s+of\s+an?\s+http|cap\s+theorem|idempotency\s+concepts)\b/i.test(
        combined
      ));

  if (conceptualSignal) {
    return {
      category: 'conceptual_or_protocol',
      recommendedInteractionType: 'concept_check',
      allowedInteractionTypes: [
        'concept_check',
        'multiple_choice',
        'multiple_select',
        'fill_in_blank',
        'scenario',
        'short_text',
        'sequence',
        'structured_response',
      ],
      forbidCodeEditor: true,
      forbidTerminalSimulator: true,
      rationale:
        'Conceptual/protocol/architecture objective should assess every taught concept using multi-question MCQ and/or fill-in-the-blank checks rather than forcing boilerplate code.',
    };
  }

  // 5. Debugging lessons
  if (
    /\b(debug|diagnose|fix\s+(?:broken|buggy|failing|misordered|blocking|captive)|troubleshoot\s+bug|race\s+condition\s+bug)\b/i.test(
      titleLower
    )
  ) {
    return {
      category: 'code_debugging',
      recommendedInteractionType: 'debugging',
      allowedInteractionTypes: ['debugging', 'code_editor', 'scenario'],
      forbidCodeEditor: false,
      forbidTerminalSimulator: true,
      rationale:
        'Debugging objective requires inspecting and fixing faulty code (never a terminal simulator).',
    };
  }

  // 6. Default programming implementation & validation lessons
  return {
    category: 'code_implementation',
    recommendedInteractionType: 'code_editor',
    allowedInteractionTypes: [
      'code_editor',
      'debugging',
      'multiple_choice',
      'scenario',
      'structured_response',
    ],
    forbidCodeEditor: false,
    forbidTerminalSimulator: true,
    rationale:
      'Hands-on software implementation objective requires writing and testing real code in code_editor (never a terminal simulator).',
  };
}

/**
 * Deterministically shuffles sequence items using a stable string seed so public
 * payloads never trivially expose the private answer-key order [0..N-1], while
 * remaining stable across re-renders and page refreshes.
 */
export function presentPublicSequenceItems(
  items: ReadonlyArray<PracticeExerciseOption>,
  correctIds?: ReadonlyArray<string>,
  seed = 'skillforge-seq'
): PracticeExerciseOption[] {
  const copy = items.map((it) => ({ id: it.id, label: it.label }));
  if (copy.length <= 1) return copy;

  const matchesAnswerOrder =
    correctIds &&
    correctIds.length === copy.length &&
    copy.every((item, idx) => item.id === correctIds[idx]);

  if (!matchesAnswerOrder) {
    return copy;
  }

  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = copy.length - 1; i > 0; i--) {
    hash ^= i + 1;
    hash = Math.imul(hash, 16777619);
    const j = Math.abs(hash) % (i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  // Guarantee we actually changed the order when length >= 2
  if (copy.every((item, idx) => item.id === correctIds[idx])) {
    const first = copy.shift()!;
    copy.push(first);
  }
  return copy;
}
