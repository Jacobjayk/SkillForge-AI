import { execFileSync } from 'node:child_process';
import type {
  LabExercise,
  LabLanguage,
  LabRuntimeCapability,
} from '../../shared/types';

export type CommandProbeFn = (
  cmd: string,
  args: string[]
) => { ok: boolean; output: string | null };

function probeCommand(
  cmd: string,
  args: string[]
): { ok: boolean; output: string | null } {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2000,
    });
    const firstLine = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return { ok: true, output: firstLine || 'available' };
  } catch {
    return { ok: false, output: null };
  }
}

export interface PythonInterpreterSpec {
  ok: boolean;
  cmd: string;
  prefixArgs: string[];
  version: string | null;
}

const PYTHON3_VERSION_RE = /\bPython\s+3\.\d+/i;

/**
 * Resolves a working Python 3 interpreter across Linux/macOS (`python3`, `python`)
 * and Windows (`python`, `py -3`), rejecting Microsoft Store stubs or Python 2.
 */
export function resolvePythonInterpreter(
  probeFn: CommandProbeFn = probeCommand
): PythonInterpreterSpec {
  const candidates: Array<{ cmd: string; prefixArgs: string[] }> = [
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
  ];

  for (const candidate of candidates) {
    const res = probeFn(candidate.cmd, [...candidate.prefixArgs, '--version']);
    if (res.ok && res.output && PYTHON3_VERSION_RE.test(res.output)) {
      if (candidate.cmd === 'py') {
        const exeProbe = probeFn('py', ['-3', '-c', 'import sys; print(sys.executable)']);
        const resolvedExe = exeProbe.output?.trim();
        if (
          exeProbe.ok &&
          resolvedExe &&
          /(?:python[\d.]*\.exe|[\\/]python[\d.]*)$/i.test(resolvedExe)
        ) {
          return {
            ok: true,
            cmd: resolvedExe,
            prefixArgs: [],
            version: res.output,
          };
        }
      }
      return {
        ok: true,
        cmd: candidate.cmd,
        prefixArgs: candidate.prefixArgs,
        version: res.output,
      };
    }
  }

  return {
    ok: false,
    cmd: 'python3',
    prefixArgs: [],
    version: null,
  };
}

