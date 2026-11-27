import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Play,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  LabExercise,
  LabFile,
  LabSubmission,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { renderInline, RichText } from '../common/RichText';

interface CodingLabsViewProps {
  workspace: WorkspaceSnapshot;
  onWorkspaceRefresh: () => Promise<void>;
}

interface ArchNode {
  id: string;
  label: string;
  kind: 'Gateway' | 'Service' | 'Database' | 'Queue' | 'Cache';
}

interface ArchEdge {
  from: string;
  to: string;
  protocol: string;
}

export function CodingLabsView({
  workspace,
  onWorkspaceRefresh,
}: CodingLabsViewProps) {
  const [studioTab, setStudioTab] = useState<'coding' | 'system_design'>(
    'coding'
  );
  const [instructionsOpen, setInstructionsOpen] = useState(false);

  const [exercises, setExercises] = useState<LabExercise[]>([]);
  const [selectedExerciseId, setSelectedExerciseId] = useState<string>('');
  const [files, setFiles] = useState<LabFile[]>([]);
  const [activeFileName, setActiveFileName] = useState<string>('');
  const [runningSandbox, setRunningSandbox] = useState(false);
  const [latestSubmission, setLatestSubmission] =
    useState<LabSubmission | null>(null);
  const [recentSubmissions, setRecentSubmissions] = useState<LabSubmission[]>(
    workspace.labSubmissions ?? []
  );
  const [reviewLoading, setReviewLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingExercises, setLoadingExercises] = useState(true);

  const [nodes, setNodes] = useState<ArchNode[]>([
    { id: 'n1', label: 'API Gateway', kind: 'Gateway' },
    { id: 'n2', label: 'Order Service', kind: 'Service' },
    { id: 'n3', label: 'PostgreSQL Primary', kind: 'Database' },
    { id: 'n4', label: 'Outbox Queue', kind: 'Queue' },
  ]);
  const [edges, setEdges] = useState<ArchEdge[]>([
    { from: 'API Gateway', to: 'Order Service', protocol: 'HTTPS / JWT' },
    { from: 'Order Service', to: 'PostgreSQL Primary', protocol: 'SQL TX' },
    { from: 'Order Service', to: 'Outbox Queue', protocol: 'Async Publish' },
  ]);
  const [newNodeLabel, setNewNodeLabel] = useState('');
  const [newNodeKind, setNewNodeKind] = useState<ArchNode['kind']>('Service');
  const [designNotes, setDesignNotes] = useState(
    'Order intake commits to PostgreSQL with an outbox table in the same local transaction before publishing asynchronously.'
  );
  const [designReview, setDesignReview] = useState<string | null>(null);
  const [designLoading, setDesignLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoadingExercises(true);
      try {
        const res = await apiClient.getLabExercises();
        if (cancelled) return;
        setExercises(res.exercises);
        setRecentSubmissions(res.recentSubmissions);
        if (res.exercises.length > 0 && !selectedExerciseId) {
          const first = res.exercises[0];
          setSelectedExerciseId(first.id);
          setFiles(first.starterFiles.map((f) => ({ ...f })));
          setActiveFileName(first.starterFiles[0]?.name ?? '');
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Failed to load coding labs.'
          );
        }
      } finally {
        if (!cancelled) setLoadingExercises(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeExercise = exercises.find((e) => e.id === selectedExerciseId);
  const activeFile = files.find((f) => f.name === activeFileName) ?? files[0];
  const activePath =
    workspace.learningPaths.find((p) => p.status === 'active') ??
    workspace.learningPaths[0];

  const handleSelectExercise = (ex: LabExercise) => {
    setSelectedExerciseId(ex.id);
    setFiles(ex.starterFiles.map((f) => ({ ...f })));
    setActiveFileName(ex.starterFiles[0]?.name ?? '');
    setLatestSubmission(null);
    setErrorMsg(null);
  };

  const updateFileContent = (content: string) => {
    if (!activeFile) return;
    setFiles((prev) =>
      prev.map((f) => (f.name === activeFile.name ? { ...f, content } : f))
    );
  };

  const handleRunInSandbox = async () => {
    if (!activeExercise || runningSandbox) return;
    setRunningSandbox(true);
    setErrorMsg(null);
    try {
      const explicitComp = activeExercise.competencyId
        ? workspace.competencies.find(
            (c) => c.id === activeExercise.competencyId
          )
        : undefined;
      const activePathMatches =
        !explicitComp && activeExercise.competencyCode && activePath?.id
          ? workspace.competencies.filter(
              (c) =>
                c.learningPathId === activePath.id &&
                c.code === activeExercise.competencyCode
            )
          : [];
      const matchedComp =
        explicitComp ??
        (activePathMatches.length === 1 ? activePathMatches[0] : undefined);

      const resp = await apiClient.runLabSubmission({
        exerciseId: activeExercise.id,
        exerciseTitle: activeExercise.title,
        language: activeExercise.language,
        files,
        learningPathId: matchedComp?.learningPathId ?? activePath?.id,
        competencyId: matchedComp?.id,
      });

      setLatestSubmission(resp.submission);
      setRecentSubmissions((prev) => [resp.submission, ...prev].slice(0, 12));
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Sandbox execution failed.'
      );
    } finally {
      setRunningSandbox(false);
    }
  };

  const handleRequestAdvisoryReview = async () => {
    if (!latestSubmission || reviewLoading) return;
    setReviewLoading(true);
    setErrorMsg(null);
    try {
      const resp = await apiClient.requestLabAdvisoryReview(
        latestSubmission.id
      );
      setLatestSubmission(resp.submission);
      setRecentSubmissions((prev) =>
        prev.map((s) => (s.id === resp.submission.id ? resp.submission : s))
      );
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Advisory AI review failed.'
      );
    } finally {
      setReviewLoading(false);
    }
  };

  const handleAddNode = (e: React.FormEvent) => {
    e.preventDefault();
    const label = newNodeLabel.trim();
    if (!label) return;
    setNodes((prev) => [
      ...prev,
      { id: `n-${Date.now()}`, label, kind: newNodeKind },
    ]);
    if (nodes.length > 0) {
      setEdges((prev) => [
        ...prev,
        {
          from: nodes[nodes.length - 1].label,
          to: label,
          protocol: 'RPC / Event',
        },
      ]);
    }
    setNewNodeLabel('');
  };

  const handleReviewArchitecture = async () => {
    setDesignLoading(true);
    setErrorMsg(null);
    const artifact = `Components:\n${nodes
      .map((n) => `- [${n.kind}] ${n.label}`)
      .join('\n')}\n\nConnections:\n${edges
      .map((e) => `- ${e.from} -> ${e.to} (${e.protocol})`)
      .join('\n')}\n\nArchitectural Notes:\n${designNotes}`;

    try {
      const resp = await apiClient.sendMentorMessage({
        contextType: 'lab_review',
        mode: 'review',
        message:
          'Evaluate this system architecture against scalability, single points of failure, consistency trade-offs, and bottlenecks.',
        codeOrArtifact: artifact,
        learningPathId: activePath?.id,
      });
      setDesignReview(resp.reply);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Architecture review failed.'
      );
    } finally {
      setDesignLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Coding Labs
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Write and run solutions against automated tests.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Lab environment mode"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/8 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'coding'}
            onClick={() => setStudioTab('coding')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              studioTab === 'coding'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Code Sandbox
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'system_design'}
            onClick={() => setStudioTab('system_design')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              studioTab === 'system_design'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Architecture Sketch
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {studioTab === 'coding' ? (
        loadingExercises ? (
          <div className="p-8 rounded-xl border border-white/10 bg-[#111622] flex items-center gap-3 text-sm text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
            <span>Loading coding exercises...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Compact Challenge Picker */}
            <div className="lg:col-span-4 space-y-4">
              <div className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden">
                <div className="px-4 py-3 text-xs font-medium text-slate-400">
                  Challenges
                </div>
                {exercises.map((ex) => {
                  const active = ex.id === activeExercise?.id;
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => handleSelectExercise(ex)}
                      className={`w-full text-left px-4 py-3 transition-colors space-y-1 ${
                        active
                          ? 'bg-blue-600/15 text-white'
                          : 'text-slate-300 hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono uppercase text-blue-300">
                          {ex.language}
                        </span>
                        <span
                          className={
                            ex.runtimeSupported
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }
                        >
                          {ex.runtimeSupported ? 'Ready' : 'Unavailable'}
                        </span>
                      </div>
                      <div className="text-sm font-medium">{ex.title}</div>
                    </button>
                  );
                })}
              </div>

              {recentSubmissions.length > 0 && (
                <div className="rounded-xl border border-white/10 bg-[#111622] p-4 space-y-2.5">
                  <div className="text-xs font-medium text-slate-400">
                    Recent Runs
                  </div>
                  <div className="divide-y divide-white/6">
                    {recentSubmissions.slice(0, 3).map((sub) => (
                      <div
                        key={sub.id}
                        className="py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-slate-200 truncate">
                          {sub.exerciseTitle}
                        </span>
                        <span
                          className={`font-mono shrink-0 ${
                            sub.executionResult.passed
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {sub.executionResult.passedTests}/
                          {sub.executionResult.totalTests}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Main Panel: Concise Brief + Editor + Results */}
            <div className="lg:col-span-8 space-y-4">
              {activeExercise && (
                <div className="p-4 rounded-xl border border-white/10 bg-[#111622] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-base font-semibold text-white">
                      {activeExercise.title}
                    </h2>
                    <button
                      type="button"
                      aria-expanded={instructionsOpen}
                      onClick={() => setInstructionsOpen((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
                    >
                      <span>
                        {instructionsOpen ? 'Hide Instructions' : 'Instructions'}
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${
                          instructionsOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  </div>

                  <p className="text-xs text-slate-300 leading-relaxed">
                    {activeExercise.description}
                  </p>

                  {instructionsOpen && (
                    <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1.5 pt-1 border-t border-white/8">
                      {activeExercise.instructions.map((inst, idx) => (
                        <li key={idx}>{renderInline(inst)}</li>
                      ))}
                    </ul>
                  )}

                  {!activeExercise.runtimeSupported && (
                    <div className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] text-xs text-amber-200 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        {activeExercise.unavailableReason ||
                          `Runtime for ${activeExercise.language} is unavailable in this environment.`}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Editor */}
              <div className="rounded-xl border border-white/10 bg-[#111622] overflow-hidden">
                <div className="px-4 py-3 border-b border-white/8 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {files.map((f) => (
                      <button
                        key={f.name}
                        type="button"
                        onClick={() => setActiveFileName(f.name)}
                        className={`px-2.5 py-1 rounded text-xs font-mono transition-colors ${
                          f.name === activeFile?.name
                            ? 'bg-blue-600/20 text-blue-200 border border-blue-500/35'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRunInSandbox}
                      disabled={runningSandbox || !activeExercise}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
                    >
                      {runningSandbox ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Running...</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          <span>Run in Isolated Sandbox</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleRequestAdvisoryReview}
                      disabled={!latestSubmission || reviewLoading}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-40 text-slate-200 text-xs font-medium whitespace-nowrap"
                    >
                      {reviewLoading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Reviewing...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                          <span>AI Review</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <label htmlFor="lab-code-editor" className="sr-only">
                  Code editor for {activeFile?.name ?? 'solution'}
                </label>
                <textarea
                  id="lab-code-editor"
                  rows={14}
                  value={activeFile?.content ?? ''}
                  onChange={(e) => updateFileContent(e.target.value)}
                  spellCheck={false}
                  className="w-full bg-[#090C11] p-4 font-mono text-[13px] leading-relaxed text-slate-200 focus:outline-none"
                />
              </div>

              {/* Execution Output */}
              {latestSubmission && (
                <div className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      {latestSubmission.executionResult.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : latestSubmission.executionResult.status ===
                          'security_blocked' ||
                        latestSubmission.executionResult.status ===
                          'unavailable_runtime' ? (
                        <ShieldAlert className="w-4 h-4 text-amber-400" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-400" />
                      )}
                      <span className="text-sm font-semibold text-white">
                        Execution Status:{' '}
                        <span className="font-mono">
                          {latestSubmission.executionResult.status}
                        </span>
                      </span>
                    </div>

                    <span className="font-mono text-xs text-slate-300 tabular-nums">
                      {latestSubmission.executionResult.passedTests}/
                      {latestSubmission.executionResult.totalTests} tests passed ·{' '}
                      {latestSubmission.executionResult.durationMs}ms
                    </span>
                  </div>

                  {latestSubmission.executionResult.blockedReason && (
                    <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200">
                      {latestSubmission.executionResult.blockedReason}
                    </div>
                  )}

                  {latestSubmission.executionResult.testResults.length > 0 && (
                    <div className="divide-y divide-white/8">
                      {latestSubmission.executionResult.testResults.map(
                        (tr, idx) => (
                          <div
                            key={idx}
                            className="py-2.5 flex items-start justify-between gap-3 text-xs"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              {tr.passed ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                              )}
                              <div>
                                <div className="font-medium text-slate-200">
                                  {tr.name}
                                </div>
                                {tr.message && (
                                  <div className="text-slate-400 font-mono text-xs mt-0.5">
                                    {tr.message}
                                  </div>
                                )}
                              </div>
                            </div>
                            <span className="font-mono text-xs text-slate-500 shrink-0">
                              {tr.durationMs}ms
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {(latestSubmission.executionResult.stdout ||
                    latestSubmission.executionResult.stderr) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      {latestSubmission.executionResult.stdout && (
                        <div className="p-3 rounded-lg border border-white/8 bg-[#090C11]">
                          <div className="text-xs text-slate-400 mb-1">
                            stdout
                          </div>
                          <pre className="font-mono text-slate-200 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                            {latestSubmission.executionResult.stdout}
                          </pre>
                        </div>
                      )}
                      {latestSubmission.executionResult.stderr && (
                        <div className="p-3 rounded-lg border border-red-500/20 bg-[#090C11]">
                          <div className="text-xs text-red-300 mb-1">
                            stderr
                          </div>
                          <pre className="font-mono text-red-200 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                            {latestSubmission.executionResult.stderr}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {latestSubmission?.aiAdvisoryReview && (
                <div className="p-5 rounded-xl border border-blue-500/25 bg-[#111622] space-y-2">
                  <div className="text-xs font-medium text-blue-300">
                    Advisory AI Review
                  </div>
                  <RichText text={latestSubmission.aiAdvisoryReview} />
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 p-5 rounded-xl border border-white/10 bg-[#111622] space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Components
              </h2>
              <span className="text-xs text-slate-400 tabular-nums">
                {nodes.length} nodes · {edges.length} links
              </span>
            </div>

            <form onSubmit={handleAddNode} className="flex flex-wrap gap-2">
              <label htmlFor="arch-node-label" className="sr-only">
                Component name
              </label>
              <input
                id="arch-node-label"
                type="text"
                value={newNodeLabel}
                onChange={(e) => setNewNodeLabel(e.target.value)}
                placeholder="Add component (e.g., Redis Rate Limiter)..."
                className="flex-1 min-w-[180px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
              <label htmlFor="arch-node-kind" className="sr-only">
                Component type
              </label>
              <select
                id="arch-node-kind"
                value={newNodeKind}
                onChange={(e) =>
                  setNewNodeKind(e.target.value as ArchNode['kind'])
                }
                className="rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                <option value="Gateway">Gateway</option>
                <option value="Service">Service</option>
                <option value="Database">Database</option>
                <option value="Queue">Queue</option>
                <option value="Cache">Cache</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-100 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </form>

            <div className="divide-y divide-white/8">
              {nodes.map((node) => (
                <div
                  key={node.id}
                  className="py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="text-sm text-white">
                    <span className="text-xs font-mono text-blue-400 mr-2">
                      {node.kind}
                    </span>
                    {node.label}
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${node.label}`}
                    onClick={() => {
                      setNodes((prev) => prev.filter((n) => n.id !== node.id));
                      setEdges((prev) =>
                        prev.filter(
                          (e) => e.from !== node.label && e.to !== node.label
                        )
                      );
                    }}
                    className="p-1.5 text-slate-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
            <h2 className="font-display text-base font-semibold text-white">
              Design Notes &amp; Critique
            </h2>
            <textarea
              id="arch-decision-notes"
              aria-label="Architecture notes"
              rows={4}
              value={designNotes}
              onChange={(e) => setDesignNotes(e.target.value)}
              className="w-full rounded-lg bg-[#0B0E14] border border-white/12 p-3 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            />

            <button
              type="button"
              onClick={handleReviewArchitecture}
              disabled={designLoading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium"
            >
              {designLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Reviewing...</span>
                </>
              ) : (
                <span>Get AI Critique</span>
              )}
            </button>

            {designReview && (
              <div className="pt-4 border-t border-white/8 space-y-2">
                <RichText text={designReview} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
