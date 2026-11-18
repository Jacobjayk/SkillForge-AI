import { useState } from 'react';
import { ArrowRight, Search } from 'lucide-react';

interface ExploreSubjectsViewProps {
  onSelectSubjectPrompt: (prompt: string) => void;
}

type SubjectCategory =
  | 'All'
  | 'Programming'
  | 'Frameworks'
  | 'Cloud & DevOps'
  | 'System Design'
  | 'AI Engineering'
  | 'Infrastructure'
  | 'Math & Security';

interface SubjectBlueprint {
  id: string;
  title: string;
  category: Exclude<SubjectCategory, 'All'>;
  suitableFor: string;
  prerequisites: string;
  focus: string;
  outcome: string;
  starterPrompt: string;
}

const SUBJECT_CATALOG: SubjectBlueprint[] = [
  {
    id: 'subj-csharp-aspnet',
    title: 'ASP.NET Core & Minimal APIs',
    category: 'Frameworks',
    suitableFor: 'C# beginners to backend engineers',
    prerequisites: 'Basic C# syntax and HTTP concepts',
    focus: 'DI lifetimes, middleware ordering, data access, integration testing, and auth.',
    outcome: 'Build, test, and troubleshoot structured web APIs safely.',
    starterPrompt:
      'I want to become a proficient ASP.NET Core developer, starting from fundamentals and building, testing, securing, and deploying production APIs.',
  },
  {
    id: 'subj-go-systems',
    title: 'Go Systems & Concurrent Services',
    category: 'Programming',
    suitableFor: 'Developers moving into backend or systems engineering',
    prerequisites: 'Comfort with any imperative programming language',
    focus: 'Goroutines, context cancellation, channels vs mutexes, and HTTP servers.',
    outcome: 'Design race-free concurrent services with bounded resource usage.',
    starterPrompt:
      'Teach me Go systems programming from core idioms to building resilient, race-free concurrent microservices.',
  },
  {
    id: 'subj-k8s-ops',
    title: 'Kubernetes & Cluster Operations',
    category: 'Cloud & DevOps',
    suitableFor: 'Platform, DevOps, and backend engineers',
    prerequisites: 'Basic Linux CLI and container familiarity',
    focus: 'Pod scheduling, ingress, readiness probes, RBAC, and cluster debugging.',
    outcome: 'Deploy workloads safely and diagnose failing pods and networking.',
    starterPrompt:
      'I want to learn production Kubernetes operations, networking, RBAC security, and systematic cluster troubleshooting.',
  },
  {
    id: 'subj-sysdesign',
    title: 'Distributed System Design',
    category: 'System Design',
    suitableFor: 'Mid-level to senior software engineers',
    prerequisites: 'Experience building single-node web applications and SQL',
    focus: 'Partitioning, replication lag, idempotency, rate limiting, and failure modes.',
    outcome: 'Reason through consistency, latency, and scaling trade-offs clearly.',
    starterPrompt:
      'Help me master distributed system design, covering data partitioning, consensus trade-offs, queues, and fault tolerance.',
  },
  {
    id: 'subj-rag-agents',
    title: 'AI Engineering: RAG & Agents',
    category: 'AI Engineering',
    suitableFor: 'Application developers building LLM workflows',
    prerequisites: 'Intermediate TypeScript or Python programming',
    focus: 'Hybrid retrieval, chunking, vector indexing, tool calling, and evaluations.',
    outcome: 'Build grounded retrieval and tool-calling pipelines with measurable quality checks.',
    starterPrompt:
      'I want to learn production AI engineering: RAG retrieval pipelines, vector databases, tool-calling agents, and automated evaluations.',
  },
  {
    id: 'subj-postgres',
    title: 'PostgreSQL Internals & Tuning',
    category: 'Infrastructure',
    suitableFor: 'Backend engineers and database practitioners',
    prerequisites: 'Basic SQL queries and joins',
    focus: 'MVCC, B-tree vs GIN indexes, EXPLAIN ANALYZE, locks, and partitioning.',
    outcome: 'Diagnose slow queries and design concurrency-safe database schemas.',
    starterPrompt:
      'Teach me PostgreSQL internals, transaction isolation levels, indexing strategies, and query performance tuning.',
  },
  {
    id: 'subj-linux-net',
    title: 'Linux Networking & Diagnostics',
    category: 'Infrastructure',
    suitableFor: 'Developers, SREs, and systems learners',
    prerequisites: 'Basic command-line navigation',
    focus: 'Sockets, DNS resolution, firewalls, packet inspection, and TLS handshakes.',
    outcome: 'Trace connectivity, DNS, and TLS failures from first principles.',
    starterPrompt:
      'Build a hands-on learning path for Linux networking, DNS, TLS diagnostics, and production server troubleshooting.',
  },
  {
    id: 'subj-linear-algebra',
    title: 'Applied Linear Algebra & Probability',
    category: 'Math & Security',
    suitableFor: 'Learners building foundations for ML, graphics, or data',
    prerequisites: 'High-school algebra and basic functions',
    focus: 'Vector spaces, matrix transformations, eigenvalues, and conditional probability.',
    outcome: 'Solve systems of equations and reason rigorously with vector transformations.',
    starterPrompt:
      'Teach me applied linear algebra and probability from geometric intuition through matrix transformations, eigenvalues, and Bayes theorem.',
  },
  {
    id: 'subj-appsec',
    title: 'Application Security & Threat Modeling',
    category: 'Math & Security',
    suitableFor: 'Software engineers and security newcomers',
    prerequisites: 'Familiarity with web requests and authentication basics',
    focus: 'Threat modeling, least privilege, injection prevention, and cryptographic hygiene.',
    outcome: 'Identify architectural vulnerabilities and design defense-in-depth controls.',
    starterPrompt:
      'I want to learn practical application security: threat modeling, auth boundaries, injection prevention, and secure secrets handling.',
  },
];

