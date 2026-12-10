import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  Assessment,
  Competency,
  DiagnosticTurnResponse,
  LearningPath,
  TopicCoverageReport,
} from '../../../shared/types';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

const ExpectedTopicsSchema = z.object({
  essentialTopics: z.array(z.string().trim().min(1).max(160)).min(1).max(20),
  enrichmentTopics: z.array(z.string().trim().min(1).max(160)).max(12),
});

export interface DomainCoverageDescriptor {
  matchPatterns: string[];
  essentialTopics: string[];
  enrichmentTopics: string[];
  aliases: Record<string, string[]>;
}

/**
 * Extensible topic coverage registry. New technologies can register descriptors
 * at runtime via `registerDomainDescriptor` without hardcoding every domain;
 * unseen subjects automatically fall back to Gemini topic synthesis.
 */
const DOMAIN_DESCRIPTORS: DomainCoverageDescriptor[] = [
  {
    matchPatterns: ['asp.net', 'aspnet', 'asp net core'],
    essentialTopics: [
      'HTTP and REST',
      'Application structure',
      'Routing',
      'Dependency injection',
      'Middleware',
      'Configuration',
      'Validation',
      'EF Core',
      'Authentication and authorization',
      'Testing',
      'Deployment',
    ],
    enrichmentTopics: ['OpenTelemetry', 'Request throttling', 'gRPC or SignalR'],
    aliases: {
      'http and rest': ['http', 'rest', 'status code', 'restful', 'openapi', 'minimal api', 'endpoint'],
      'application structure': ['program.cs', 'hosting', 'application structure', 'project structure', 'startup', 'minimal api'],
      routing: ['routing', 'route', 'endpoint', 'mapget', 'controller'],
      'dependency injection': ['dependency injection', 'di', 'ioc', 'service lifetime', 'scoped', 'singleton', 'transient'],
      middleware: ['middleware', 'request pipeline', 'short-circuit'],
      configuration: ['configuration', 'appsettings', 'ioptions', 'options pattern', 'environment variable'],
      validation: ['validation', 'data annotations', 'fluentvalidation', 'model binding', 'problemdetails'],
      'ef core': ['ef core', 'entity framework', 'dbcontext', 'migration', 'orm', 'linq'],
      'authentication and authorization': ['authentication', 'authorization', 'jwt', 'bearer', 'rbac', 'policy', 'identity'],
      testing: ['testing', 'integration test', 'webapplicationfactory', 'unit test', 'xunit'],
      deployment: ['deployment', 'docker', 'container', 'production', 'health check', 'observability', 'ci/cd'],
    },
  },
  {
    matchPatterns: ['kubernetes', 'k8s'],
    essentialTopics: [
      'Container orchestration fundamentals',
      'Architecture',
      'Pods',
      'Deployments',
      'Services',
      'ConfigMaps and Secrets',
      'Storage',
      'Networking',
      'Health checks',
      'Scaling',
      'Troubleshooting',
      'Production operations',
    ],
    enrichmentTopics: ['Helm and GitOps', 'Custom Resource Definitions', 'Service mesh'],
    aliases: {
      'container orchestration fundamentals': ['orchestration', 'declarative', 'reconciliation', 'control loop', 'scheduling'],
      architecture: ['control plane', 'api server', 'etcd', 'scheduler', 'kubelet', 'architecture', 'node'],
      pods: ['pod', 'pods', 'sidecar', 'init container'],
      deployments: ['deployment', 'deployments', 'replicaset', 'rolling update', 'rollback'],
      services: ['service', 'clusterip', 'nodeport', 'loadbalancer', 'ingress', 'kube-proxy'],
      'configmaps and secrets': ['configmap', 'secret', 'secrets', 'envfrom', 'mounted volume'],
      storage: ['persistentvolume', 'pvc', 'pv', 'storageclass', 'statefulset', 'volume'],
      networking: ['cni', 'networkpolicy', 'network policy', 'dns', 'coredns', 'pod networking', 'ingress'],
      'health checks': ['liveness', 'readiness', 'startup probe', 'probe', 'health check'],
      scaling: ['hpa', 'horizontal pod autoscaler', 'autoscaling', 'resource request', 'limit'],
      troubleshooting: ['troubleshooting', 'kubectl describe', 'kubectl logs', 'crashloopbackoff', 'evicted', 'debug'],
      'production operations': ['rbac', 'namespace', 'quota', 'gitops', 'helm', 'observability', 'production'],
    },
  },
  {
    matchPatterns: ['system design', 'distributed architecture'],
    essentialTopics: [
      'Requirements gathering',
      'Functional and non-functional requirements',
      'Capacity estimation',
      'API design',
      'Data modelling',
      'Caching',
      'Queues',
      'Distributed systems',
      'Scalability',
      'Reliability',
      'Trade-offs',
      'Architecture documentation',
    ],
    enrichmentTopics: ['Multi-region active-active', 'CQRS and event sourcing'],
    aliases: {
      'requirements gathering': ['requirements gathering', 'clarify', 'scope', 'stakeholder', 'constraints'],
      'functional and non-functional requirements': ['functional', 'non-functional', 'sla', 'slo', 'latency', 'availability'],
      'capacity estimation': ['capacity estimation', 'qps', 'throughput', 'bandwidth', 'storage estimation', 'back-of-the-envelope'],
      'api design': ['api design', 'contract', 'pagination', 'idempotency', 'versioning', 'rate limit'],
      'data modelling': ['data model', 'data modelling', 'schema', 'sql', 'nosql', 'partitioning', 'sharding', 'indexing'],
      caching: ['cache', 'caching', 'redis', 'eviction', 'cache-aside', 'write-through', 'ttl'],
      queues: ['queue', 'message broker', 'kafka', 'rabbitmq', 'async', 'dead letter', 'backpressure'],
      'distributed systems': ['distributed', 'consensus', 'cap theorem', 'replication', 'consistent hashing', 'quorum'],
      scalability: ['scalability', 'horizontal scaling', 'load balancing', 'sharding', 'stateless'],
      reliability: ['reliability', 'fault tolerance', 'circuit breaker', 'retry', 'failover', 'redundancy'],
      'trade-offs': ['trade-off', 'tradeoff', 'consistency vs availability', 'latency vs durability'],
      'architecture documentation': ['architecture documentation', 'adr', 'c4', 'diagram', 'design doc', 'rfc'],
    },
  },
  {
    matchPatterns: ['fastapi'],
    essentialTopics: [
      'HTTP and ASGI fundamentals',
      'Routing and path operations',
      'Pydantic request and response validation',
      'Dependency injection',
      'Async concurrency and background tasks',
      'Streaming and SSE responses',
      'LLM and AI model integration',
      'Error handling and middleware',
      'Authentication and request throttling',
      'Testing with TestClient and pytest',
      'Containerization and deployment',
    ],
    enrichmentTopics: [
      'Structured outputs and tool calling',
      'OpenTelemetry observability',
      'Caching and task queues',
    ],
    aliases: {
      'http and asgi fundamentals': ['asgi', 'uvicorn', 'starlette', 'http', 'rest', 'openapi', 'swagger'],
      'routing and path operations': ['routing', 'route', 'path operation', 'apirouter', 'endpoint', 'query parameter'],
      'pydantic request and response validation': ['pydantic', 'basemodel', 'validation', 'response_model', 'schema', '422'],
      'dependency injection': ['dependency injection', 'depends', 'di', 'lifespan', 'yield'],
      'async concurrency and background tasks': ['async', 'await', 'asyncio', 'backgroundtasks', 'concurrency', 'event loop', 'worker'],
      'streaming and sse responses': ['streaming', 'streamingresponse', 'sse', 'server-sent events', 'websocket', 'generator'],
      'llm and ai model integration': ['llm', 'ai', 'inference', 'model', 'openai', 'anthropic', 'gemini', 'embeddings', 'rag', 'pytorch', 'huggingface'],
      'error handling and middleware': ['middleware', 'httpexception', 'exception handler', 'cors', 'error handling', 'logging'],
      'authentication and request throttling': ['auth', 'authentication', 'authorization', 'oauth2', 'jwt', 'api key', 'throttling', 'quota', 'rate limit', 'security'],
      'testing with testclient and pytest': ['pytest', 'testclient', 'httpx', 'asyncclient', 'testing', 'mock'],
      'containerization and deployment': ['docker', 'container', 'gunicorn', 'uvicorn', 'deployment', 'health check', 'production', 'ci/cd'],
    },
  },
  {
    matchPatterns: ['python for ai', 'ai engineering'],
    essentialTopics: [
      'Python fundamentals',
      'Virtual environments',
      'Package management',
      'Data structures',
      'APIs',
      'Async programming',
      'Data handling',
      'LLM and AI API integration',
      'Structured outputs',
      'Function calling',
      'Embeddings',
      'RAG',
      'Evaluation and deployment',
    ],
    enrichmentTopics: ['Agentic guardrails', 'Prompt caching and batching'],
    aliases: {
      'python fundamentals': ['python', 'syntax', 'type hint', 'function', 'control flow', 'idiom'],
      'virtual environments': ['virtual environment', 'venv', 'conda', 'virtualenv', 'isolation'],
      'package management': ['pip', 'uv', 'poetry', 'pyproject.toml', 'dependency', 'package management'],
      'data structures': ['list', 'dict', 'set', 'tuple', 'dataclass', 'pydantic', 'comprehension', 'data structure'],
      apis: ['fastapi', 'httpx', 'http client', 'rest api', 'api integration', 'endpoint'],
      'async programming': ['asyncio', 'async', 'await', 'concurrency', 'event loop', 'semaphore'],
      'data handling': ['json', 'pandas', 'streaming', 'token', 'chunking', 'preprocessing', 'validation'],
      'llm and ai api integration': ['llm', 'openai', 'anthropic', 'gemini', 'openrouter', 'sdk', 'chat completions', 'generate_content', 'system instruction', 'model api'],
      'structured outputs': ['structured output', 'response_schema', 'json schema', 'pydantic', 'deterministic parsing'],
      'function calling': ['function calling', 'tool calling', 'tool use', 'function declaration'],
      embeddings: ['embedding', 'embeddings', 'vector', 'cosine similarity', 'semantic search'],
      rag: ['rag', 'retrieval', 'vector database', 'pgvector', 'chunk', 'grounding', 'rerank'],
      'evaluation and deployment': ['eval', 'evaluation', 'observability', 'latency', 'guardrail', 'deployment', 'production'],
    },
  },
  {
    matchPatterns: ['computer networking', 'networking'],
    essentialTopics: [
      'Network fundamentals',
      'OSI and TCP/IP models',
      'IP addressing',
      'Subnetting',
      'DNS',
      'DHCP',
      'Routing',
      'Switching',
      'TCP and UDP',
      'Firewalls',
      'Troubleshooting',
    ],
    enrichmentTopics: ['BGP peering', 'TLS handshake deep dive'],
    aliases: {
      'network fundamentals': ['packet', 'frame', 'bandwidth', 'latency', 'encapsulation', 'topology'],
      'osi and tcp/ip models': ['osi', 'tcp/ip', 'layer 2', 'layer 3', 'layer 4', 'layer 7', 'protocol stack'],
      'ip addressing': ['ipv4', 'ipv6', 'ip address', 'cidr', 'private ip', 'nat', 'loopback'],
      subnetting: ['subnet', 'subnetting', 'subnet mask', 'cidr', 'broadcast', 'network id'],
      dns: ['dns', 'a record', 'cname', 'resolver', 'authoritative', 'ttl'],
      dhcp: ['dhcp', 'dora', 'lease', 'ip allocation'],
      routing: ['routing', 'router', 'routing table', 'default gateway', 'bgp', 'ospf', 'hop'],
      switching: ['switching', 'switch', 'mac address', 'arp', 'vlan', 'ethernet'],
      'tcp and udp': ['tcp', 'udp', 'three-way handshake', 'syn', 'ack', 'retransmission', 'flow control'],
      firewalls: ['firewall', 'acl', 'stateful', 'stateless', 'port', 'ingress', 'egress'],
      troubleshooting: ['troubleshooting', 'ping', 'traceroute', 'dig', 'nslookup', 'tcpdump', 'wireshark', 'packet capture'],
    },
  },
  {
    matchPatterns: ['threat modeling', 'cybersecurity', 'incident response'],
    essentialTopics: [
      'Trust boundaries',
      'STRIDE threat modeling',
      'Attack surface analysis',
      'Risk matrix',
      'Defense in depth',
      'Least privilege',
      'Incident response',
      'Containment and recovery',
      'Post-incident review',
    ],
    enrichmentTopics: ['PASTA methodology', 'Tabletop exercises'],
    aliases: {
      'trust boundaries': ['trust boundary', 'trust boundaries', 'data flow diagram', 'dfd'],
      'stride threat modeling': ['stride', 'spoofing', 'tampering', 'repudiation', 'elevation of privilege'],
      'attack surface analysis': ['attack surface', 'entry point', 'exposure'],
      'risk matrix': ['risk matrix', 'likelihood', 'impact', 'blast radius', 'cvss', 'risk register'],
      'defense in depth': ['defense in depth', 'layered control', 'compensating control'],
      'least privilege': ['least privilege', 'rbac', 'zero trust', 'iam'],
      'incident response': ['incident response', 'triage', 'playbook', 'escalation'],
      'containment and recovery': ['containment', 'eradication', 'recovery', 'quarantine'],
      'post-incident review': ['post-incident', 'postmortem', 'blameless', 'lessons learned'],
    },
  },
  {
    matchPatterns: ['golang', 'go distributed', 'go microservices', 'go systems'],
    essentialTopics: [
      'Go tooling and modules',
      'Interfaces and composition',
      'Error handling',
      'Goroutines and channels',
      'Context cancellation',
      'Concurrency safety and race detection',
      'HTTP servers and middleware',
      'Database access and pooling',
      'Testing and benchmarking',
      'Observability and graceful shutdown',
    ],
    enrichmentTopics: ['pprof profiling', 'gRPC streaming'],
    aliases: {
      'go tooling and modules': ['go.mod', 'go mod', 'module', 'package', 'go vet'],
      'interfaces and composition': ['interface', 'embedding', 'composition', 'struct', 'duck typing'],
      'error handling': ['errors.is', 'errors.as', 'fmt.errorf', '%w', 'sentinel error', 'error wrapping'],
      'goroutines and channels': ['goroutine', 'channel', 'select', 'buffered', 'worker pool'],
      'context cancellation': ['context.context', 'context.withcancel', 'withtimeout', 'deadline', 'cancellation'],
      'concurrency safety and race detection': ['sync.mutex', 'rwmutex', 'errgroup', '-race', 'race detector', 'atomic'],
      'http servers and middleware': ['net/http', 'http.handler', 'servemux', 'middleware', 'timeouts'],
      'database access and pooling': ['database/sql', 'pgx', 'connection pool', 'transaction', 'prepared'],
      'testing and benchmarking': ['testing.t', 'table-driven', 'httptest', 'benchmark', 't.parallel'],
      'observability and graceful shutdown': ['slog', 'signal.notifycontext', 'graceful shutdown', 'metrics', 'tracing'],
    },
  },
  {
    matchPatterns: ['postgresql', 'postgres internals', 'postgres'],
    essentialTopics: [
      'Storage pages and tuples',
      'MVCC and vacuum',
      'Transaction isolation levels',
      'Locking and deadlocks',
      'B-Tree and GIN indexes',
      'Query planner and EXPLAIN ANALYZE',
      'Joins and execution nodes',
      'Connection pooling',
      'Partitioning',
      'Backup and replication',
    ],
    enrichmentTopics: ['pgvector indexing', 'Logical replication'],
    aliases: {
      'storage pages and tuples': ['heap', 'page', '8kb', 'tuple', 'ctid', 'toast'],
      'mvcc and vacuum': ['mvcc', 'xmin', 'xmax', 'autovacuum', 'vacuum', 'bloat', 'dead tuple', 'transaction id wraparound'],
      'transaction isolation levels': ['read committed', 'repeatable read', 'serializable', 'ssi', 'phantom', 'snapshot'],
      'locking and deadlocks': ['row lock', 'for update', 'advisory lock', 'deadlock', 'access share', 'lock queue'],
      'b-tree and gin indexes': ['b-tree', 'btree', 'gin', 'gist', 'covering index', 'partial index', 'index-only scan'],
      'query planner and explain analyze': ['explain analyze', 'cost', 'cardinality', 'seq scan', 'index scan', 'statistics', 'analyze'],
      'joins and execution nodes': ['hash join', 'nested loop', 'merge join', 'sort', 'bitmap heap scan'],
      'connection pooling': ['pgbouncer', 'transaction pooling', 'session pooling', 'max_connections', 'connection pool'],
      partitioning: ['partition', 'range partitioning', 'declarative partitioning', 'partition pruning'],
      'backup and replication': ['wal', 'write-ahead log', 'pg_basebackup', 'streaming replication', 'pitr'],
    },
  },
];

