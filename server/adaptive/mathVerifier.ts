/**
 * Safe deterministic mathematical expression evaluator and numerical challenge
 * answer-key verifier.
 *
 * Security guarantee:
 * - Zero use of `eval`, `new Function`, or arbitrary model-code execution.
 * - Pure recursive-descent tokenizer + parser + evaluator over an explicit
 *   allowlist of numeric literals, arithmetic operators, math constants, and
 *   pure mathematical functions with strict length, token, and depth bounds.
 */

export type MathEvalStatus =
  | 'ok'
  | 'empty'
  | 'division_by_zero'
  | 'non_finite'
  | 'unsupported_expression'
  | 'requires_review'
  | 'syntax_error';

export interface MathEvaluationResult {
  ok: boolean;
  status: MathEvalStatus;
  value?: number;
  error?: string;
  requiresHumanReview?: boolean;
}

export type NumericalVerificationStatus =
  | 'verified'
  | 'missing_expression'
  | 'answer_mismatch'
  | 'division_by_zero'
  | 'unit_or_rounding_mismatch'
  | 'unsupported_expression'
  | 'requires_review'
  | 'invalid_parameters';

export interface NumericalVerificationResult {
  verified: boolean;
  status: NumericalVerificationStatus;
  computedValue?: number;
  expectedRoundedValue?: number;
  delta?: number;
  requiresHumanReview: boolean;
  errors: string[];
}

const MAX_EXPRESSION_LENGTH = 500;
const MAX_TOKENS = 256;
const MAX_RECURSION_DEPTH = 40;
const FLOAT_EPSILON = 1e-9;

type TokenType =
  | 'number'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'percent'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

const SYMBOLIC_OR_COMPLEX_RE =
  /\b(integral|integrate|derivative|differentiate|d\/dx|lim(?:it)?|matrix|determinant|eigenvalue|eigenvector|ode|pde|laplace|fourier|summation|sigma|solve\s+for|symbolic)\b|∫|∑|∂|∞/i;

const ALLOWED_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

function safeFactorial(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 170) {
    throw new MathEvalFailure(
      'unsupported_expression',
      `factorial(${n}) requires an integer between 0 and 170.`
    );
  }
  let acc = 1;
  for (let i = 2; i <= n; i++) acc *= i;
  return acc;
}

function safeComb(n: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n || n > 170) {
    throw new MathEvalFailure(
      'unsupported_expression',
      `comb(${n}, ${k}) requires integers with 0 <= k <= n <= 170.`
    );
  }
  const r = Math.min(k, n - k);
  let res = 1;
  for (let i = 1; i <= r; i++) {
    res = (res * (n - r + i)) / i;
  }
  return res;
}

function safePerm(n: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n || n > 170) {
    throw new MathEvalFailure(
      'unsupported_expression',
      `perm(${n}, ${k}) requires integers with 0 <= k <= n <= 170.`
    );
  }
  let res = 1;
  for (let i = 0; i < k; i++) {
    res *= n - i;
  }
  return res;
}

class MathEvalFailure extends Error {
  readonly status: MathEvalStatus;
  readonly requiresHumanReview: boolean;

  constructor(
    status: MathEvalStatus,
    message: string,
    requiresHumanReview = false
  ) {
    super(message);
    this.status = status;
    this.requiresHumanReview = requiresHumanReview;
  }
}