export function detectRuntimeCapabilities(
  probeFn: CommandProbeFn = probeCommand
): Record<LabLanguage, LabRuntimeCapability> {
  const nodeVersionProbe = probeFn(process.execPath, ['--version']);
  const nodePermissionProbe = nodeVersionProbe.ok
    ? probeFn(process.execPath, [
        '--permission',
        `--allow-fs-read=${process.cwd()}`,
        '-e',
        'process.exit(0)',
      ])
    : { ok: false, output: null };

  const tsProbe = nodeVersionProbe.ok
    ? probeFn(process.execPath, [
        '--experimental-strip-types',
        '-e',
        'const check: number = 1; if (check !== 1) process.exit(1);',
      ])
    : { ok: false, output: null };

  const pySpec = resolvePythonInterpreter(probeFn);
  const goProbe = probeFn('go', ['version']);
  const dotnetProbe = probeFn('dotnet', ['--version']);

  return {
    javascript: {
      language: 'javascript',
      supported: nodeVersionProbe.ok && nodePermissionProbe.ok,
      command: process.execPath,
      version: nodeVersionProbe.output,
      isolationLevel:
        nodeVersionProbe.ok && nodePermissionProbe.ok
          ? 'dev_subprocess'
          : 'unavailable',
      ...(nodeVersionProbe.ok && nodePermissionProbe.ok
        ? {}
        : {
            missingDependency: 'Node.js >= 20 with --permission flag support',
            installHint:
              'Install Node.js 22+ to run JavaScript submissions with V8 permission isolation.',
          }),
    },
    typescript: {
      language: 'typescript',
      supported: tsProbe.ok,
      command: `${process.execPath} --experimental-strip-types`,
      version: tsProbe.ok ? nodeVersionProbe.output : null,
      isolationLevel: tsProbe.ok ? 'dev_subprocess' : 'unavailable',
      ...(tsProbe.ok
        ? {}
        : {
            missingDependency:
              'Node.js --experimental-strip-types TypeScript runtime',
            installHint:
              'Install Node.js 22.6+ with native type-stripping enabled.',
          }),
    },
    python: {
      language: 'python',
      supported: pySpec.ok,
      command:
        pySpec.prefixArgs.length > 0
          ? `${pySpec.cmd} ${pySpec.prefixArgs.join(' ')}`
          : pySpec.cmd,
      version: pySpec.version,
      isolationLevel: pySpec.ok ? 'dev_subprocess' : 'unavailable',
      ...(pySpec.ok
        ? {}
        : {
            missingDependency: 'Python 3 interpreter (`python3` / `py -3`)',
            installHint: 'Install Python 3.10+ (`python3` or `py -3`) on PATH.',
          }),
    },
    go: {
      language: 'go',
      supported: goProbe.ok,
      command: 'go',
      version: goProbe.output,
      isolationLevel: goProbe.ok ? 'dev_subprocess' : 'unavailable',
      ...(goProbe.ok
        ? {}
        : {
            missingDependency: 'Go toolchain (`go`)',
            installHint:
              'Install Go 1.22+ (`golang-go`) in the execution container for compilation and `go test -race`.',
          }),
    },
    csharp: {
      language: 'csharp',
      supported: dotnetProbe.ok,
      command: 'dotnet',
      version: dotnetProbe.output,
      isolationLevel: dotnetProbe.ok ? 'dev_subprocess' : 'unavailable',
      ...(dotnetProbe.ok
        ? {}
        : {
            missingDependency: '.NET SDK (`dotnet`)',
            installHint:
              'Install .NET 8+ SDK (`dotnet-sdk-8.0`) in the execution container for C# compilation and xUnit execution.',
          }),
    },
  };
}

export function detectAvailableRuntimes(): Record<LabLanguage, boolean> {
  const caps = detectRuntimeCapabilities();
  return {
    javascript: caps.javascript.supported,
    typescript: caps.typescript.supported,
    python: caps.python.supported,
    go: caps.go.supported,
    csharp: caps.csharp.supported,
  };
}

export interface LabExerciseInternal extends LabExercise {
  harnessCode: string;
  /** Server-only reference solution used for automated harness verification; never sent to clients. */
  referenceFiles?: import('../../shared/types').LabFile[];
}

