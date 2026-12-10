import type { LabLanguage } from '../../shared/types';

export interface GuidedStarterCodeInput {
  language: LabLanguage;
  title: string;
  prompt: string;
  instructions?: string[];
  subject?: string;
  lessonTitle?: string;
}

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

function extractFunctionName(text: string): string | null {
  const isReservedOrDunder = (name: string) =>
    /^__.*__$/.test(name) ||
    /^(str|int|float|bool|list|dict|true|false|null|none|main|init|self|async|await|json|http|yaml|env)$/i.test(
      name
    );
  const quoted = text.match(/['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/g) ?? [];
  for (const raw of quoted) {
    const clean = raw.slice(1, -1);
    if (/^[a-z_][a-zA-Z0-9_]{2,}$/.test(clean) && !isReservedOrDunder(clean)) {
      return clean;
    }
  }
  const fnMatch = text.match(
    /\b(?:function|method|def|handler|endpoint)\s+(?:named|called)?\s*['"`]?([a-z_][a-zA-Z0-9_]{2,})['"`]?/i
  );
  const candidate = fnMatch?.[1] ?? null;
  return candidate && !isReservedOrDunder(candidate) ? candidate : null;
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

function normalizeTodoSteps(
  instructions: string[] | undefined,
  fallbackPrompt: string
): string[] {
  const cleaned = (instructions ?? [])
    .map((s) => s.replace(/^Partial credit:\s*/i, '').trim())
    .filter(
      (s) =>
        s.length >= 6 &&
        !/^partial credit/i.test(s) &&
        !/^(?:no errors\b|throws? no error|compiles cleanly|runs without error|passes? all checks?)/i.test(
          s
        )
    )
    .slice(0, 4);

  if (cleaned.length >= 2) return cleaned;
  if (cleaned.length === 1) {
    return [
      cleaned[0],
      'Handle invalid inputs / edge cases cleanly and verify with the self-check below',
    ];
  }
  const shortPrompt =
    fallbackPrompt.length > 90
      ? `${fallbackPrompt.slice(0, 87).trim()}...`
      : fallbackPrompt.trim();
  return [
    shortPrompt || 'Implement the required logic for this lesson challenge',
    'Validate edge cases and verify expected output using the self-check runner',
  ];
}

function buildPythonScaffold(input: GuidedStarterCodeInput): string {
  const combined = `${input.lessonTitle ?? ''} ${input.title} ${input.prompt}`;
  const taskOnlyLower = combined.toLowerCase();
  const steps = normalizeTodoSteps(input.instructions, input.prompt);

  const isPydantic = /\b(pydantic|basemodel|validationerror|field\()\b/.test(taskOnlyLower);
  const isFastApi = /\b(fastapi|apirouter|@app\.|httpexception|depends)\b/.test(taskOnlyLower);
  const isAsync = /\b(asyncio|async def|await|coroutine|gather)\b/.test(taskOnlyLower);

  if (isPydantic) {
    const modelName = extractClassName(combined) ?? 'PayloadModel';
    const todoBlock = steps
      .map((step, i) => `    # TODO (Step ${i + 1}/${steps.length}): ${step}`)
      .join('\n');

    return [
      `"""${input.title}`,
      '',
      'Complete the TODO steps below, then click Run to execute the self-check.',
      '"""',
      'from typing import List, Optional',
      'from pydantic import BaseModel, Field, ValidationError',
      '',
      '',
      `class ${modelName}(BaseModel):`,
      todoBlock,
      '    pass',
      '',
      '',
      '# --- Quick Self-Check (click Run to test your code) ---',
      'if __name__ == "__main__":',
      '    # TODO: Update sample_payload to match your model fields and run to verify',
      '    sample_payload = {}',
      '    try:',
      `        model = ${modelName}(**sample_payload)`,
      '        print("Valid model:", model.model_dump())',
      '    except ValidationError as exc:',
      '        print("ValidationError raised as expected or missing fields:\\n", exc)',
    ].join('\n');
  }

  if (isFastApi) {
    const fnName = extractFunctionName(combined) ?? toSnakeCase(input.title);
    const todoBlock = steps
      .map((step, i) => `    # TODO (Step ${i + 1}/${steps.length}): ${step}`)
      .join('\n');

    return [
      `"""${input.title}`,
      '',
      'Complete the TODO steps below, then click Run to execute the self-check.',
      '"""',
      'from fastapi import FastAPI, HTTPException',
      'from pydantic import BaseModel, Field',
      '',
      'app = FastAPI()',
      '',
      '',
      '@app.get("/health")',
      `async def ${fnName}():`,
      todoBlock,
      '    raise NotImplementedError("Complete the TODO steps above")',
      '',
      '',
      'if __name__ == "__main__":',
      '    print("Registered routes:", [getattr(r, "path", str(r)) for r in app.routes])',
    ].join('\n');
  }

  const fnName = extractFunctionName(combined) ?? toSnakeCase(input.title);
  const todoBlock = steps
    .map((step, i) => `    # TODO (Step ${i + 1}/${steps.length}): ${step}`)
    .join('\n');

  if (isAsync) {
    return [
      `"""${input.title}`,
      '',
      'Complete the TODO steps below, then click Run to execute the self-check.',
      '"""',
      'import asyncio',
      'from typing import Any',
      '',
      '',
      `async def ${fnName}(data: Any) -> Any:`,
      todoBlock,
      '    raise NotImplementedError("Complete the TODO steps above")',
      '',
      '',
      'async def main() -> None:',
      `    result = await ${fnName}({})`,
      '    print("Result:", result)',
      '',
      '',
      'if __name__ == "__main__":',
      '    asyncio.run(main())',
    ].join('\n');
  }

  return [
    `"""${input.title}`,
    '',
    'Complete the TODO steps below, then click Run to execute the self-check.',
    '"""',
    'from typing import Any',
    '',
    '',
    `def ${fnName}(data: Any) -> Any:`,
    todoBlock,
    '    raise NotImplementedError("Complete the TODO steps above")',
    '',
    '',
    '# --- Quick Self-Check (click Run to test your code) ---',
    'if __name__ == "__main__":',
    `    print(${fnName}({}))`,
  ].join('\n');
}

function buildJsOrTsScaffold(input: GuidedStarterCodeInput): string {
  const isTs = input.language === 'typescript';
  const combined = `${input.subject ?? ''} ${input.lessonTitle ?? ''} ${input.title} ${input.prompt}`;
  const steps = normalizeTodoSteps(input.instructions, input.prompt);
  const className = extractClassName(combined);
  const fnName = extractFunctionName(combined) ?? toCamelCase(input.title);

  const todoBlock = steps
    .map((step, i) => `  // TODO (Step ${i + 1}/${steps.length}): ${step}`)
    .join('\n');

  if (isTs) {
    const ifaceName = className ?? 'ChallengeInput';
    return [
      `// ${input.title}`,
      '// Complete the TODO steps below, then click Run to execute the self-check.',
      '',
      `export interface ${ifaceName} {`,
      '  // TODO: Define the required input fields and types',
      '  [key: string]: unknown;',
      '}',
      '',
      `export function ${fnName}(input: ${ifaceName}): unknown {`,
      todoBlock,
      '  throw new Error("Complete the TODO steps above");',
      '}',
      '',
      '// --- Quick Self-Check (click Run to test your code) ---',
      `console.log(${fnName}({}));`,
    ].join('\n');
  }

  return [
    `// ${input.title}`,
    '// Complete the TODO steps below, then click Run to execute the self-check.',
    '',
    `function ${fnName}(input) {`,
    todoBlock,
    '  throw new Error("Complete the TODO steps above");',
    '}',
    '',
    '// --- Quick Self-Check (click Run to test your code) ---',
    `console.log(${fnName}({}));`,
    '',
    `module.exports = { ${fnName} };`,
  ].join('\n');
}

function buildGoScaffold(input: GuidedStarterCodeInput): string {
  const steps = normalizeTodoSteps(input.instructions, input.prompt);
  const todoBlock = steps
    .map((step, i) => `\t// TODO (Step ${i + 1}/${steps.length}): ${step}`)
    .join('\n');

  return [
    'package main',
    '',
    'import "fmt"',
    '',
    `// ${input.title}`,
    'func solve() error {',
    todoBlock,
    '\treturn fmt.Errorf("not implemented")',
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
  const steps = normalizeTodoSteps(input.instructions, input.prompt);
  const todoBlock = steps
    .map((step, i) => `        // TODO (Step ${i + 1}/${steps.length}): ${step}`)
    .join('\n');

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
 * Synthesizes Dometrain-style guided starter code with pre-written imports,
 * structure/signatures, numbered TODO comments, and a runnable self-check block
 * whenever a coding challenge lacks author-supplied starterCode.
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