const ALLOWED_FUNCTIONS: Record<string, (args: number[]) => number> = {
  abs: (a) => {
    assertArity('abs', a, 1, 1);
    return Math.abs(a[0]);
  },
  sqrt: (a) => {
    assertArity('sqrt', a, 1, 1);
    if (a[0] < 0) {
      throw new MathEvalFailure('non_finite', 'sqrt of a negative number is not real.');
    }
    return Math.sqrt(a[0]);
  },
  cbrt: (a) => {
    assertArity('cbrt', a, 1, 1);
    return Math.cbrt(a[0]);
  },
  pow: (a) => {
    assertArity('pow', a, 2, 2);
    return Math.pow(a[0], a[1]);
  },
  exp: (a) => {
    assertArity('exp', a, 1, 1);
    return Math.exp(a[0]);
  },
  ln: (a) => {
    assertArity('ln', a, 1, 1);
    if (a[0] <= 0) {
      throw new MathEvalFailure('non_finite', 'ln requires a strictly positive argument.');
    }
    return Math.log(a[0]);
  },
  log: (a) => {
    assertArity('log', a, 1, 2);
    if (a[0] <= 0) {
      throw new MathEvalFailure('non_finite', 'log requires a strictly positive argument.');
    }
    if (a.length === 2) {
      if (a[1] <= 0 || a[1] === 1) {
        throw new MathEvalFailure('non_finite', 'log base must be positive and not equal to 1.');
      }
      return Math.log(a[0]) / Math.log(a[1]);
    }
    return Math.log(a[0]);
  },
  log10: (a) => {
    assertArity('log10', a, 1, 1);
    if (a[0] <= 0) {
      throw new MathEvalFailure('non_finite', 'log10 requires a strictly positive argument.');
    }
    return Math.log10(a[0]);
  },
  log2: (a) => {
    assertArity('log2', a, 1, 1);
    if (a[0] <= 0) {
      throw new MathEvalFailure('non_finite', 'log2 requires a strictly positive argument.');
    }
    return Math.log2(a[0]);
  },
  sin: (a) => {
    assertArity('sin', a, 1, 1);
    return Math.sin(a[0]);
  },
  cos: (a) => {
    assertArity('cos', a, 1, 1);
    return Math.cos(a[0]);
  },
  tan: (a) => {
    assertArity('tan', a, 1, 1);
    return Math.tan(a[0]);
  },
  asin: (a) => {
    assertArity('asin', a, 1, 1);
    return Math.asin(a[0]);
  },
  acos: (a) => {
    assertArity('acos', a, 1, 1);
    return Math.acos(a[0]);
  },
  atan: (a) => {
    assertArity('atan', a, 1, 1);
    return Math.atan(a[0]);
  },
  floor: (a) => {
    assertArity('floor', a, 1, 1);
    return Math.floor(a[0]);
  },
  ceil: (a) => {
    assertArity('ceil', a, 1, 1);
    return Math.ceil(a[0]);
  },
  round: (a) => {
    assertArity('round', a, 1, 2);
    if (a.length === 1) return Math.round(a[0]);
    const digits = a[1];
    if (!Number.isInteger(digits) || digits < 0 || digits > 12) {
      throw new MathEvalFailure(
        'unsupported_expression',
        'round(x, digits) requires an integer digits argument between 0 and 12.'
      );
    }
    const factor = Math.pow(10, digits);
    return Math.round((a[0] + Number.EPSILON * Math.sign(a[0])) * factor) / factor;
  },
  min: (a) => {
    assertArity('min', a, 1, 32);
    return Math.min(...a);
  },
  max: (a) => {
    assertArity('max', a, 1, 32);
    return Math.max(...a);
  },
  mod: (a) => {
    assertArity('mod', a, 2, 2);
    if (a[1] === 0) {
      throw new MathEvalFailure('division_by_zero', 'Modulo by zero.');
    }
    return a[0] % a[1];
  },
  factorial: (a) => {
    assertArity('factorial', a, 1, 1);
    return safeFactorial(a[0]);
  },
  comb: (a) => {
    assertArity('comb', a, 2, 2);
    return safeComb(a[0], a[1]);
  },
  ncr: (a) => {
    assertArity('ncr', a, 2, 2);
    return safeComb(a[0], a[1]);
  },
  perm: (a) => {
    assertArity('perm', a, 2, 2);
    return safePerm(a[0], a[1]);
  },
  npr: (a) => {
    assertArity('npr', a, 2, 2);
    return safePerm(a[0], a[1]);
  },
};

function assertArity(name: string, args: number[], min: number, max: number): void {
  if (args.length < min || args.length > max) {
    throw new MathEvalFailure(
      'syntax_error',
      `Function ${name}() expects ${min === max ? min : `${min}-${max}`} argument(s), received ${args.length}.`
    );
  }
}

function normalizeMathInput(raw: string): string {
  return raw
    .trim()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/π/g, 'pi');
}

