import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  Assessment,
  AssessmentResult,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { CodeBlock } from '../common/CodeBlock';

interface AssessmentsViewProps {
  workspace: WorkspaceSnapshot;
  selectedModuleId: string | null;
  onWorkspaceRefresh: () => Promise<void>;
}

export function AssessmentsView({
  workspace,
  selectedModuleId,
  onWorkspaceRefresh,
}: AssessmentsViewProps) {
  const [activeAssessmentId, setActiveAssessmentId] = useState<string>(
    () => {
      if (selectedModuleId) {
        const match = workspace.assessments.find(
          (a) => a.moduleId === selectedModuleId
        );
        if (match) return match.id;
      }
      return workspace.assessments[0]?.id ?? '';
    }
  );

  const allModules = workspace.learningPaths.flatMap((p) =>
    p.milestones.flatMap((ms) =>
      ms.modules.map((mod) => ({ pathId: p.id, pathTitle: p.title, mod }))
    )
  );

  const [selectedGenModule, setSelectedGenModule] = useState<string>(
    allModules[0] ? `${allModules[0].pathId}::${allModules[0].mod.id}` : ''
  );
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [assisted, setAssisted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [latestResult, setLatestResult] = useState<AssessmentResult | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (selectedModuleId) {
      const match = workspace.assessments.find(
        (a) => a.moduleId === selectedModuleId
      );
      if (match) setActiveAssessmentId(match.id);
    }
  }, [selectedModuleId, workspace.assessments]);

  const activeAssessment: Assessment | undefined = workspace.assessments.find(
    (a) => a.id === activeAssessmentId
  );

  const handleToggleMultiSelect = (qId: string, optionId: string) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[qId]) ? (prev[qId] as string[]) : [];
      const exists = current.includes(optionId);
      const next = exists
        ? current.filter((id) => id !== optionId)
        : [...current, optionId];
      return { ...prev, [qId]: next };
    });
  };

  const handleSubmitAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAssessment || submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const resp = await apiClient.submitAssessment(activeAssessment.id, {
        answers,
        assisted,
      });
      setLatestResult(resp.result);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to evaluate assessment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateSelected = async () => {
    if (!selectedGenModule || generating) return;
    const [pathId, moduleId] = selectedGenModule.split('::');
    if (!pathId || !moduleId) return;
    setGenerating(true);
    setErrorMsg(null);
    try {
      const created = await apiClient.generateAssessment({ pathId, moduleId });
      await onWorkspaceRefresh();
      setActiveAssessmentId(created.id);
      setAnswers({});
      setLatestResult(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to generate assessment.'
      );
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">
          Assessments
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Verify your understanding with module quizzes. Unassisted passes establish independent competence; guided attempts remain tracked as practice.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Quiz Selector */}
        <aside
          aria-label="Available assessments"
          className="lg:col-span-4 rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden"
        >
          <div className="px-4 py-3 text-xs font-medium text-slate-400">
            Module Quizzes
          </div>

          {workspace.assessments.length === 0 ? (
            <div className="p-4 text-xs text-slate-400">
              No quizzes yet. Generate one from a module below.
            </div>
          ) : (
            workspace.assessments.map((assess) => {
              const isSelected = assess.id === activeAssessmentId;
              const bestResult = workspace.assessmentResults.find(
                (r) => r.assessmentId === assess.id
              );
              return (
                <button
                  key={assess.id}
                  type="button"
                  onClick={() => {
                    setActiveAssessmentId(assess.id);
                    setLatestResult(null);
                    setAnswers({});
                    setErrorMsg(null);
                  }}
                  aria-current={isSelected ? 'true' : undefined}
                  className={`w-full text-left px-4 py-3.5 text-xs transition-colors ${
                    isSelected
                      ? 'bg-blue-600/15 text-white'
                      : 'text-slate-300 hover:bg-white/[0.03]'
                  }`}
                >
                  <div className="font-medium text-sm">{assess.title}</div>
                  <div className="text-xs text-slate-400 mt-1 flex items-center justify-between gap-2">
                    <span className="tabular-nums">
                      {assess.questions.length} Qs · Pass{' '}
                      {assess.passThresholdPercent}%
                    </span>
                    {bestResult && (
                      <span
                        className={`font-mono tabular-nums ${
                          bestResult.passed
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {bestResult.scorePercent}%{' '}
                        {bestResult.passed ? 'Pass' : 'Retry'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}

          {allModules.length > 0 && (
            <div className="p-4 space-y-2 bg-[#0E121B]">
              <label
                htmlFor="gen-assessment-module"
                className="block text-xs text-slate-400"
              >
                New quiz for module
              </label>
              <div className="flex gap-2">
                <select
                  id="gen-assessment-module"
                  value={selectedGenModule}
                  onChange={(e) => setSelectedGenModule(e.target.value)}
                  className="flex-1 min-w-0 rounded-lg bg-[#0B0E14] border border-white/12 px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {allModules.map(({ pathId, mod }) => (
                    <option key={mod.id} value={`${pathId}::${mod.id}`}>
                      {mod.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={generating}
                  onClick={handleGenerateSelected}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-100 whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create</span>
                </button>
              </div>
            </div>
          )}
        </aside>

        {/* Main Assessment Runner / Results */}
        <div className="lg:col-span-8 space-y-6">
          {errorMsg && (
            <div
              role="alert"
              className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {generating && (
            <div className="p-6 rounded-xl border border-white/10 bg-[#111622] flex items-center gap-3 text-sm text-slate-300">
              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              <span>Creating module assessment questions...</span>
            </div>
          )}

          {!activeAssessment ? (
            <div className="p-8 rounded-xl border border-white/10 bg-[#111622] text-sm text-slate-400">
              Select an existing quiz or generate one from a module to begin.
            </div>
          ) : latestResult ? (
            <div className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-white/8">
                <div>
                  <div className="text-xs text-slate-400">
                    Evaluation Summary
                  </div>
                  <h2 className="font-display text-xl font-bold text-white mt-0.5">
                    {activeAssessment.title}
                  </h2>
                </div>

                <div className="sm:text-right">
                  <div
                    className={`font-mono text-2xl font-bold tabular-nums ${
                      latestResult.passed ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {latestResult.scorePercent}%
                  </div>
                  <div className="text-xs text-slate-400">
                    {latestResult.passed ? 'Passed' : 'Needs Review'} ·{' '}
                    {latestResult.assisted ? 'Assisted' : 'Independent'}
                  </div>
                </div>
              </div>

              <div className="divide-y divide-white/8">
                {activeAssessment.questions.map((q, idx) => {
                  const ev = latestResult.questionEvaluations.find(
                    (e) => e.questionId === q.id
                  );
                  if (!ev) return null;
                  return (
                    <div key={q.id} className="py-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
                          {ev.isCorrect ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                          ) : (
                            <XCircle className="w-4 h-4 text-amber-400" />
                          )}
                          <span>Question {idx + 1}</span>
                        </div>
                        <span className="font-mono text-xs tabular-nums text-slate-300">
                          {ev.earnedPoints} / {ev.maxPoints} pts
                        </span>
                      </div>
                      <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
                        {ev.feedback}
                      </p>
                    </div>
                  );
                })}
              </div>

              {latestResult.remediationRecommendations.length > 0 && (
                <div className="pt-4 border-t border-white/8 space-y-2">
                  <div className="text-xs font-semibold text-amber-300">
                    What to Review Next
                  </div>
                  <ul className="list-disc pl-5 text-xs text-slate-200 space-y-1">
                    {latestResult.remediationRecommendations.map((rec, i) => (
                      <li key={i}>{rec}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setLatestResult(null);
                    setAnswers({});
                  }}
                  className="px-4 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200"
                >
                  Retake Quiz
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleSubmitAssessment}
              className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6"
            >
              <div className="pb-4 border-b border-white/8 flex flex-wrap items-center justify-between gap-4">
                <h2 className="font-display text-xl font-bold text-white">
                  {activeAssessment.title}
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                  Pass &ge; {activeAssessment.passThresholdPercent}%
                </span>
              </div>

              <div className="space-y-6">
                {activeAssessment.questions.map((q, idx) => (
                  <fieldset
                    key={q.id}
                    className="pb-6 border-b border-white/8 last:border-0 last:pb-0 space-y-3"
                  >
                    <legend className="sr-only">Question {idx + 1}</legend>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                      <span>
                        Question {idx + 1} · {q.type.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono tabular-nums">
                        {q.maxPoints} pts
                      </span>
                    </div>

                    <p className="text-sm text-slate-100 leading-relaxed max-w-[68ch]">
                      {q.prompt}
                    </p>

                    {q.codeSnippet && (
                      <CodeBlock
                        language={q.language || 'text'}
                        code={q.codeSnippet}
                      />
                    )}

                    {q.type === 'multiple_choice' && q.options && (
                      <div className="divide-y divide-white/8 rounded-lg border border-white/8 overflow-hidden">
                        {q.options.map((opt) => (
                          <label
                            key={opt.id}
                            className="flex items-start gap-3 p-3.5 hover:bg-white/[0.03] cursor-pointer text-sm text-slate-200 transition-colors"
                          >
                            <input
                              type="radio"
                              name={q.id}
                              value={opt.id}
                              checked={answers[q.id] === opt.id}
                              onChange={() =>
                                setAnswers((prev) => ({
                                  ...prev,
                                  [q.id]: opt.id,
                                }))
                              }
                              className="mt-1 accent-blue-500"
                            />
                            <span>{opt.text}</span>
                          </label>
                        ))}
                      </div>
                    )}

                    {q.type === 'multiple_select' && q.options && (
                      <div className="divide-y divide-white/8 rounded-lg border border-white/8 overflow-hidden">
                        {q.options.map((opt) => {
                          const selectedList = Array.isArray(answers[q.id])
                            ? (answers[q.id] as string[])
                            : [];
                          return (
                            <label
                              key={opt.id}
                              className="flex items-start gap-3 p-3.5 hover:bg-white/[0.03] cursor-pointer text-sm text-slate-200 transition-colors"
                            >
                              <input
                                type="checkbox"
                                checked={selectedList.includes(opt.id)}
                                onChange={() =>
                                  handleToggleMultiSelect(q.id, opt.id)
                                }
                                className="mt-1 accent-blue-500"
                              />
                              <span>{opt.text}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.type !== 'multiple_choice' &&
                      q.type !== 'multiple_select' && (
                        <textarea
                          id={`answer-${q.id}`}
                          aria-label={`Answer for question ${idx + 1}`}
                          rows={4}
                          value={
                            typeof answers[q.id] === 'string'
                              ? (answers[q.id] as string)
                              : ''
                          }
                          onChange={(e) =>
                            setAnswers((prev) => ({
                              ...prev,
                              [q.id]: e.target.value,
                            }))
                          }
                          placeholder="Explain your reasoning clearly..."
                          className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                        />
                      )}
                  </fieldset>
                ))}
              </div>

              <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <label className="inline-flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assisted}
                    onChange={(e) => setAssisted(e.target.checked)}
                    className="accent-blue-500"
                  />
                  <span>I used hints or notes</span>
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap shrink-0"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Checking...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Submit Answers</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
