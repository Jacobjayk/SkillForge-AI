import type { CodeExecutionRequest } from '../../shared/executionContract';
import { executeJsTsInWorkerCore } from './jsTsWorkerCore';

interface ExecuteWorkerMessage {
  type: 'execute';
  request: CodeExecutionRequest;
}

self.onmessage = async (event: MessageEvent<ExecuteWorkerMessage>) => {
  const payload = event.data;
  if (!payload || payload.type !== 'execute' || !payload.request) return;

  const { request } = payload;
  const result = await executeJsTsInWorkerCore(request, (progress) => {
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