export function registerDomainDescriptor(descriptor: DomainCoverageDescriptor): void {
  DOMAIN_DESCRIPTORS.push(descriptor);
}

export function normalizeCoverageText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findMatchingDomainDescriptor(
  subjectAndGoal: string
): DomainCoverageDescriptor | null {
  const norm = normalizeCoverageText(subjectAndGoal);
  return (
    DOMAIN_DESCRIPTORS.find((d) =>
      d.matchPatterns.some((pat) => norm.includes(normalizeCoverageText(pat)))
    ) ?? null
  );
}

export function matchTopicInCorpus(
  corpus: string,
  topic: string,
  extraAliases?: Record<string, string[]>
): boolean {
  const normTopic = normalizeCoverageText(topic);
  if (!normTopic) return false;
  if (corpus.includes(normTopic)) return true;

  const extra = extraAliases?.[normTopic];
  if (extra && extra.some((a) => corpus.includes(normalizeCoverageText(a)))) {
    return true;
  }

  for (const desc of DOMAIN_DESCRIPTORS) {
    const descAliases = desc.aliases[normTopic];
    if (descAliases && descAliases.some((a) => corpus.includes(normalizeCoverageText(a)))) {
      return true;
    }
  }

  const tokens = normTopic.split(' ').filter((t) => t.length >= 3);
  if (tokens.length === 0) return false;
  const matched = tokens.filter((t) => corpus.includes(t));
  return matched.length >= Math.ceil(tokens.length * 0.7);
}