const CATEGORIES: SubjectCategory[] = [
  'All',
  'Programming',
  'Frameworks',
  'Cloud & DevOps',
  'System Design',
  'AI Engineering',
  'Infrastructure',
  'Math & Security',
];

export function ExploreSubjectsView({
  onSelectSubjectPrompt,
}: ExploreSubjectsViewProps) {
  const [category, setCategory] = useState<SubjectCategory>('All');
  const [query, setQuery] = useState('');
  const [customSubject, setCustomSubject] = useState('');

  const visibleSubjects = SUBJECT_CATALOG.filter((s) => {
    const matchesCategory = category === 'All' || s.category === category;
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      s.title.toLowerCase().includes(q) ||
      s.focus.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.outcome.toLowerCase().includes(q);
    return matchesCategory && matchesQuery;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Explore Subjects
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Pick a structured subject or enter any topic — programming, systems, networking, math, or security — to tailor a path.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (customSubject.trim()) {
              onSelectSubjectPrompt(
                `I want to build practical competence in ${customSubject.trim()}.`
              );
            }
          }}
          className="flex gap-2 w-full md:w-auto"
        >
          <label htmlFor="custom-subject-input" className="sr-only">
            Enter custom subject
          </label>
          <input
            id="custom-subject-input"
            type="text"
            value={customSubject}
            onChange={(e) => setCustomSubject(e.target.value)}
            placeholder="Any topic (Rust, Linear Algebra, TCP/IP)..."
            className="flex-1 md:w-72 rounded-lg bg-[#111622] border border-white/12 px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!customSubject.trim()}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-medium whitespace-nowrap shrink-0"
          >
            Create Path
          </button>
        </form>
      </div>

      {/* Category Filter + Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="Subject categories"
          className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/8"
        >
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={category === cat}
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                category === cat
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-60">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="subject-search" className="sr-only">
            Search subjects
          </label>
          <input
            id="subject-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter catalog..."
            className="w-full rounded-lg bg-[#111622] border border-white/10 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {visibleSubjects.length === 0 ? (
        <div className="p-8 rounded-xl border border-white/10 bg-[#111622] text-center space-y-3">
          <p className="text-sm text-slate-300">
            No preset subjects match &quot;{query}&quot;. You can still generate a custom curriculum for it.
          </p>
          <button
            type="button"
            onClick={() =>
              onSelectSubjectPrompt(
                `I want to build practical mastery in ${query.trim() || 'systems engineering'}.`
              )
            }
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
          >
            Create Path for &quot;{query}&quot;
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleSubjects.map((subject) => (
            <div
              key={subject.id}
              className="p-5 rounded-xl border border-white/10 bg-[#111622] flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div>
                  <div className="text-xs text-slate-400">
                    {subject.category} · Pace set in diagnostic
                  </div>
                  <h2 className="font-display text-base font-semibold text-white mt-0.5">
                    {subject.title}
                  </h2>
                </div>

                <dl className="space-y-1.5 text-xs">
                  <div>
                    <dt className="inline text-slate-400">Covers: </dt>
                    <dd className="inline text-slate-300">{subject.focus}</dd>
                  </div>
                  <div>
                    <dt className="inline text-slate-400">For: </dt>
                    <dd className="inline text-slate-300">
                      {subject.suitableFor}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-slate-400">Assumes: </dt>
                    <dd className="inline text-slate-300">
                      {subject.prerequisites}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-slate-400">Outcome: </dt>
                    <dd className="inline text-slate-200">{subject.outcome}</dd>
                  </div>
                </dl>
              </div>

              <button
                type="button"
                onClick={() => onSelectSubjectPrompt(subject.starterPrompt)}
                className="inline-flex items-center justify-between gap-2 w-full px-3.5 py-2 rounded-lg border border-white/10 hover:border-blue-500/40 bg-white/[0.02] hover:bg-blue-600/10 text-xs font-medium text-slate-200 transition-colors"
              >
                <span>Tailor This Path</span>
                <ArrowRight className="w-3.5 h-3.5 text-blue-400" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