function tokenizeMathExpression(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (tokens.length >= MAX_TOKENS) {
      throw new MathEvalFailure(
        'unsupported_expression',
        `Expression exceeds maximum token limit (${MAX_TOKENS}).`
      );
    }

    // Disallow code/object syntax explicitly
    if (/[;{}[\]"'`\\=$?!&|<>~@#]/.test(ch)) {
      throw new MathEvalFailure(
        'unsupported_expression',
        `Unsupported character "${ch}" at position ${i}.`
      );
    }

    // Numbers (integers, decimals, scientific notation)
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < expr.length && /[0-9]/.test(expr[i + 1]))) {
      const start = i;
      let sawDot = false;
      while (i < expr.length && (/[0-9]/.test(expr[i]) || expr[i] === '.')) {
        if (expr[i] === '.') {
          if (sawDot) {
            throw new MathEvalFailure('syntax_error', `Invalid number literal near position ${start}.`);
          }
          sawDot = true;
        }
        i++;
      }
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < expr.length && (expr[i] === '+' || expr[i] === '-')) {
          i++;
        }
        const digitsStart = i;
        while (i < expr.length && /[0-9]/.test(expr[i])) i++;
        if (i === digitsStart) {
          // Not a valid exponent — rewind so `e` is tokenized separately if needed
          i = expStart;
        }
      }
      tokens.push({ type: 'number', value: expr.slice(start, i), pos: start });
      continue;
    }

    // Identifiers (constants or whitelisted functions)
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) i++;
      tokens.push({ type: 'ident', value: expr.slice(start, i), pos: start });
      continue;
    }

    // Power operator `**`
    if (ch === '*' && expr[i + 1] === '*') {
      tokens.push({ type: 'op', value: '^', pos: i });
      i += 2;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch, pos: i });
      i++;
      continue;
    }

    if (ch === '%') {
      tokens.push({ type: 'percent', value: '%', pos: i });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(', pos: i });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')', pos: i });
      i++;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',', pos: i });
      i++;
      continue;
    }

    throw new MathEvalFailure(
      'unsupported_expression',
      `Unexpected token "${ch}" at position ${i}.`
    );
  }

  tokens.push({ type: 'eof', value: '', pos: expr.length });
  return tokens;
}

