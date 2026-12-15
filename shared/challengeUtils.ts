import type { LabLanguage } from './types';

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
