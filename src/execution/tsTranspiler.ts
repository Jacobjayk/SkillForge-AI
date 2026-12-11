import { transform } from 'sucrase';

export type TsTranspileResult =
  | { ok: true; jsCode: string }
  | { ok: false; error: string; line?: number; column?: number };

/**
 * Transpiles browser TypeScript (or ESM JavaScript) into CommonJS-wrapped JS
 * using Sucrase, surfacing compilation/syntax errors separately from runtime errors.
 */
export function transpileForBrowser(
  code: string,
  language: 'typescript' | 'javascript'
): TsTranspileResult {
  try {
    const out = transform(code, {
      transforms: language === 'typescript' ? ['typescript', 'imports'] : ['imports'],
      filePath: language === 'typescript' ? 'solution.ts' : 'solution.js',
    });
    return { ok: true, jsCode: out.code };
  } catch (err) {
    const e = err as { message?: string; loc?: { line?: number; column?: number } };
    return {
      ok: false,
      error: e?.message || 'Syntax or type compilation error.',
      ...(typeof e?.loc?.line === 'number' ? { line: e.loc.line } : {}),
      ...(typeof e?.loc?.column === 'number' ? { column: e.loc.column } : {}),
    };
  }
}
