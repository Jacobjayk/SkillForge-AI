import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  History,
  Lightbulb,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  LabExercise,
  LabFile,
  LabHintLevel,
  LabHintResponse,
  LabSubmission,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { renderInline, RichText } from '../common/RichText';
import { CodeIdeEditor } from '../labs/CodeIdeEditor';

interface CodingLabsViewProps {
  workspace: WorkspaceSnapshot;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenLesson?: (pathId: string, moduleId: string, lessonId: string) => void;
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
  onOpenLesson,
}: CodingLabsViewProps) {
  const [studioTab, setStudioTab] = useState<'coding' | 'system_design'>(
    'coding'
  );
  const [leftTab, setLeftTab] = useState<'instructions' | 'hints' | 'runs'>(
    'instructions'
  );
  const [consoleTab, setConsoleTab] = useState<'tests' | 'output' | 'review'>(
    'tests'
  );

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
  const [hints, setHints] = useState<LabHintResponse[]>([]);
  const [hintLoading, setHintLoading] = useState(false);
  const [hintQuestion, setHintQuestion] = useState('');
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
    setHints([]);
    setHintQuestion('');
    setLeftTab('instructions');
    setConsoleTab('tests');
    setErrorMsg(null);
  };

  const handleResetChallenge = () => {
    if (!activeExercise) return;
    setFiles(activeExercise.starterFiles.map((f) => ({ ...f })));
    setActiveFileName(activeExercise.starterFiles[0]?.name ?? '');
    setLatestSubmission(null);
    setHints([]);
    setHintQuestion('');
    setErrorMsg(null);
  };

  const handleRequestHint = async (level: LabHintLevel) => {
    if (!activeExercise || hintLoading) return;
    setHintLoading(true);
    setErrorMsg(null);
    setLeftTab('hints');
    try {
      const failedTestNames =
        latestSubmission?.executionResult.testResults
          .filter((t) => !t.passed)
          .map((t) => t.name) ?? [];
      const latestErrorOutput =
        latestSubmission?.executionResult.stderr ||
        latestSubmission?.executionResult.stdout ||
        undefined;

      const resp = await apiClient.requestLabHint({
        exerciseId: activeExercise.id,
        language: activeExercise.language,
        files,
        hintLevel: level,
        previousHints: hints.map((h) => `${h.title}: ${h.tip}`),
        failedTestNames,
        latestErrorOutput,
        learnerQuestion: hintQuestion.trim() || undefined,
      });
      setHints((prev) => [...prev, resp.hint]);
      setHintQuestion('');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to generate AI tip.'
      );
    } finally {
      setHintLoading(false);
    }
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
        assisted: hints.length > 0,
      });

      setLatestSubmission(resp.submission);
      setConsoleTab('tests');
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
      setConsoleTab('review');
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

  const activePathChallenges = activePath
    ? activePath.milestones.flatMap((ms) =>
        ms.modules.flatMap((mod) =>
          mod.lessons
            .filter((les) => les.exercises.length > 0)
            .map((les) => ({
              pathId: activePath.id,
              moduleId: mod.id,
              moduleTitle: mod.title,
              lessonId: les.id,
              lessonTitle: les.title,
              challengeTitle: les.exercises[0].title,
              completed: workspace.progressRecords.some(
                (r) => r.lessonId === les.id && r.completed
              ),
            }))
        )
      )
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Coding Labs
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Practice course challenges and standalone automated sandbox drills.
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
          <div className="space-y-4">
            {/* Active Course Challenges (from the learner's current learning path) */}
            {activePath && activePathChallenges.length > 0 && onOpenLesson && (
              <div className="p-4 rounded-xl border border-white/10 bg-[#111622] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-white">
                      Challenges from {activePath.title}
                    </h2>
                    <p className="text-xs text-slate-400">
                      Open any lesson&apos;s interactive challenge directly in Classroom.
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">
                    {activePathChallenges.length} challenge
                    {activePathChallenges.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                  {activePathChallenges.slice(0, 6).map((item) => (
                    <button
                      key={item.lessonId}
                      type="button"
                      onClick={() =>
                        onOpenLesson(item.pathId, item.moduleId, item.lessonId)
                      }
                      className="text-left p-3 rounded-lg border border-white/8 bg-[#0B0E14] hover:border-blue-500/40 hover:bg-blue-500/[0.05] transition-colors space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white truncate">
                          {item.challengeTitle}
                        </span>
                        {item.completed && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {item.lessonTitle}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Compact Standalone Sandbox Drill Selector Bar */}
            <div className="p-3 rounded-xl border border-white/10 bg-[#111622] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
                <label
                  htmlFor="lab-challenge-selector"
                  className="text-xs font-medium text-slate-400 whitespace-nowrap"
                >
                  Sandbox Drill
                </label>
                <select
                  id="lab-challenge-selector"
                  value={activeExercise?.id ?? ''}
                  onChange={(e) => {
                    const next = exercises.find((ex) => ex.id === e.target.value);
                    if (next) handleSelectExercise(next);
                  }}
                  className="flex-1 min-w-[220px] max-w-md px-3 py-1.5 rounded-lg bg-[#090C11] border border-white/12 text-xs font-medium text-white focus:outline-none focus:border-blue-500"
                >
                  {exercises.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      [{ex.language.toUpperCase()}] {ex.title}
                      {ex.runtimeSupported ? '' : ' (Runtime Unavailable)'}
                    </option>
                  ))}
                </select>
                {activeExercise && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] border ${
                      activeExercise.runtimeSupported
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    {activeExercise.runtimeSupported ? 'Sandbox Ready' : 'Runtime Unavailable'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                    hints.length > 0
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                      : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                  }`}
                  title={
                    hints.length > 0
                      ? 'AI tips were used during this attempt; passing runs are recorded as assisted evidence.'
                      : 'No AI tips used — passing runs count as independent evidence.'
                  }
                >
                  {hints.length > 0
                    ? `Assisted (${hints.length} tip${hints.length > 1 ? 's' : ''})`
                    : 'Independent Attempt'}
                </span>
                <button
                  type="button"
                  onClick={handleResetChallenge}
                  disabled={!activeExercise}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-300 disabled:opacity-40"
                  title="Reset code to starter files and clear hints for a fresh independent attempt"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Split-Pane Workbench: Left Instructions & AI Tips | Right IDE & Test Console */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* LEFT PANE: Challenge Instructions, Progressive AI Tips & Runs */}
              <div className="lg:col-span-5 rounded-xl border border-white/10 bg-[#111622] overflow-hidden flex flex-col">
                <div
                  role="tablist"
                  aria-label="Challenge pane tabs"
                  className="flex items-center border-b border-white/8 bg-[#0c1018] px-2 pt-2 gap-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'instructions'}
                    onClick={() => setLeftTab('instructions')}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                      leftTab === 'instructions'
                        ? 'border-blue-500 text-white bg-[#111622]'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Instructions</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'hints'}
                    onClick={() => setLeftTab('hints')}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                      leftTab === 'hints'
                        ? 'border-amber-400 text-white bg-[#111622]'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                    <span>AI Tips{hints.length > 0 ? ` (${hints.length})` : ''}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'runs'}
                    onClick={() => setLeftTab('runs')}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                      leftTab === 'runs'
                        ? 'border-blue-500 text-white bg-[#111622]'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>Runs ({recentSubmissions.length})</span>
                  </button>
                </div>

                <div className="p-5 space-y-4 max-h-[680px] overflow-y-auto">
                  {leftTab === 'instructions' && activeExercise && (
                    <>
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] uppercase px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                            {activeExercise.language}
                          </span>
                          {activeExercise.competencyCode && (
                            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white/5 text-slate-300 border border-white/10">
                              {activeExercise.competencyCode}
                            </span>
                          )}
                        </div>
                        <h2 className="font-display text-lg font-semibold text-white">
                          {activeExercise.title}
                        </h2>
                        <p className="text-xs text-slate-300 leading-relaxed">
                          {activeExercise.description}
                        </p>
                      </div>

                      <div className="space-y-2 pt-2 border-t border-white/8">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Challenge Requirements
                        </h3>
                        <ol className="list-decimal pl-5 text-xs text-slate-200 space-y-2 leading-relaxed">
                          {activeExercise.instructions.map((inst, idx) => (
                            <li key={idx}>{renderInline(inst)}</li>
                          ))}
                        </ol>
                      </div>

                      {!activeExercise.runtimeSupported && (
                        <div className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] text-xs text-amber-200 flex items-start gap-2">
                          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            {activeExercise.unavailableReason ||
                              `Runtime for ${activeExercise.language} is unavailable in this environment.`}
                          </span>
                        </div>
                      )}

                      <div className="pt-3 border-t border-white/8 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400">
                          Stuck? Ask the AI coach for an optional tip without spoiling the answer.
                        </span>
                        <button
                          type="button"
                          onClick={() => setLeftTab('hints')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-200 shrink-0"
                        >
                          <Lightbulb className="w-3.5 h-3.5" />
                          <span>Need a Tip?</span>
                        </button>
                      </div>
                    </>
                  )}

                  {leftTab === 'hints' && activeExercise && (
                    <div className="space-y-4">
                      <div className="space-y-1">
                        <h3 className="text-sm font-semibold text-white flex items-center gap-1.5">
                          <Lightbulb className="w-4 h-4 text-amber-400" />
                          <span>Optional AI Tips</span>
                        </h3>
                        <p className="text-xs text-slate-400 leading-relaxed">
                          Request progressive tips grounded in your current code and failing tests.
                          Using tips marks this run as <span className="text-amber-300">assisted</span>;
                          click <span className="text-slate-200">Reset</span> anytime to attempt independently.
                        </p>
                      </div>

                      <div className="space-y-2">
                        <input
                          type="text"
                          value={hintQuestion}
                          onChange={(e) => setHintQuestion(e.target.value)}
                          placeholder="Optional: ask a specific question about your code..."
                          className="w-full px-3 py-2 rounded-lg bg-[#090C11] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                        />

                        <div className="grid grid-cols-3 gap-2">
                          {([1, 2, 3] as LabHintLevel[]).map((lvl) => {
                            const labels: Record<LabHintLevel, string> = {
                              1: 'L1 Nudge',
                              2: 'L2 Clue',
                              3: 'L3 Steps',
                            };
                            return (
                              <button
                                key={lvl}
                                type="button"
                                disabled={hintLoading}
                                onClick={() => void handleRequestHint(lvl)}
                                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-amber-500/25 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-xs font-medium text-amber-200"
                              >
                                {hintLoading ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Lightbulb className="w-3 h-3" />
                                )}
                                <span>{labels[lvl]}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {hints.length === 0 ? (
                        <div className="p-4 rounded-lg border border-dashed border-white/10 text-xs text-slate-500 text-center">
                          No tips requested yet. Try solving independently first, or click L1 Nudge for a gentle pointer.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {hints.map((h, idx) => (
                            <div
                              key={idx}
                              className="p-3.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-amber-200">
                                  {h.title}
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  Level {h.level} · {h.levelLabel}
                                </span>
                              </div>
                              <div className="text-xs text-slate-200 leading-relaxed">
                                <RichText text={h.tip} />
                              </div>
                              <div className="text-[11px] text-slate-400 pt-1 border-t border-white/8 space-y-1">
                                <div>
                                  <span className="text-slate-300 font-medium">Focus:</span>{' '}
                                  {h.focusArea}
                                </div>
                                <div>
                                  <span className="text-slate-300 font-medium">Check yourself:</span>{' '}
                                  {h.checkQuestion}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {leftTab === 'runs' && (
                    <div className="space-y-2.5">
                      {recentSubmissions.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          No sandbox runs yet. Click Run Tests in the IDE to execute the test suite.
                        </p>
                      ) : (
                        <div className="divide-y divide-white/8">
                          {recentSubmissions.map((sub) => (
                            <button
                              key={sub.id}
                              type="button"
                              onClick={() => {
                                setLatestSubmission(sub);
                                setConsoleTab('tests');
                              }}
                              className="w-full py-2.5 text-left flex items-center justify-between gap-2 text-xs hover:bg-white/[0.03] px-2 rounded"
                            >
                              <div className="min-w-0">
                                <div className="text-slate-200 font-medium truncate">
                                  {sub.exerciseTitle}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {new Date(sub.submittedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}{' '}
                                  · {sub.executionResult.durationMs}ms
                                </div>
                              </div>
                              <span
                                className={`font-mono shrink-0 px-2 py-0.5 rounded text-[11px] ${
                                  sub.executionResult.passed
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-amber-500/15 text-amber-300'
                                }`}
                              >
                                {sub.executionResult.passedTests}/
                                {sub.executionResult.totalTests}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT PANE: Syntax-Highlighted IDE + Test Runner Console */}
              <div className="lg:col-span-7 space-y-4">
                {/* IDE Card */}
                <div className="rounded-xl border border-white/10 bg-[#111622] overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-white/8 bg-[#0c1018] flex flex-wrap items-center justify-between gap-2">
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
                        onClick={() => void handleRunInSandbox()}
                        disabled={runningSandbox || !activeExercise}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
                      >
                        {runningSandbox ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Running Tests...</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            <span>Run Tests</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleRequestAdvisoryReview()}
                        disabled={!latestSubmission || reviewLoading}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-40 text-slate-200 text-xs font-medium whitespace-nowrap"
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

                  {activeExercise && activeFile && (
                    <CodeIdeEditor
                      fileName={activeFile.name}
                      language={activeExercise.language}
                      value={activeFile.content}
                      onChange={updateFileContent}
                      onRunShortcut={() => void handleRunInSandbox()}
                    />
                  )}
                </div>

                {/* Test Cases & Output Console */}
                <div className="rounded-xl border border-white/10 bg-[#111622] overflow-hidden">
                  <div className="px-3 py-2 border-b border-white/8 bg-[#0c1018] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setConsoleTab('tests')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium ${
                          consoleTab === 'tests'
                            ? 'bg-white/10 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Test Cases</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConsoleTab('output')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium ${
                          consoleTab === 'output'
                            ? 'bg-white/10 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Terminal className="w-3.5 h-3.5 text-slate-400" />
                        <span>Console</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConsoleTab('review')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium ${
                          consoleTab === 'review'
                            ? 'bg-white/10 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                        <span>AI Review</span>
                      </button>
                    </div>

                    {latestSubmission && (
                      <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                        <span
                          className={
                            latestSubmission.executionResult.passed
                              ? 'text-emerald-400 font-semibold'
                              : 'text-amber-300 font-semibold'
                          }
                        >
                          {latestSubmission.executionResult.passedTests}/
                          {latestSubmission.executionResult.totalTests} passed
                        </span>
                        <span className="text-slate-500">
                          · {latestSubmission.executionResult.durationMs}ms
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="p-4">
                    {!latestSubmission ? (
                      <div className="text-xs text-slate-500 py-4 text-center">
                        Press <span className="font-mono text-slate-300">Run Tests</span> (or{' '}
                        <span className="font-mono text-slate-300">Ctrl+Enter</span>) to execute your
                        solution against the automated test cases.
                      </div>
                    ) : consoleTab === 'tests' ? (
                      <div className="space-y-3">
                        {latestSubmission.executionResult.blockedReason && (
                          <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200">
                            {latestSubmission.executionResult.blockedReason}
                          </div>
                        )}

                        {latestSubmission.executionResult.testResults.length === 0 ? (
                          <div className="text-xs text-slate-400">
                            Status:{' '}
                            <span className="font-mono text-slate-200">
                              {latestSubmission.executionResult.status}
                            </span>
                            . Check the Console tab for details.
                          </div>
                        ) : (
                          <div className="divide-y divide-white/8">
                            {latestSubmission.executionResult.testResults.map((tr, idx) => (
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
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-200">{tr.name}</div>
                                    {tr.message && (
                                      <div className="text-slate-400 font-mono text-[11px] mt-0.5 break-words">
                                        {tr.message}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                  {tr.durationMs}ms
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : consoleTab === 'output' ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-lg border border-white/8 bg-[#090C11]">
                          <div className="text-[11px] text-slate-400 mb-1">stdout</div>
                          <pre className="font-mono text-slate-200 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                            {latestSubmission.executionResult.stdout || '(empty)'}
                          </pre>
                        </div>
                        <div className="p-3 rounded-lg border border-red-500/20 bg-[#090C11]">
                          <div className="text-[11px] text-red-300 mb-1">stderr</div>
                          <pre className="font-mono text-red-200 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                            {latestSubmission.executionResult.stderr || '(no errors)'}
                          </pre>
                        </div>
                      </div>
                    ) : latestSubmission.aiAdvisoryReview ? (
                      <div className="text-xs text-slate-200">
                        <RichText text={latestSubmission.aiAdvisoryReview} />
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500 py-3 text-center">
                        Click <span className="text-slate-300 font-medium">AI Review</span> in the IDE
                        toolbar for an engineering review of this submission.
                      </div>
                    )}
                  </div>
                </div>
              </div>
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