export function buildPathCorpus(
  learningPath: LearningPath,
  competencies: Competency[],
  assessments: Assessment[]
): string {
  const parts: string[] = [
    learningPath.title,
    learningPath.subject,
    learningPath.overallObjective,
    ...learningPath.prerequisites.map((p) => `${p.title} ${p.description}`),
    ...learningPath.completionCriteria,
    ...competencies.map((c) => `${c.code} ${c.title} ${c.description}`),
    ...learningPath.projects.map(
      (pr) =>
        `${pr.title} ${pr.description} ${pr.realWorldScenario} ${pr.requirements.join(' ')}`
    ),
    ...assessments.map(
      (a) =>
        `${a.title} ${a.questions.map((q) => `${q.prompt} ${q.expectedCriteria.join(' ')}`).join(' ')}`
    ),
  ];

  for (const ms of learningPath.milestones) {
    parts.push(ms.title, ms.outcome, ...ms.completionCriteria);
    for (const mod of ms.modules) {
      parts.push(
        mod.title,
        mod.rationale,
        mod.practicalAssignment.title,
        mod.practicalAssignment.scenario,
        ...mod.practicalAssignment.deliverables,
        ...mod.practicalAssignment.acceptanceCriteria
      );
      for (const les of mod.lessons) {
        parts.push(
          les.title,
          les.motivation,
          les.conceptualExplanation,
          les.internalMechanics,
          les.practicalDemonstration,
          les.summary,
          ...les.objectives.map((o) => `${o.statement} ${o.measurableCriteria}`),
          ...les.prerequisites,
          ...les.acceptanceCriteria,
          ...les.exercises.map(
            (e) => `${e.title} ${e.prompt} ${e.acceptanceCriteria.join(' ')}`
          )
        );
      }
    }
  }

  return normalizeCoverageText(parts.join(' '));
}

