import type { LabLanguage } from '../../shared/types';
import { splitStructuredCriteria } from '../../shared/challengeUtils';

export interface GuidedStarterCodeInput {
  language: LabLanguage;
  title: string;
  prompt: string;
  instructions?: string[];
  subject?: string;
  lessonTitle?: string;
  targetSignature?: string;
}

const RESERVED_OR_DUNDER = (name: string) =>
  /^__.*__$/.test(name) ||
  /^(str|int|float|bool|list|dict|tuple|set|true|false|null|none|main|init|self|cls|async|await|json|http|yaml|env|app|api|url|utc|iso|status|create|build|define|write|implement|endpoint|handler|route|return|that|using|with|from|into|over|under|when|where|which|while|after|before|aiohttp|httpx|requests|fastapi|pydantic|uvicorn|pytest|asyncio|openai|anthropic|qdrant|chroma|numpy|pandas|torch|venv|pip|curl|docker)$/i.test(
    name
  );

function extractBacktickOrQuotedSymbol(
  text: string,
  pattern: RegExp
): string | null {
  const quoted = text.match(/['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/g) ?? [];
  for (const raw of quoted) {
    const clean = raw.slice(1, -1);
    if (pattern.test(clean)) return clean;
  }
  return null;
}

function extractClassName(text: string): string | null {
  const fromQuoted = extractBacktickOrQuotedSymbol(
    text,
    /^[A-Z][A-Za-z0-9_]{2,}$/
  );
  if (fromQuoted) return fromQuoted;
  const namedMatch = text.match(
    /\b(?:class|model|schema|interface|struct|type)\s+(?:named|called)?\s*['"`]?([A-Z][A-Za-z0-9_]{2,})['"`]?/i
  );
  return namedMatch?.[1] ?? null;
}

function extractRouteSpec(text: string): { method: string; path: string } | null {
  const explicit = text.match(
    /\b(GET|POST|PUT|DELETE|PATCH)\s+['"`]?(\/[A-Za-z0-9_{}\-\/]*)['"`]?/i
  );
  if (explicit) {
    return {
      method: explicit[1].toLowerCase(),
      path: explicit[2] || '/',
    };
  }
  const pathOnly = text.match(/['"`](\/[A-Za-z0-9_{}\-\/]*)['"`]/);
  if (pathOnly) {
    return {
      method: /\bpost\b/i.test(text) ? 'post' : 'get',
      path: pathOnly[1] || '/',
    };
  }
  return null;
}

function deriveRouteFunctionName(path: string, method: string): string {
  const segments = path
    .split('/')
    .map((s) => s.replace(/[{}]/g, '').trim())
    .filter(Boolean);
  if (segments.length === 0) return method === 'get' ? 'read_root' : `${method}_root`;
  const last = segments[segments.length - 1]
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase();
  if (last && !RESERVED_OR_DUNDER(last)) return last;
  return `${method}_${last || 'endpoint'}`;
}

function extractFunctionName(text: string): string | null {
  const defCallMatch = text.match(
    /\b(?:def|func|function)\s+([a-z_][a-zA-Z0-9_]{2,})\s*\(/
  );
  if (defCallMatch?.[1] && !RESERVED_OR_DUNDER(defCallMatch[1])) {
    return defCallMatch[1];
  }
  const fnQuotedMatch = text.match(
    /\b(?:[Ff]unction|[Mm]ethod|[Hh]andler|[Ee]ndpoint|[Cc]oroutine)\s+(?:(?:named|called)\s+)?['"`]([a-z_][a-zA-Z0-9_]{2,})['"`]/
  );
  if (fnQuotedMatch?.[1] && !RESERVED_OR_DUNDER(fnQuotedMatch[1])) {
    return fnQuotedMatch[1];
  }
  const fnNamedMatch = text.match(
    /\b(?:[Ff]unction|[Mm]ethod|[Hh]andler|[Ee]ndpoint|[Cc]oroutine)\s+(?:named|called)\s+([a-z_][a-zA-Z0-9_]{2,})\b/
  );
  if (fnNamedMatch?.[1] && !RESERVED_OR_DUNDER(fnNamedMatch[1])) {
    return fnNamedMatch[1];
  }
  const quotedCall = text.match(/['"`]([a-z_][a-zA-Z0-9_]{2,})\s*\([^'"`]*\)['"`]/);
  if (quotedCall?.[1] && !RESERVED_OR_DUNDER(quotedCall[1])) {
    return quotedCall[1];
  }
  return null;
}

function toSnakeCase(raw: string): string {
  return (
    raw
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'solve_challenge'
  );
}

function toCamelCase(raw: string): string {
  const parts = raw
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'solveChallenge';
  return (
    parts[0].toLowerCase() +
    parts
      .slice(1, 4)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
      .join('')
  );
}

/**
 * Splits any multiline/inline bullet criteria into clean single-line TODO steps
 * without inventing generic edge-case filler steps.
 */
function normalizeTodoSteps(
  instructions: string[] | undefined,
  fallbackPrompt: string,
  fallbackTitle = ''
): string[] {
  const split = splitStructuredCriteria(instructions ?? [])
    .map((s) => s.replace(/^Partial credit:\s*/i, '').replace(/\s+/g, ' ').trim())
    .filter(
      (s) =>
        s.length >= 6 &&
        !/^partial credit/i.test(s) &&
        !/^(?:no errors\b|throws? no error|compiles cleanly|runs without error|passes? all checks?)/i.test(
          s
        ) &&
        !/solution meets all functional and validation requirements/i.test(s) &&
        !/^working verified output demonstrating\b/i.test(s) &&
        !/^correctly applies\b/i.test(s) &&
        !/^complete the deliverable so it satisfies\b/i.test(s)
    )
    .slice(0, 5);

  if (split.length >= 1) return split;

  const singleLinePrompt = fallbackPrompt
    .replace(/\bComplete the deliverable so it satisfies:[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const isGenericPrompt =
    !singleLinePrompt ||
    /^implement a focused solution applying\b/i.test(singleLinePrompt);
  if (!isGenericPrompt) {
    const shortPrompt =
      singleLinePrompt.length > 95
        ? `${singleLinePrompt.slice(0, 92).trim()}...`
        : singleLinePrompt;
    return [shortPrompt];
  }

  const subjectHint = fallbackTitle.replace(/^(?:Practice|Apply):\s*/i, '').trim();
  return [
    subjectHint
      ? `Implement the logic for "${subjectHint}" and return the expected result`
      : 'Implement the required logic and return the expected output',
  ];
}

function formatCommentTodos(
  steps: string[],
  indent: string,
  commentPrefix: '#' | '//'
): string {
  return steps
    .map((step, i) => {
      const cleanLine = step.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      return `${indent}${commentPrefix} TODO (Step ${i + 1}/${steps.length}): ${cleanLine}`;
    })
    .join('\n');
}

function buildPythonScaffold(input: GuidedStarterCodeInput): string {
  const combined = `${input.lessonTitle ?? ''} ${input.title} ${input.prompt}`;
  const taskOnlyLower = combined.toLowerCase();
  const criteriaLower = (input.instructions ?? []).join(' ').toLowerCase();
  const fullContextLower = `${taskOnlyLower} ${criteriaLower}`;
  const steps = normalizeTodoSteps(
    input.instructions,
    input.prompt,
    input.lessonTitle || input.title
  );
  const todoBlock = formatCommentTodos(steps, '    ', '#');

  const isPydantic = /\b(pydantic|basemodel|validationerror|field\()\b/.test(taskOnlyLower);
  const isFastApi = /\b(fastapi|apirouter|@app\.|route|endpoint|uvicorn)\b/.test(
    taskOnlyLower
  );
  const isAsync =
    /\b(asyncio|async def|async\b|await|coroutine|gather)\b/.test(fullContextLower);

  if (isPydantic && !isFastApi) {
    const modelName = extractClassName(combined) ?? 'PayloadModel';
    const needsField = /\bfield\b|\bbounds?\b|\bdefault\b|\bconstraint|\bge=|\ble=/.test(
      fullContextLower
    );
    const needsList = /\blist\b/.test(fullContextLower);
    const needsOptional = /\boptional\b/.test(fullContextLower);
    const typingImports = [
      ...(needsList ? ['List'] : []),
      ...(needsOptional ? ['Optional'] : []),
    ];
    const pydanticImports = [
      'BaseModel',
      ...(needsField ? ['Field'] : []),
      'ValidationError',
    ];

    return [
      ...(typingImports.length > 0
        ? [`from typing import ${typingImports.join(', ')}`]
        : []),
      `from pydantic import ${pydanticImports.join(', ')}`,
      '',
      '',
      `class ${modelName}(BaseModel):`,
      todoBlock,
      '    pass',
      '',
      '',
      'if __name__ == "__main__":',
      '    sample_payload = {}',
      '    try:',
      `        model = ${modelName}(**sample_payload)`,
      '        print("Valid model:", model.model_dump())',
      '    except ValidationError as exc:',
      '        print("ValidationError:", exc)',
    ].join('\n');
  }

  if (isFastApi) {
    const routeSpec = extractRouteSpec(combined) ?? {
      method: 'get',
      path: /\bhealth\b/i.test(combined) ? '/health' : '/items',
    };
    const explicitFn = extractFunctionName(combined);
    const fnName = explicitFn ?? deriveRouteFunctionName(routeSpec.path, routeSpec.method);

    // Import ONLY what this specific lesson task requires
    const fastapiImports = ['FastAPI'];
    if (/\bhttpexception\b|\b404\b|\b400\b|\bstatus_code\b/.test(fullContextLower)) {
      fastapiImports.push('HTTPException');
    }
    if (/\bdepends\b|\bdependency\b/.test(fullContextLower)) {
      fastapiImports.push('Depends');
    }
    const needsDatetime = /\b(timestamp|datetime|utc|iso\s*8601|isoformat)\b/.test(
      fullContextLower
    );
    const needsBaseModel = /\b(basemodel|pydantic|request body|request schema)\b/.test(
      fullContextLower
    );

    const imports: string[] = [];
    if (needsDatetime) {
      imports.push('from datetime import datetime, timezone');
    }
    imports.push(`from fastapi import ${fastapiImports.join(', ')}`);
    if (needsBaseModel) {
      imports.push('from pydantic import BaseModel');
    }

    const defKeyword = isAsync ? 'async def' : 'def';

    return [
      ...imports,
      '',
      'app = FastAPI()',
      '',
      '',
      `@app.${routeSpec.method}("${routeSpec.path}")`,
      `${defKeyword} ${fnName}():`,
      todoBlock,
      '    pass',
      '',
      '',
      'if __name__ == "__main__":',
      '    print("Registered routes:", [getattr(r, "path", str(r)) for r in app.routes])',
    ].join('\n');
  }

  const explicitSig = input.targetSignature?.trim();
  if (explicitSig && /^(?:async\s+)?def\s+[a-zA-Z_][a-zA-Z0-9_]*\s*\(/.test(explicitSig)) {
    const sigHeader = explicitSig.endsWith(':') ? explicitSig : `${explicitSig}:`;
    const isSigAsync = /^async\s+def\b/.test(sigHeader);
    const sigNameMatch = sigHeader.match(/(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    const sigFnName = sigNameMatch?.[1] ?? 'solve';
    if (isSigAsync) {
      return [
        'import asyncio',
        '',
        '',
        sigHeader,
        todoBlock,
        '    pass',
        '',
        '',
        `if __name__ == "__main__":`,
        `    print("${sigFnName} ready")`,
      ].join('\n');
    }
    return [
      sigHeader,
      todoBlock,
      '    pass',
      '',
      '',
      'if __name__ == "__main__":',
      `    print("${sigFnName} ready")`,
    ].join('\n');
  }

  const fnName = extractFunctionName(combined) ?? toSnakeCase(input.title);
  const needsSys = /\bsys\b|\bpython(?:\s+interpreter)?\s+version\b/.test(taskOnlyLower);
  const zeroArgFn = /\bpython_version\b|\bget_version\b/.test(fnName);
  const paramList = zeroArgFn ? '' : 'data';

  if (isAsync) {
    return [
      'import asyncio',
      ...(needsSys ? ['import sys'] : []),
      '',
      '',
      `async def ${fnName}(${paramList}):`,
      todoBlock,
      '    pass',
      '',
      '',
      'async def main():',
      `    result = await ${fnName}(${zeroArgFn ? '' : '{}'})`,
      '    print("Result:", result)',
      '',
      '',
      'if __name__ == "__main__":',
      '    asyncio.run(main())',
    ].join('\n');
  }

  return [
    ...(needsSys ? ['import sys', '', ''] : []),
    `def ${fnName}(${paramList}):`,
    todoBlock,
    '    pass',
    '',
    '',
    'if __name__ == "__main__":',
    `    print(${fnName}(${zeroArgFn ? '' : '{}'}))`,
  ].join('\n');
}

function buildJsOrTsScaffold(input: GuidedStarterCodeInput): string {
  const isTs = input.language === 'typescript';
  const combined = `${input.subject ?? ''} ${input.lessonTitle ?? ''} ${input.title} ${input.prompt}`;
  const steps = normalizeTodoSteps(
    input.instructions,
    input.prompt,
    input.lessonTitle || input.title
  );
  const className = extractClassName(combined);
  const fnName = extractFunctionName(combined) ?? toCamelCase(input.title);
  const todoBlock = formatCommentTodos(steps, '  ', '//');

  if (isTs) {
    const ifaceName = className ?? 'ChallengeInput';
    return [
      `// ${input.title}`,
      '',
      `export interface ${ifaceName} {`,
      '  // TODO: Define the required input fields and types',
      '  [key: string]: unknown;',
      '}',
      '',
      `export function ${fnName}(input: ${ifaceName}): unknown {`,
      todoBlock,
      '  return null;',
      '}',
      '',
      `console.log(${fnName}({}));`,
    ].join('\n');
  }

  return [
    `// ${input.title}`,
    '',
    `function ${fnName}(input) {`,
    todoBlock,
    '  return null;',
    '}',
    '',
    `console.log(${fnName}({}));`,
    '',
    `module.exports = { ${fnName} };`,
  ].join('\n');
}

function buildGoScaffold(input: GuidedStarterCodeInput): string {
  const steps = normalizeTodoSteps(
    input.instructions,
    input.prompt,
    input.lessonTitle || input.title
  );
  const todoBlock = formatCommentTodos(steps, '\t', '//');

  return [
    'package main',
    '',
    'import "fmt"',
    '',
    `// ${input.title}`,
    'func solve() error {',
    todoBlock,
    '\treturn nil',
    '}',
    '',
    'func main() {',
    '\tif err := solve(); err != nil {',
    '\t\tfmt.Println("Error:", err)',
    '\t}',
    '}',
  ].join('\n');
}

function buildCSharpScaffold(input: GuidedStarterCodeInput): string {
  const combined = `${input.title} ${input.prompt}`;
  const className = extractClassName(combined) ?? 'ChallengeSolution';
  const steps = normalizeTodoSteps(
    input.instructions,
    input.prompt,
    input.lessonTitle || input.title
  );
  const todoBlock = formatCommentTodos(steps, '        ', '//');

  return [
    'using System;',
    'using System.Collections.Generic;',
    '',
    `// ${input.title}`,
    `public class ${className}`,
    '{',
    '    public void Execute()',
    '    {',
    todoBlock,
    '        throw new NotImplementedException();',
    '    }',
    '}',
  ].join('\n');
}

/**
 * Synthesizes lesson-specific guided starter code with only necessary imports,
 * matching route/function signatures, single-line commented TODO steps,
 * and a runnable self-check block when author-supplied starterCode is missing.
 */
export function synthesizeGuidedStarterCode(
  input: GuidedStarterCodeInput
): string {
  switch (input.language) {
    case 'python':
      return buildPythonScaffold(input);
    case 'typescript':
    case 'javascript':
      return buildJsOrTsScaffold(input);
    case 'go':
      return buildGoScaffold(input);
    case 'csharp':
      return buildCSharpScaffold(input);
    default:
      return buildPythonScaffold(input);
  }
}