export const BUILTIN_LAB_EXERCISES: LabExerciseInternal[] = [
  {
    id: 'lab-js-token-bucket',
    title: 'Token Bucket Rate Limiter (JavaScript)',
    subject: 'Backend Resilience & API Protection',
    language: 'javascript',
    competencyCode: 'ASP-102',
    description:
      'Implement a deterministic token bucket limiter that refills continuously without exceeding capacity or allowing burst bypasses.',
    instructions: [
      'Complete `createTokenBucket(capacity, refillPerSec)` returning `{ allow(nowMs) }`.',
      'Refill tokens proportionally to elapsed seconds since the previous check.',
      'Clamp stored tokens to `capacity` and consume `1` token only when `tokens >= 1`.',
      'Return `{ allowed: boolean, remaining: number }` for every call.',
    ],
    starterFiles: [
      {
        name: 'rateLimiter.js',
        language: 'javascript',
        content: `function createTokenBucket(capacity, refillPerSec) {
  // TODO: Track current token count (starting at capacity) and lastRefillMs

  return {
    allow(nowMs) {
      // TODO:
      // 1. Compute non-negative elapsed seconds since lastRefillMs
      // 2. Refill tokens proportionally and clamp to capacity
      // 3. If tokens < 1, return { allowed: false, remaining }
      // 4. Otherwise consume 1 token and return { allowed: true, remaining }
      throw new Error('Not implemented');
    },
  };
}

module.exports = { createTokenBucket };`,
      },
    ],
    referenceFiles: [
      {
        name: 'rateLimiter.js',
        language: 'javascript',
        content: `function createTokenBucket(capacity, refillPerSec) {
  let tokens = capacity;
  let lastRefillMs = null;

  return {
    allow(nowMs) {
      if (lastRefillMs === null) {
        lastRefillMs = nowMs;
      }
      const elapsedSec = Math.max(0, (nowMs - lastRefillMs) / 1000);
      tokens = Math.min(capacity, tokens + elapsedSec * refillPerSec);
      lastRefillMs = nowMs;

      if (tokens < 1) {
        return { allowed: false, remaining: Number(tokens.toFixed(4)) };
      }
      tokens -= 1;
      return { allowed: true, remaining: Number(tokens.toFixed(4)) };
    },
  };
}

module.exports = { createTokenBucket };`,
      },
    ],
    testSuiteSummary:
      '4 unit assertions: initial capacity drain, burst exhaustion rejection, fractional refill clamping, and capacity upper bound.',
    runtimeSupported: true,
    harnessCode: `
const assert = require('node:assert/strict');
const { createTokenBucket } = require('./rateLimiter.js');

const tests = [
  {
    name: 'drains capacity and rejects excess burst',
    fn: () => {
      const limiter = createTokenBucket(2, 1);
      assert.equal(limiter.allow(0).allowed, true);
      assert.equal(limiter.allow(0).allowed, true);
      const third = limiter.allow(0);
      assert.equal(third.allowed, false);
    },
  },
  {
    name: 'refills tokens proportionally over elapsed time',
    fn: () => {
      const limiter = createTokenBucket(2, 2);
      limiter.allow(0);
      limiter.allow(0);
      assert.equal(limiter.allow(200).allowed, false);
      const after500ms = limiter.allow(600);
      assert.equal(after500ms.allowed, true);
    },
  },
  {
    name: 'never exceeds maximum capacity after idle periods',
    fn: () => {
      const limiter = createTokenBucket(3, 10);
      limiter.allow(0);
      const afterLongIdle = limiter.allow(60000);
      assert.equal(afterLongIdle.allowed, true);
      assert.ok(afterLongIdle.remaining <= 2, 'remaining after spending 1 from max 3 must be <= 2');
    },
  },
  {
    name: 'handles non-monotonic clocks defensively',
    fn: () => {
      const limiter = createTokenBucket(1, 5);
      limiter.allow(1000);
      const skewed = limiter.allow(900);
      assert.equal(skewed.allowed, false);
    },
  },
];
`,
  },
  {
    id: 'lab-ts-circuit-breaker',
    title: 'Typed Circuit Breaker State Machine (TypeScript)',
    subject: 'Distributed Systems & Fault Tolerance',
    language: 'typescript',
    competencyCode: 'ASP-202',
    description:
      'Implement a typed circuit breaker transitioning cleanly across closed, open, and half_open states.',
    instructions: [
      'Implement `CircuitBreaker` tracking consecutive failures and cooldown window `resetTimeoutMs`.',
      'Open the circuit once failures reach `failureThreshold`.',
      'While open before `resetTimeoutMs`, throw `CircuitOpenError` without invoking `fn`.',
      'After `resetTimeoutMs`, transition to `half_open`, permit a trial call, and close on success or reopen on failure.',
    ],
    starterFiles: [
      {
        name: 'circuitBreaker.ts',
        language: 'typescript',
        content: `export type BreakerState = 'closed' | 'open' | 'half_open';

export class CircuitOpenError extends Error {
  constructor() {
    super('Circuit breaker is open');
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAtMs = 0;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly nowFn: () => number;

  constructor(
    failureThreshold: number,
    resetTimeoutMs: number,
    nowFn: () => number
  ) {
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.nowFn = nowFn;
  }

  getState(): BreakerState {
    // TODO: Return 'half_open' if currently 'open' and resetTimeoutMs has elapsed
    return this.state;
  }

  execute<T>(fn: () => T): T {
    // TODO:
    // 1. If open, throw new CircuitOpenError() without invoking fn
    // 2. Run fn(); on success reset failures and close circuit
    // 3. On error, increment failures and open circuit if half_open or threshold reached
    void fn;
    throw new Error('Not implemented');
  }
}
`,
      },
    ],
    referenceFiles: [
      {
        name: 'circuitBreaker.ts',
        language: 'typescript',
        content: `export type BreakerState = 'closed' | 'open' | 'half_open';

export class CircuitOpenError extends Error {
  constructor() {
    super('Circuit breaker is open');
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAtMs = 0;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly nowFn: () => number;

  constructor(
    failureThreshold: number,
    resetTimeoutMs: number,
    nowFn: () => number
  ) {
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.nowFn = nowFn;
  }

  getState(): BreakerState {
    if (
      this.state === 'open' &&
      this.nowFn() - this.openedAtMs >= this.resetTimeoutMs
    ) {
      return 'half_open';
    }
    return this.state;
  }

  execute<T>(fn: () => T): T {
    const current = this.getState();
    if (current === 'open') {
      throw new CircuitOpenError();
    }
    try {
      const result = fn();
      this.failures = 0;
      this.state = 'closed';
      return result;
    } catch (err) {
      this.failures += 1;
      if (current === 'half_open' || this.failures >= this.failureThreshold) {
        this.state = 'open';
        this.openedAtMs = this.nowFn();
      }
      throw err;
    }
  }
}
`,
      },
    ],
    testSuiteSummary:
      '4 TypeScript tests: closed -> open threshold transition, short-circuit rejection, half_open recovery probe, and half_open re-open on failure.',
    runtimeSupported: true,
    harnessCode: `
import assert from 'node:assert/strict';
import { CircuitBreaker, CircuitOpenError } from './circuitBreaker.ts';

const tests = [
  {
    name: 'opens circuit after reaching failureThreshold',
    fn: () => {
      let now = 1000;
      const cb = new CircuitBreaker(2, 5000, () => now);
      assert.equal(cb.getState(), 'closed');
      assert.throws(() => cb.execute(() => { throw new Error('boom'); }));
      assert.equal(cb.getState(), 'closed');
      assert.throws(() => cb.execute(() => { throw new Error('boom2'); }));
      assert.equal(cb.getState(), 'open');
    },
  },
  {
    name: 'blocks calls while open without invoking target function',
    fn: () => {
      let now = 1000;
      let invoked = 0;
      const cb = new CircuitBreaker(1, 3000, () => now);
      assert.throws(() => cb.execute(() => { throw new Error('down'); }));
      assert.throws(
        () => cb.execute(() => { invoked++; return 'ok'; }),
        CircuitOpenError
      );
      assert.equal(invoked, 0);
    },
  },
  {
    name: 'recovers via half_open probe after cooldown',
    fn: () => {
      let now = 1000;
      const cb = new CircuitBreaker(1, 2000, () => now);
      assert.throws(() => cb.execute(() => { throw new Error('down'); }));
      now = 3500;
      assert.equal(cb.getState(), 'half_open');
      assert.equal(cb.execute(() => 'healthy'), 'healthy');
      assert.equal(cb.getState(), 'closed');
    },
  },
  {
    name: 'immediately reopens if half_open probe fails',
    fn: () => {
      let now = 1000;
      const cb = new CircuitBreaker(2, 1000, () => now);
      assert.throws(() => cb.execute(() => { throw new Error('f1'); }));
      assert.throws(() => cb.execute(() => { throw new Error('f2'); }));
      now = 2500;
      assert.equal(cb.getState(), 'half_open');
      assert.throws(() => cb.execute(() => { throw new Error('probe fail'); }));
      assert.equal(cb.getState(), 'open');
    },
  },
];
`,
  },
  {
    id: 'lab-py-lru-cache',
    title: 'O(1) Thread-Safe-Style LRU Cache (Python)',
    subject: 'Systems Data Structures & Memory Management',
    language: 'python',
    description:
      'Implement an OrderedDict-backed LRU cache with strict capacity eviction and recency refresh on both get and put.',
    instructions: [
      'Implement `LRUCache(capacity)` with `get(key)` returning `-1` when absent and `put(key, value)`.',
      'Accessing an existing key marks it most-recently-used.',
      'Updating an existing key overwrites its value without evicting another key.',
      'Inserting beyond `capacity` evicts the least-recently-used entry.',
    ],
    starterFiles: [
      {
        name: 'lru_cache.py',
        language: 'python',
        content: `from collections import OrderedDict


class LRUCache:
    def __init__(self, capacity: int) -> None:
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = capacity
        self._store: OrderedDict[str, int] = OrderedDict()

    def get(self, key: str) -> int:
        # TODO: Return -1 if missing; otherwise mark key as most-recently-used and return value
        raise NotImplementedError

    def put(self, key: str, value: int) -> None:
        # TODO: Update existing key's value & recency, or insert and evict LRU entry if at capacity
        raise NotImplementedError
`,
      },
    ],
    referenceFiles: [
      {
        name: 'lru_cache.py',
        language: 'python',
        content: `from collections import OrderedDict


class LRUCache:
    def __init__(self, capacity: int) -> None:
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = capacity
        self._store: OrderedDict[str, int] = OrderedDict()

    def get(self, key: str) -> int:
        if key not in self._store:
            return -1
        self._store.move_to_end(key)
        return self._store[key]

    def put(self, key: str, value: int) -> None:
        if key in self._store:
            self._store[key] = value
            self._store.move_to_end(key)
            return
        if len(self._store) >= self.capacity:
            self._store.popitem(last=False)
        self._store[key] = value
`,
      },
    ],
    testSuiteSummary:
      '4 Python tests: basic get/put miss behavior, LRU eviction order, get-refreshes-recency invariant, and overwrite without spurious eviction.',
    runtimeSupported: true,
    harnessCode: `
from lru_cache import LRUCache

def test_miss_returns_minus_one():
    cache = LRUCache(2)
    assert cache.get("missing") == -1

def test_evicts_least_recently_used():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)
    assert cache.get("a") == 1
    cache.put("c", 3)
    assert cache.get("b") == -1
    assert cache.get("a") == 1
    assert cache.get("c") == 3

def test_overwrite_updates_value_and_recency():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)
    cache.put("a", 10)
    cache.put("c", 3)
    assert cache.get("a") == 10
    assert cache.get("b") == -1

def test_rejects_non_positive_capacity():
    try:
        LRUCache(0)
        raise AssertionError("Expected ValueError for 0 capacity")
    except ValueError:
        pass

TESTS = [
    ("miss returns -1", test_miss_returns_minus_one),
    ("evicts least recently used after get refresh", test_evicts_least_recently_used),
    ("overwrite updates value and refreshes recency", test_overwrite_updates_value_and_recency),
    ("rejects non-positive capacity", test_rejects_non_positive_capacity),
]
`,
  },
  {
    id: 'lab-csharp-di-scope',
    title: 'ASP.NET Core Outbox Worker Scope Factory (C#)',
    subject: 'ASP.NET Core',
    language: 'csharp',
    competencyCode: 'ASP-101',
    description:
      'Eliminate captive dependencies in a long-lived Singleton worker by resolving Scoped repositories through IServiceScopeFactory.',
    instructions: [
      'Avoid storing Scoped services as fields inside BackgroundService.',
      'Create an explicit AsyncServiceScope inside ExecuteAsync iterations.',
      'Note: .NET SDK execution requires `dotnet` runtime (see runtime notice below); AI Engineering Review validates architecture & disposal safety.',
    ],
    starterFiles: [
      {
        name: 'OutboxWorker.cs',
        language: 'csharp',
        content: `public sealed class OutboxWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;

    public OutboxWorker(IServiceScopeFactory scopeFactory)
    {
        _scopeFactory = scopeFactory;
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        // TODO: Create an explicit AsyncServiceScope, resolve IScopedOrderRepo,
        // and call DispatchPendingAsync(ct) safely without captive dependencies.
        throw new NotImplementedException();
    }
}`,
      },
    ],
    testSuiteSummary:
      'Requires .NET SDK (`dotnet`) container runtime for compilation & xUnit execution.',
    runtimeSupported: false,
    unavailableReason:
      'The .NET SDK (`dotnet`) is not installed in this execution container. Execution is reported as `unavailable_runtime` rather than simulated; switch to JavaScript, TypeScript, or Python labs for live server sandbox tests, or request Advisory AI Code Review.',
    harnessCode: '',
  },
  {
    id: 'lab-go-worker-pool',
    title: 'Bounded Worker Pool with Context Cancellation (Go)',
    subject: 'Go Concurrency',
    language: 'go',
    description:
      'Implement a bounded goroutine worker pool that respects context cancellation and closes results deterministically with sync.WaitGroup.',
    instructions: [
      'Spawn exactly `workerCount` workers reading from `jobs`.',
      'Select on `ctx.Done()` to avoid goroutine leaks when cancelled.',
      'Note: Go compilation requires `go` toolchain (see runtime notice below).',
    ],
    starterFiles: [
      {
        name: 'worker_pool.go',
        language: 'go',
        content: `package pool

import (
  "context"
  "sync"
)

func RunPool(ctx context.Context, workerCount int, jobs <-chan int, fn func(int) int) <-chan int {
  results := make(chan int)
  var wg sync.WaitGroup
  // TODO: Spawn workerCount goroutines reading from jobs, respecting ctx.Done(),
  // sending fn(job) to results, and closing results once wg.Wait() completes.
  _ = workerCount
  _ = jobs
  _ = fn
  _ = ctx
  _ = wg
  close(results)
  return results
}
`,
      },
    ],
    testSuiteSummary:
      'Requires Go (`go test -race`) toolchain runtime for live execution.',
    runtimeSupported: false,
    unavailableReason:
      'The Go toolchain (`go`) is not installed in this execution container. Execution is reported accurately as `unavailable_runtime`; use JavaScript, TypeScript, or Python labs for live isolated execution, or use Advisory AI Code Review.',
    harnessCode: '',
  },
];

export function getPublicLabExercises(): LabExercise[] {
  const runtimes = detectAvailableRuntimes();
  return BUILTIN_LAB_EXERCISES.map((ex) => ({
    id: ex.id,
    title: ex.title,
    subject: ex.subject,
    language: ex.language,
    ...(ex.competencyCode !== undefined ? { competencyCode: ex.competencyCode } : {}),
    ...(ex.competencyId !== undefined ? { competencyId: ex.competencyId } : {}),
    ...(ex.learningPathId !== undefined ? { learningPathId: ex.learningPathId } : {}),
    ...(ex.moduleId !== undefined ? { moduleId: ex.moduleId } : {}),
    description: ex.description,
    instructions: [...ex.instructions],
    starterFiles: ex.starterFiles.map((f) => ({ ...f })),
    testSuiteSummary: ex.testSuiteSummary,
    runtimeSupported: runtimes[ex.language],
    ...(ex.unavailableReason !== undefined
      ? { unavailableReason: ex.unavailableReason }
      : {}),
  }));
}

export function findExerciseById(id: string): LabExerciseInternal | undefined {
  return BUILTIN_LAB_EXERCISES.find((e) => e.id === id);
}
