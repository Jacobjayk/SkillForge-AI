import type { CodeExecutionRequest } from '../../shared/executionContract';
import { createPythonWorkerRuntime, type PyodideLike } from './pythonWorkerCore';

const DEFAULT_PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';
const DEFAULT_PYODIDE_MODULE_URL = `${DEFAULT_PYODIDE_INDEX_URL}pyodide.mjs`;

const runtime = createPythonWorkerRuntime(async (): Promise<PyodideLike> => {
  const mod = (await import(
    /* @vite-ignore */ DEFAULT_PYODIDE_MODULE_URL
  )) as {
    loadPyodide: (opts: { indexURL: string }) => Promise<PyodideLike>;
  };
  return mod.loadPyodide({ indexURL: DEFAULT_PYODIDE_INDEX_URL });
});

interface ExecuteWorkerMessage {
  type: 'execute';
  request: CodeExecutionRequest;
}

self.onmessage = async (event: MessageEvent<ExecuteWorkerMessage>) => {
  const payload = event.data;
  if (!payload || payload.type !== 'execute' || !payload.request) return;

  const { request } = payload;
  const result = await runtime.execute(request, (progress) => {
    self.postMessage({
      type: 'progress',
      executionId: request.executionId,
      phase: progress.phase,
      detail: progress.detail,
    });
  });

  self.postMessage({
    type: 'result',
    executionId: request.executionId,
    result,
  });
};