class MathParser {
  private readonly tokens: Token[];
  private idx = 0;
  private depth = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.idx];
  }

  private consume(): Token {
    return this.tokens[this.idx++];
  }

  private enter(): void {
    this.depth++;
    if (this.depth > MAX_RECURSION_DEPTH) {
      throw new MathEvalFailure(
        'unsupported_expression',
        `Expression nesting exceeds limit (${MAX_RECURSION_DEPTH}).`
      );
    }
  }

  private leave(): void {
    this.depth--;
  }

  parse(): number {
    const val = this.parseAddSub();
    if (this.peek().type !== 'eof') {
      throw new MathEvalFailure(
        'syntax_error',
        `Unexpected trailing token "${this.peek().value}" at position ${this.peek().pos}.`
      );
    }
    return Object.is(val, -0) ? 0 : val;
  }

  private parseAddSub(): number {
    let left = this.parseMulDiv();
    while (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      const right = this.parseMulDiv();
      left = op === '+' ? left + right : left - right;
      if (!Number.isFinite(left)) {
        throw new MathEvalFailure('non_finite', 'Expression overflowed to a non-finite value.');
      }
    }
    return left;
  }

  private parseMulDiv(): number {
    let left = this.parsePower();
    while (this.peek().type === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      const right = this.parsePower();
      if (op === '/') {
        if (right === 0) {
          throw new MathEvalFailure('division_by_zero', 'Division by zero in calculation expression.');
        }
        left = left / right;
      } else {
        left = left * right;
      }
      if (!Number.isFinite(left)) {
        throw new MathEvalFailure('non_finite', 'Expression produced a non-finite value.');
      }
    }
    return left;
  }

  private parsePower(): number {
    const base = this.parseUnary();
    if (this.peek().type === 'op' && this.peek().value === '^') {
      this.consume();
      const exponent = this.parsePower();
      if (base === 0 && exponent < 0) {
        throw new MathEvalFailure('division_by_zero', 'Zero raised to a negative exponent (division by zero).');
      }
      const res = Math.pow(base, exponent);
      if (!Number.isFinite(res)) {
        throw new MathEvalFailure('non_finite', 'Exponentiation produced a non-finite value.');
      }
      return res;
    }
    return base;
  }

  private parseUnary(): number {
    if (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      const val = this.parseUnary();
      return op === '-' ? -val : val;
    }
    return this.parsePostfix();
  }

  private parsePostfix(): number {
    let val = this.parsePrimary();
    while (this.peek().type === 'percent') {
      this.consume();
      val = val * 0.01;
    }
    return val;
  }

  private parsePrimary(): number {
    this.enter();
    try {
      const tok = this.peek();

      if (tok.type === 'number') {
        this.consume();
        const num = Number(tok.value);
        if (!Number.isFinite(num)) {
          throw new MathEvalFailure('non_finite', `Invalid numeric literal "${tok.value}".`);
        }
        return num;
      }

      if (tok.type === 'lparen') {
        this.consume();
        const inner = this.parseAddSub();
        if (this.peek().type !== 'rparen') {
          throw new MathEvalFailure('syntax_error', `Missing closing parenthesis for "(" at position ${tok.pos}.`);
        }
        this.consume();
        return inner;
      }

      if (tok.type === 'ident') {
        this.consume();
        const lower = tok.value.toLowerCase();

        // Function call
        if (this.peek().type === 'lparen') {
          const fn = ALLOWED_FUNCTIONS[lower];
          if (!fn) {
            throw new MathEvalFailure(
              'requires_review',
              `Unsupported mathematical function "${tok.value}()" cannot be independently verified and requires human review.`,
              true
            );
          }
          this.consume(); // '('
          const args: number[] = [];
          if (this.peek().type !== 'rparen') {
            args.push(this.parseAddSub());
            while (this.peek().type === 'comma') {
              this.consume();
              args.push(this.parseAddSub());
            }
          }
          if (this.peek().type !== 'rparen') {
            throw new MathEvalFailure(
              'syntax_error',
              `Missing closing parenthesis in call to ${tok.value}().`
            );
          }
          this.consume(); // ')'
          const result = fn(args);
          if (!Number.isFinite(result)) {
            throw new MathEvalFailure('non_finite', `Function ${tok.value}() produced a non-finite result.`);
          }
          return result;
        }

        // Allowed constant
        if (lower in ALLOWED_CONSTANTS) {
          return ALLOWED_CONSTANTS[lower];
        }

        // Free variable or symbolic identifier -> cannot deterministically verify
        throw new MathEvalFailure(
          'requires_review',
          `Symbolic or undefined identifier "${tok.value}" cannot be independently evaluated; requires explicit numeric expression or human review.`,
          true
        );
      }

      throw new MathEvalFailure(
        'syntax_error',
        `Unexpected token "${tok.value || 'end of expression'}" at position ${tok.pos}.`
      );
    } finally {
      this.leave();
    }
  }
}

/**
 * Safely evaluates a mathematical expression string using a pure recursive-descent
 * parser over an allowlisted math vocabulary. Never calls `eval` or `Function`.
 */
