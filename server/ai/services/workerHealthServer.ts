import http from 'node:http';
import type { LessonEnrichmentWorkerStats } from './lessonEnrichmentWorker';

export type WorkerHealthState =
  | 'starting'
  | 'ready'
  | 'stopping'
  | 'unhealthy'
  | 'stopped';

export interface WorkerHealthServerOptions {
  port?: number;
  host?: string;
  workerId: string;
  getStats?: () => LessonEnrichmentWorkerStats;
  checkReady?: () => Promise<boolean>;
}

export class WorkerHealthServer {
  private readonly port: number;
  private readonly host: string;
  private readonly workerId: string;
  private readonly getStats?: () => LessonEnrichmentWorkerStats;
  private readonly checkReady?: () => Promise<boolean>;
  private readonly startedAtMs = Date.now();

  private state: WorkerHealthState = 'starting';
  private server: http.Server | null = null;

  constructor(options: WorkerHealthServerOptions) {
    const envPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
    const resolvedPort =
      options.port !== undefined
        ? options.port
        : Number.isFinite(envPort)
          ? envPort
          : 3001;
    this.port = Math.max(0, Math.floor(resolvedPort));
    this.host =
      options.host?.trim() ||
      process.env.WORKER_HEALTH_HOST?.trim() ||
      '0.0.0.0';
    this.workerId = options.workerId;
    this.getStats = options.getStats;
    this.checkReady = options.checkReady;
  }

  getState(): WorkerHealthState {
    return this.state;
  }

  setState(next: WorkerHealthState): void {
    this.state = next;
  }

  getAddress(): { host: string; port: number } | null {
    const addr = this.server?.address();
    if (!addr || typeof addr === 'string') return null;
    return { host: addr.address, port: addr.port };
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    this.server = server;
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const pathname = (req.url ?? '/').split('?')[0];
    const basePayload = {
      service: 'skillforge-worker',
      workerId: this.workerId,
      state: this.state,
      uptimeMs: Date.now() - this.startedAtMs,
      ...(this.getStats ? { stats: this.getStats() } : {}),
    };

    if (req.method === 'GET' && pathname === '/healthz') {
      const alive =
        this.state === 'starting' ||
        this.state === 'ready' ||
        this.state === 'stopping';
      res.writeHead(alive ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: alive, ...basePayload }));
      return;
    }

    if (req.method === 'GET' && pathname === '/readyz') {
      let ready = this.state === 'ready';
      if (ready && this.checkReady) {
        try {
          ready = await this.checkReady();
        } catch {
          ready = false;
        }
      }
      res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: ready, ready, ...basePayload }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