export function buildOutlineCorpus(outline: {
  title: string;
  subject: string;
  overallObjective: string;
  competencies: { code: string; title: string; description: string }[];
  milestones: {
    title: string;
    outcome: string;
    modules: {
      title: string;
      rationale: string;
      practicalAssignmentTitle: string;
      practicalAssignmentScenario: string;
      lessonOutlines: { title: string; objectiveStatement: string; keyTopics: string[] }[];
    }[];
  }[];
}): string {
  const parts: string[] = [
    outline.title,
    outline.subject,
    outline.overallObjective,
    ...outline.competencies.map((c) => `${c.code} ${c.title} ${c.description}`),
  ];
  for (const ms of outline.milestones) {
    parts.push(ms.title, ms.outcome);
    for (const mod of ms.modules) {
      parts.push(
        mod.title,
        mod.rationale,
        mod.practicalAssignmentTitle,
        mod.practicalAssignmentScenario
      );
      for (const l of mod.lessonOutlines) {
        parts.push(l.title, l.objectiveStatement, ...l.keyTopics);
      }
    }
  }
  return normalizeCoverageText(parts.join(' '));
}

export async function synthesizeExpectedTopics(params: {
  subject: string;
  rawGoalPrompt: string;
  diagnosticProfile: DiagnosticTurnResponse['collectedProfile'];
  client?: GeminiClientLike;
}): Promise<{
  essentialTopics: string[];
  enrichmentTopics: string[];
  source: 'hybrid_synthesizer' | 'rubric_extension';
}> {
  const descriptor = findMatchingDomainDescriptor(
    `${params.subject} ${params.rawGoalPrompt}`
  );

  // Use known domain baseline if matched, and augment/verify with Gemini when available;
  // for novel subjects, Gemini synthesizes the complete essential vs enrichment split.
  try {
    const ai = params.client ?? getGeminiClient();
    const model = getModelForRole('research');

    const prompt = `Determine the expected technical topic checklist for a complete curriculum on:
- Subject: ${params.subject}
- Learner Goal: ${params.rawGoalPrompt}
- Current Experience: ${params.diagnosticProfile.currentExperience}
- Verified Band: ${params.diagnosticProfile.verifiedProficiencyBand || 'calibrated'}
- Desired Proficiency: ${params.diagnosticProfile.desiredProficiency}
- Required Practical Outcomes: ${params.diagnosticProfile.practicalOutcomes.join('; ')}

Return 8-12 ESSENTIAL topics (non-negotiable core concepts required for real practical competence) and 3-5 ENRICHMENT topics (optional deep-dives).`;

    const parsed = await executeWithZodValidation({
      operationName: 'SynthesizeExpectedTopics',
      schema: ExpectedTopicsSchema,
      generate: (correctionHint) =>
        withGeminiRetry(
          'SynthesizeExpectedTopics',
          () =>
            ai.models.generateContent({
              model,
              contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
              config: {
                systemInstruction:
                  'You are a Principal Curriculum Architect. Identify essential vs enrichment topics concisely (2-5 words each).',
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    essentialTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                    enrichmentTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['essentialTopics', 'enrichmentTopics'],
                },
              },
            }),
          2,
          30_000
        ),
    });

    const synthEssential = (parsed.essentialTopics ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    const synthEnrichment = (parsed.enrichmentTopics ?? [])
      .map((s) => s.trim())
      .filter(Boolean);

    if (descriptor) {
      // Combine authoritative descriptor baseline with any additional goal-specific essential topics
      const seen = new Set(descriptor.essentialTopics.map(normalizeCoverageText));
      const mergedEssential = [...descriptor.essentialTopics];
      for (const t of synthEssential) {
        if (!seen.has(normalizeCoverageText(t)) && mergedEssential.length < 14) {
          seen.add(normalizeCoverageText(t));
          mergedEssential.push(t);
        }
      }
      return {
        essentialTopics: mergedEssential,
        enrichmentTopics:
          descriptor.enrichmentTopics.length > 0
            ? descriptor.enrichmentTopics
            : synthEnrichment,
        source: 'hybrid_synthesizer',
      };
    }

    return {
      essentialTopics: synthEssential.slice(0, 12),
      enrichmentTopics: synthEnrichment.slice(0, 5),
      source: 'hybrid_synthesizer',
    };
  } catch {
    if (descriptor) {
      return {
        essentialTopics: descriptor.essentialTopics,
        enrichmentTopics: descriptor.enrichmentTopics,
        source: 'rubric_extension',
      };
    }
    // Deterministic fallback derived from practical outcomes
    return {
      essentialTopics: params.diagnosticProfile.practicalOutcomes
        .slice(0, 6)
        .map((o) => o.split(' ').slice(0, 4).join(' ')),
      enrichmentTopics: [],
      source: 'rubric_extension',
    };
  }
}

export function evaluateExpectedTopicCoverage(params: {
  subject: string;
  corpus: string;
  essentialTopics: string[];
  enrichmentTopics: string[];
  source: 'hybrid_synthesizer' | 'rubric_extension';
}): TopicCoverageReport {
  const coveredEssentialTopics = params.essentialTopics.filter((t) =>
    matchTopicInCorpus(params.corpus, t)
  );
  const missingEssentialTopics = params.essentialTopics.filter(
    (t) => !matchTopicInCorpus(params.corpus, t)
  );
  const coveredEnrichmentTopics = params.enrichmentTopics.filter((t) =>
    matchTopicInCorpus(params.corpus, t)
  );
  const coveragePercent =
    params.essentialTopics.length > 0
      ? Math.round(
          (coveredEssentialTopics.length / params.essentialTopics.length) * 100
        )
      : 100;

  return {
    subject: params.subject,
    essentialTopics: params.essentialTopics,
    enrichmentTopics: params.enrichmentTopics,
    coveredEssentialTopics,
    missingEssentialTopics,
    coveredEnrichmentTopics,
    coveragePercent,
    source: params.source,
    generatedAt: new Date().toISOString(),
  };
}