export function evaluateSafeMathExpression(rawExpression: string): MathEvaluationResult {
  const trimmed = (rawExpression ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 'empty',
      error: 'Calculation expression is empty.',
    };
  }
  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    return {
      ok: false,
      status: 'unsupported_expression',
      error: `Calculation expression exceeds ${MAX_EXPRESSION_LENGTH} characters.`,
    };
  }
  if (SYMBOLIC_OR_COMPLEX_RE.test(trimmed)) {
    return {
      ok: false,
      status: 'requires_review',
      requiresHumanReview: true,
      error:
        'Expression contains symbolic calculus, matrix, or non-elementary notation that cannot be independently verified and requires human review.',
    };
  }

  try {
    const normalized = normalizeMathInput(trimmed);
    const tokens = tokenizeMathExpression(normalized);
    const parser = new MathParser(tokens);
    const value = parser.parse();
    if (!Number.isFinite(value)) {
      return {
        ok: false,
        status: 'non_finite',
        error: 'Calculation expression evaluated to a non-finite value.',
      };
    }
    return { ok: true, status: 'ok', value };
  } catch (err) {
    if (err instanceof MathEvalFailure) {
      return {
        ok: false,
        status: err.status,
        error: err.message,
        requiresHumanReview: err.requiresHumanReview,
      };
    }
    return {
      ok: false,
      status: 'syntax_error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Extracts requested decimal rounding precision (0 = nearest integer, 1 = tenth, etc.)
 * from explicit rounding instructions or prompt wording.
 */
export function parseRoundingDecimalPlaces(text?: string): number | null {
  const s = (text ?? '').toLowerCase();
  if (!s) return null;

  const dpMatch = s.match(
    /\b(?:round(?:ed)?\s+to|to|accurate\s+to)\s+(\d+)\s+decimal\s+places?\b|\b(\d+)\s+decimal\s+places?\b/
  );
  if (dpMatch) {
    const n = Number(dpMatch[1] ?? dpMatch[2]);
    if (Number.isInteger(n) && n >= 0 && n <= 10) return n;
  }
  if (/\bnearest\s+(?:whole\s+number|integer|dollar|percent(?:age\s+point)?)\b/.test(s)) {
    return 0;
  }
  if (/\bnearest\s+tenth\b/.test(s)) return 1;
  if (/\bnearest\s+hundredth\b/.test(s)) return 2;
  if (/\bnearest\s+thousandth\b/.test(s)) return 3;
  return null;
}

function countDecimalPlaces(num: number): number {
  if (!Number.isFinite(num) || Number.isInteger(num)) return 0;
  const str = num.toString().toLowerCase();
  if (str.includes('e-')) {
    const [mantissa, expStr] = str.split('e-');
    const fracLen = (mantissa.split('.')[1] ?? '').length;
    return fracLen + Number(expStr);
  }
  const parts = str.split('.');
  return parts[1] ? parts[1].length : 0;
}

function isPercentUnit(unit?: string): boolean {
  const u = (unit ?? '').trim().toLowerCase();
  return u === '%' || u === 'percent' || u === 'percentage' || u === 'pct';
}

function isDecimalProbabilityUnit(unit?: string): boolean {
  const u = (unit ?? '').trim().toLowerCase();
  return u === 'probability' || u === 'decimal' || u === 'proportion' || u === 'ratio';
}

const UNIT_FAMILY_PATTERNS: Array<{ canonical: string; re: RegExp }> = [
  { canonical: 'percent', re: /\b(?:percent(?:age)?|pct)\b|%/i },
  { canonical: 'ms', re: /\b(?:ms|milliseconds?)\b/i },
  { canonical: 'seconds', re: /\b(?:sec(?:onds?)?|s)\b/i },
  { canonical: 'minutes', re: /\b(?:min(?:utes?)?)\b/i },
  { canonical: 'hours', re: /\b(?:hrs?|hours?)\b/i },
  { canonical: 'bytes', re: /\b(?:bytes?)\b/i },
  { canonical: 'kb', re: /\b(?:kb|kilobytes?)\b/i },
  { canonical: 'mb', re: /\b(?:mb|megabytes?)\b/i },
  { canonical: 'gb', re: /\b(?:gb|gigabytes?)\b/i },
  { canonical: 'km', re: /\b(?:km|kilometers?|kilometres?)\b/i },
  { canonical: 'meters', re: /\b(?:meters?|metres?)\b/i },
  { canonical: 'miles', re: /\b(?:miles?)\b/i },
  { canonical: 'celsius', re: /\b(?:celsius|°c)\b/i },
  { canonical: 'fahrenheit', re: /\b(?:fahrenheit|°f)\b/i },
  { canonical: 'kelvin', re: /\b(?:kelvin)\b/i },
  { canonical: 'usd', re: /\b(?:usd|dollars?)\b|\$/i },
];

function detectCanonicalUnit(unitText?: string): string | null {
  const trimmed = (unitText ?? '').trim();
  if (!trimmed) return null;
  for (const entry of UNIT_FAMILY_PATTERNS) {
    if (entry.re.test(trimmed)) return entry.canonical;
  }
  return null;
}

/**
 * Independently verifies a generated numerical challenge's answer key against
 * its explicit mathematical calculation expression, tolerance, unit, and
 * rounding instructions.
 */
export function verifyNumericalChallengeAnswer(params: {
  calculationExpression?: string;
  expectedNumericValue: number;
  numericTolerance: number;
  numericUnit?: string;
  roundingInstruction?: string;
  prompt?: string;
}): NumericalVerificationResult {
  const errors: string[] = [];

  if (
    typeof params.expectedNumericValue !== 'number' ||
    !Number.isFinite(params.expectedNumericValue)
  ) {
    return {
      verified: false,
      status: 'invalid_parameters',
      requiresHumanReview: false,
      errors: ['numerical challenge requires a finite expectedNumericValue.'],
    };
  }

  if (
    typeof params.numericTolerance !== 'number' ||
    !Number.isFinite(params.numericTolerance) ||
    params.numericTolerance < 0
  ) {
    return {
      verified: false,
      status: 'invalid_parameters',
      requiresHumanReview: false,
      errors: ['numerical challenge requires a finite non-negative numericTolerance.'],
    };
  }

  const expr = (params.calculationExpression ?? '').trim();
  if (!expr) {
    return {
      verified: false,
      status: 'missing_expression',
      requiresHumanReview: true,
      errors: [
        'numerical challenge must provide a verifiable calculationExpression (e.g., "0.0049 / (0.0049 + 0.0199)") so expectedNumericValue can be independently verified.',
      ],
    };
  }

  const evalRes = evaluateSafeMathExpression(expr);
  if (!evalRes.ok || typeof evalRes.value !== 'number') {
    const status: NumericalVerificationStatus =
      evalRes.status === 'division_by_zero'
        ? 'division_by_zero'
        : evalRes.status === 'requires_review'
          ? 'requires_review'
          : 'unsupported_expression';
    return {
      verified: false,
      status,
      requiresHumanReview: Boolean(evalRes.requiresHumanReview || status === 'requires_review'),
      errors: [evalRes.error || `Failed to safely evaluate calculationExpression "${expr}".`],
    };
  }

  const computedValue = evalRes.value;
  const expected = params.expectedNumericValue;
  const tolerance = params.numericTolerance;
  const promptLower = (params.prompt ?? '').toLowerCase();

  // 1. Prompt vs unit consistency (e.g., asking for decimal while unit is %, or vice versa)
  const promptAsksDecimal = /\b(?:as\s+a\s+decimal|in\s+decimal\s+form|between\s+0\s+and\s+1)\b/.test(
    promptLower
  );
  const promptAsksPercent = /\b(?:as\s+a\s+percentage|percentage\s+(?:change|increase|decrease)|express[^.]{0,30}in\s+percent)\b/.test(
    promptLower
  );
  if (promptAsksDecimal && isPercentUnit(params.numericUnit)) {
    errors.push(
      `Unit mismatch: prompt asks for a decimal value, but numericUnit is "${params.numericUnit}".`
    );
  }
  if (promptAsksPercent && isDecimalProbabilityUnit(params.numericUnit)) {
    errors.push(
      `Unit mismatch: prompt asks for a percentage, but numericUnit is "${params.numericUnit}".`
    );
  }

  // Check explicit "in <unit>" / "to <unit>" answer unit when numericUnit is given
  const promptTargetUnitMatch = promptLower.match(
    /\b(?:express(?:\s+your\s+answer)?|give\s+your\s+answer|convert[^.]{0,40}?\bto|answer)\s+(?:in|to)\s+([a-z%°$]+(?:\s+[a-z]+)?)/
  );
  if (promptTargetUnitMatch && params.numericUnit) {
    const promptUnit = detectCanonicalUnit(promptTargetUnitMatch[1]);
    const declaredUnit = detectCanonicalUnit(params.numericUnit);
    if (promptUnit && declaredUnit && promptUnit !== declaredUnit) {
      errors.push(
        `Unit mismatch: prompt asks for "${promptUnit}", but numericUnit declares "${declaredUnit}" ("${params.numericUnit}").`
      );
    }
  }

  // 2. Detect 100x percentage/decimal scale mismatch explicitly for clear diagnostics
  const absComputed = Math.abs(computedValue);
  const absExpected = Math.abs(expected);
  if (
    absComputed > 1e-12 &&
    absExpected > 1e-12 &&
    (Math.abs(absComputed * 100 - absExpected) <= Math.max(tolerance, absExpected * 0.01) ||
      Math.abs(absComputed / 100 - absExpected) <= Math.max(tolerance, absExpected * 0.01)) &&
    Math.abs(computedValue - expected) > tolerance + FLOAT_EPSILON
  ) {
    errors.push(
      `Percentage/decimal scale mismatch: calculationExpression evaluated to ${computedValue} while expectedNumericValue is ${expected} (100x factor difference). Ensure expression and expectedNumericValue use the same scale as numericUnit.`
    );
  }

  // 3. Rounding consistency check
  const roundingDecimals =
    parseRoundingDecimalPlaces(params.roundingInstruction) ??
    parseRoundingDecimalPlaces(params.prompt);
  let expectedRoundedValue: number | undefined;

  if (roundingDecimals !== null) {
    const factor = Math.pow(10, roundingDecimals);
    expectedRoundedValue =
      Math.round((computedValue + Number.EPSILON * Math.sign(computedValue)) * factor) /
      factor;
    if (Object.is(expectedRoundedValue, -0)) expectedRoundedValue = 0;

    const declaredDecimals = countDecimalPlaces(expected);
    if (declaredDecimals > roundingDecimals) {
      errors.push(
        `Rounding inconsistency: rounding instruction specifies ${roundingDecimals} decimal place(s), but expectedNumericValue (${expected}) has ${declaredDecimals} decimal places.`
      );
    }

    const roundStep = 0.5 / factor;
    if (
      Math.abs(expected - expectedRoundedValue) <= Math.max(tolerance, FLOAT_EPSILON) &&
      tolerance > 0 &&
      tolerance < roundStep - FLOAT_EPSILON &&
      Math.abs(computedValue - expected) > tolerance + FLOAT_EPSILON
    ) {
      errors.push(
        `Tolerance (${tolerance}) is tighter than rounding error (|${computedValue} - ${expected}| = ${Math.abs(computedValue - expected).toFixed(6)}) for ${roundingDecimals}-decimal rounding.`
      );
    }
  }

  // 4. Core tolerance check between independent calculation and proposed expected answer
  const delta = Math.abs(computedValue - expected);
  const effectiveDiff =
    expectedRoundedValue !== undefined &&
    Math.abs(expected - expectedRoundedValue) <= FLOAT_EPSILON &&
    delta <= 0.5 / Math.pow(10, roundingDecimals!) + FLOAT_EPSILON
      ? Math.min(delta, Math.abs(expected - expectedRoundedValue))
      : delta;

  if (errors.length > 0) {
    const hasUnitOrRounding = errors.some((e) =>
      /unit mismatch|scale mismatch|rounding|tolerance/i.test(e)
    );
    return {
      verified: false,
      status: hasUnitOrRounding ? 'unit_or_rounding_mismatch' : 'answer_mismatch',
      computedValue,
      ...(expectedRoundedValue !== undefined ? { expectedRoundedValue } : {}),
      delta,
      requiresHumanReview: false,
      errors,
    };
  }

  if (effectiveDiff > tolerance + FLOAT_EPSILON) {
    return {
      verified: false,
      status: 'answer_mismatch',
      computedValue,
      ...(expectedRoundedValue !== undefined ? { expectedRoundedValue } : {}),
      delta,
      requiresHumanReview: false,
      errors: [
        `Incorrect numerical answer key: calculationExpression "${expr}" independently evaluates to ${computedValue}, which differs from proposed expectedNumericValue ${expected} by ${Number(delta.toPrecision(6))} (exceeds tolerance ±${tolerance}).`,
      ],
    };
  }

  return {
    verified: true,
    status: 'verified',
    computedValue,
    ...(expectedRoundedValue !== undefined ? { expectedRoundedValue } : {}),
    delta,
    requiresHumanReview: false,
    errors: [],
  };
}
