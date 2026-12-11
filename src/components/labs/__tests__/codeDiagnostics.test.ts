import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCodeDiagnostics } from '../CodeIdeEditor';

test('analyzeCodeDiagnostics ignores valid Python triple-quoted docstrings without false string errors', () => {
  const pythonWithDocstring = [
    '"""Practice: Configure FastAPI Pydantic validation',
    '',
    'Complete the TODO steps below, then click Run to verify your output.',
    '"""',
    'from pydantic import BaseModel, Field',
    '',
    'class Item(BaseModel):',
    '    name: str',
    '    count: int = Field(ge=1, le=10)',
  ].join('\n');

  const diags = analyzeCodeDiagnostics(pythonWithDocstring, 'python');
  assert.deepEqual(diags, []);
});

test('analyzeCodeDiagnostics ignores single-quote docstrings and reports genuinely unclosed triple quotes once', () => {
  const validSingleTriple = [
    "'''Module docstring",
    'Line two with [unparsed] text and "quoted" hint',
    "'''",
    'def greet(name: str) -> str:',
    '    return f"Hello {name}"',
  ].join('\n');
  assert.deepEqual(analyzeCodeDiagnostics(validSingleTriple, 'python'), []);

  const unclosedTriple = ['"""Missing closing delimiter', 'def ok():', '    pass'].join('\n');
  const diags = analyzeCodeDiagnostics(unclosedTriple, 'python');
  assert.equal(diags.length, 1);
  assert.equal(diags[0].line, 1);
  assert.match(diags[0].message, /Unclosed multiline string/);
});

test('analyzeCodeDiagnostics handles JS/TS block comments and multiline template literals accurately', () => {
  const tsCode = [
    '/*',
    ' * Multiline "comment" should not trigger unclosed quote errors',
    ' */',
    'export function formatGreeting(name: string): string {',
    '  return `Hello,',
    '    ${name}!`;',
    '}',
  ].join('\n');
  assert.deepEqual(analyzeCodeDiagnostics(tsCode, 'typescript'), []);

  const brokenTs = 'export function broken(x: number { return x; }';
  const brokenDiags = analyzeCodeDiagnostics(brokenTs, 'typescript');
  assert.equal(brokenDiags.some((d) => d.severity === 'error'), true);
});
