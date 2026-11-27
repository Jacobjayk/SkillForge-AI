import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  AdaptiveAssessmentSessionPublic,
  AdaptiveAssessmentType,
  Assessment,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentRemediationRecommendation,
  AssessmentResult,
  PracticeSubmissionPayload,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { ApiRequestError, apiClient } from '../../services/apiClient';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  buildInitialDraftsFromSession,
  formatAssessmentStatus,
} from '../../utils/adaptiveAssessmentUi';
import { AssessmentBlueprintPreview } from '../assessments/AssessmentBlueprintPreview';
import { AssessmentResultsReport } from '../assessments/AssessmentResultsReport';
import { AssessmentRunner } from '../assessments/AssessmentRunner';
import { CodeBlock } from '../common/CodeBlock';

export interface AssessmentLaunchPreset {
  learningPathId?: string;
  moduleId?: string;
  assessmentType?: AdaptiveAssessmentType;
  competencyId?: string;
  sessionId?: string;
  requestKey: number;
}

interface AssessmentsViewProps {
  workspace: WorkspaceSnapshot;
  selectedModuleId: string | null;
  initialPreset?: AssessmentLaunchPreset | null;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenLesson?: (pathId: string, moduleId: string, lessonId: string) => void;
  onOpenRetentionReview?: (scheduleId?: string) => void;
}

const ASSESSMENT_TYPES: AdaptiveAssessmentType[] = [
  'module',
  'competency',
  'diagnostic',
  'learning_path',
  'retention',
  'transfer',
  'final_mastery',
];

export function AssessmentsView({
  workspace,
  selectedModuleId,
  initialPreset,
  onWorkspaceRefresh,
  onOpenLesson,
  onOpenRetentionReview,
}: AssessmentsViewProps) {
  const [studioTab, setStudioTab] = useState<'adaptive' | 'legacy'>('adaptive');

  // --- Phase 4.4 Adaptive Assessment State ---
  const defaultPathId =
    workspace.learningPaths.find((p) => p.status === 'active')?.id ??
    workspace.learningPaths[0]?.id ??
    '';

  const [selectedPathId, setSelectedPathId] = useState<string>(defaultPathId);
  const [selectedType, setSelectedType] =
    useState<AdaptiveAssessmentType>('module');
  const [configModuleId, setConfigModuleId] = useState<string>(
    selectedModuleId ?? ''
  );
  const [configCompetencyId, setConfigCompetencyId] = useState<string>('');
  const [targetItemCount, setTargetItemCount] = useState<number>(3);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState<string>('');

  const [blueprint, setBlueprint] = useState<AssessmentBlueprint | null>(
    () => (workspace.assessmentBlueprints ?? [])[0] ?? null
  );
  const [activeSession, setActiveSession] =
    useState<AdaptiveAssessmentSessionPublic | null>(null);
  const [drafts, setDrafts] = useState<
    Record<string, PracticeSubmissionPayload>
  >({});
  const [currentItemIndex, setCurrentItemIndex] = useState<number>(0);
  const [selfReportedAssisted, setSelfReportedAssisted] =
    useState<boolean>(false);
  const [activeReport, setActiveReport] =
    useState<AssessmentEvaluationReport | null>(null);
  const [activeEvaluations, setActiveEvaluations] = useState<
    AssessmentItemEvaluation[]
  >([]);

  const [buildingBlueprint, setBuildingBlueprint] = useState(false);
  const [startingSession, setStartingSession] = useState(false);
  const [savingResponse, setSavingResponse] = useState(false);
  const [submittingAdaptive, setSubmittingAdaptive] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [adaptiveError, setAdaptiveError] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  const selectedPath = useMemo(
    () => workspace.learningPaths.find((p) => p.id === selectedPathId),
    [workspace.learningPaths, selectedPathId]
  );

  const pathModules = useMemo(
    () =>
      selectedPath
        ? selectedPath.milestones.flatMap((ms) => ms.modules)
        : [],
    [selectedPath]
  );

  const pathCompetencies = useMemo(
    () =>
      workspace.competencies.filter((c) => c.learningPathId === selectedPathId),
    [workspace.competencies, selectedPathId]
  );

  // Keep module/competency defaults synchronized when path changes
  useEffect(() => {
    if (pathModules.length > 0 && !pathModules.some((m) => m.id === configModuleId)) {
      const preferred =
        selectedModuleId && pathModules.some((m) => m.id === selectedModuleId)
          ? selectedModuleId
          : pathModules[0].id;
      setConfigModuleId(preferred);
    } else if (pathModules.length === 0) {
      setConfigModuleId('');
    }
  }, [pathModules, configModuleId, selectedModuleId]);

  useEffect(() => {
    if (
      pathCompetencies.length > 0 &&
      !pathCompetencies.some((c) => c.id === configCompetencyId)
    ) {
      setConfigCompetencyId(pathCompetencies[0].id);
    } else if (pathCompetencies.length === 0) {
      setConfigCompetencyId('');
    }
  }, [pathCompetencies, configCompetencyId]);

  const lastPresetKeyRef = useRef<number | null>(null);

  useEffect(() => {
    if (!initialPreset || lastPresetKeyRef.current === initialPreset.requestKey) {
      return;
    }
    lastPresetKeyRef.current = initialPreset.requestKey;
    setStudioTab('adaptive');
    if (initialPreset.learningPathId) {
      setSelectedPathId(initialPreset.learningPathId);
    }
    if (initialPreset.assessmentType) {
      setSelectedType(initialPreset.assessmentType);
    }
    if (initialPreset.moduleId) {
      setConfigModuleId(initialPreset.moduleId);
    }
    if (initialPreset.competencyId) {
      setConfigCompetencyId(initialPreset.competencyId);
    }

    if (initialPreset.sessionId) {
      const matchedSession = (workspace.adaptiveAssessmentSessions ?? []).find(
        (s) => s.id === initialPreset.sessionId
      );
      if (matchedSession) {
        hydrateSessionIntoRunner(matchedSession);
        return;
      }
    }

    setActiveSession(null);
    setActiveReport(null);
    setActiveEvaluations([]);
    setBlueprint(null);
    setAdaptiveError(null);
    setConflictNotice(null);

    if (initialPreset.learningPathId && initialPreset.assessmentType) {
      void handleCreateBlueprint({
        learningPathId: initialPreset.learningPathId,
        assessmentType: initialPreset.assessmentType,
        moduleId: initialPreset.moduleId,
        competencyId: initialPreset.competencyId,
      });
    }
  }, [initialPreset]);

  const adaptiveSessions = workspace.adaptiveAssessmentSessions ?? [];

  const hydrateSessionIntoRunner = (session: AdaptiveAssessmentSessionPublic) => {
    setActiveSession(session);
    setBlueprint(session.blueprint);
    setDrafts(buildInitialDraftsFromSession(session));
    setCurrentItemIndex(
      Math.min(session.currentItemIndex, Math.max(0, session.items.length - 1))
    );
    setSelfReportedAssisted(session.selfReportedAssisted);
    setConflictNotice(null);
    setAdaptiveError(null);
    if (
      (session.status === 'completed' || session.status === 'awaiting_review') &&
      session.report
    ) {
      setActiveReport(session.report);
      setActiveEvaluations(session.itemEvaluations ?? []);
    } else {
      setActiveReport(null);
      setActiveEvaluations([]);
    }
  };

  const handleCreateBlueprint = async (overrides?: {
    learningPathId?: string;
    assessmentType?: AdaptiveAssessmentType;
    moduleId?: string;
    competencyId?: string;
  }) => {
    const targetPathId = overrides?.learningPathId ?? selectedPathId;
    const type = overrides?.assessmentType ?? selectedType;
    if (!targetPathId || buildingBlueprint) return;

    setBuildingBlueprint(true);
    setAdaptiveError(null);
    setConflictNotice(null);

    try {
      const parsedLimit = timeLimitMinutes.trim()
        ? Number(timeLimitMinutes.trim())
        : undefined;
      const resp = await apiClient.createAssessmentBlueprint({
        learningPathId: targetPathId,
        assessmentType: type,
        moduleId:
          overrides?.moduleId ??
          (type === 'module' && configModuleId ? configModuleId : undefined),
        competencyId:
          overrides?.competencyId ??
          ((type === 'competency' || type === 'transfer' || type === 'retention') &&
          configCompetencyId
            ? configCompetencyId
            : undefined),
        targetItemCount,
        ...(parsedLimit && Number.isFinite(parsedLimit) && parsedLimit >= 5
          ? { timeLimitMinutes: Math.min(180, Math.floor(parsedLimit)) }
          : {}),
      });
      setBlueprint(resp.blueprint);
      setActiveSession(null);
      setActiveReport(null);
      setActiveEvaluations([]);
      await onWorkspaceRefresh();
    } catch (err) {
      setAdaptiveError(
        err instanceof Error
          ? err.message
          : 'Failed to generate assessment blueprint.'
      );
    } finally {
      setBuildingBlueprint(false);
    }
  };

  const handleStartAssessment = async () => {
    if (!blueprint || startingSession) return;
    setStartingSession(true);
    setAdaptiveError(null);
    setConflictNotice(null);
    try {
      const reqId = `start-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const resp = await apiClient.startAdaptiveAssessment({
        blueprintId: blueprint.id,
        clientRequestId: reqId,
      });
      hydrateSessionIntoRunner(resp.session);
      await onWorkspaceRefresh();
    } catch (err) {
      setAdaptiveError(
        err instanceof Error
          ? err.message
          : 'Failed to start adaptive assessment.'
      );
    } finally {
      setStartingSession(false);
    }
  };

  const handleSaveProgress = async (options?: {
    requestHint?: boolean;
    referenceMaterialViewed?: boolean;
  }) => {
    if (!activeSession || savingResponse) return;
    const item = activeSession.items[currentItemIndex];
    if (!item) return;

    setSavingResponse(true);
    setAdaptiveError(null);
    try {
      const reqId = `save-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const resp = await apiClient.saveAdaptiveAssessmentResponse(
        activeSession.id,
        {
          itemId: item.id,
          submission: drafts[item.id] ?? {},
          currentItemIndex,
          referenceMaterialViewed: options?.referenceMaterialViewed,
          selfReportedAssisted,
          requestHint: options?.requestHint,
          expectedVersion: activeSession.version,
          clientRequestId: reqId,
        }
      );
      setActiveSession(resp.session);
      setLastSavedAt(resp.session.updatedAt);
      setConflictNotice(null);
      await onWorkspaceRefresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setConflictNotice(err.message);
      } else {
        setAdaptiveError(
          err instanceof Error ? err.message : 'Failed to save progress.'
        );
      }
    } finally {
      setSavingResponse(false);
    }
  };

  const handleSubmitAdaptive = async () => {
    if (!activeSession || submittingAdaptive) return;
    setSubmittingAdaptive(true);
    setAdaptiveError(null);
    setConflictNotice(null);

    try {
      const reqId = `submit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const resp = await apiClient.submitAdaptiveAssessment(activeSession.id, {
        selfReportedAssisted,
        responses: drafts,
        expectedVersion: activeSession.version,
        clientRequestId: reqId,
      });
      setActiveSession(resp.session);
      setActiveReport(resp.report ?? resp.session.report ?? null);
      setActiveEvaluations(resp.session.itemEvaluations ?? []);
      await onWorkspaceRefresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setConflictNotice(err.message);
      } else {
        setAdaptiveError(
          err instanceof Error
            ? err.message
            : 'Failed to submit adaptive assessment.'
        );
      }
    } finally {
      setSubmittingAdaptive(false);
    }
  };

  const handleAbandonSession = async () => {
    if (!activeSession) return;
    setAdaptiveError(null);
    try {
      const resp = await apiClient.updateAdaptiveAssessmentLifecycle(
        activeSession.id,
        {
          action: 'abandon',
          expectedVersion: activeSession.version,
          clientRequestId: `abandon-${Date.now()}`,
        }
      );
      setActiveSession(resp.session);
      setActiveSession(null);
      await onWorkspaceRefresh();
    } catch (err) {
      setAdaptiveError(
        err instanceof Error ? err.message : 'Failed to pause assessment.'
      );
    }
  };

  const handleResumeOrInspectSession = async (
    sess: AdaptiveAssessmentSessionPublic
  ) => {
    setAdaptiveError(null);
    setConflictNotice(null);
    try {
      if (sess.status === 'abandoned' && sess.blueprint.conditions.allowResume) {
        const resumed = await apiClient.updateAdaptiveAssessmentLifecycle(
          sess.id,
          {
            action: 'resume',
            expectedVersion: sess.version,
            clientRequestId: `resume-${Date.now()}`,
          }
        );
        hydrateSessionIntoRunner(resumed.session);
        await onWorkspaceRefresh();
        return;
      }

      if (sess.status === 'completed' || sess.status === 'awaiting_review') {
        const res = await apiClient.getAdaptiveAssessmentResults(sess.id);
        setActiveSession(res.session);
        setBlueprint(res.session.blueprint);
        setActiveReport(res.report);
        setActiveEvaluations(res.itemEvaluations);
        return;
      }

      const fresh = await apiClient.getAdaptiveAssessmentSession(sess.id);
      hydrateSessionIntoRunner(fresh.session);
    } catch (err) {
      setAdaptiveError(
        err instanceof Error
          ? err.message
          : 'Unable to open assessment session.'
      );
    }
  };

  const handleReloadActiveSession = async () => {
    if (!activeSession) return;
    try {
      const fresh = await apiClient.getAdaptiveAssessmentSession(
        activeSession.id
      );
      hydrateSessionIntoRunner(fresh.session);
    } catch (err) {
      setAdaptiveError(
        err instanceof Error ? err.message : 'Failed to reload session.'
      );
    }
  };

  const handleExecuteRemediation = (rec: AssessmentRemediationRecommendation) => {
    if (rec.actionType === 'retention_practice' && onOpenRetentionReview) {
      const sched = workspace.reviewSchedules.find(
        (s) => s.competencyId === rec.competencyId
      );
      onOpenRetentionReview(sched?.id);
      return;
    }

    if (
      (rec.actionType === 'foundational_lesson' ||
        rec.actionType === 'adaptive_explanation' ||
        rec.actionType === 'socratic_tutoring' ||
        rec.actionType === 'adaptive_practice') &&
      onOpenLesson
    ) {
      const targetPath = workspace.learningPaths.find(
        (p) => p.id === rec.learningPathId
      );
      const allMods = targetPath
        ? targetPath.milestones.flatMap((ms) => ms.modules)
        : [];
      const targetMod =
        allMods.find((m) => m.id === rec.moduleId) ??
        allMods.find((m) => m.competencyIds.includes(rec.competencyId)) ??
        allMods[0];
      const targetLesson =
        targetMod?.lessons.find((l) => l.id === rec.lessonId) ??
        targetMod?.lessons[0];
      if (targetPath && targetMod && targetLesson) {
        onOpenLesson(targetPath.id, targetMod.id, targetLesson.id);
        return;
      }
    }

    const nextType: AdaptiveAssessmentType =
      rec.suggestedAssessmentType ??
      (rec.actionType === 'transfer_assessment'
        ? 'transfer'
        : rec.actionType === 'challenge_assessment'
          ? 'final_mastery'
          : 'competency');

    setSelectedPathId(rec.learningPathId);
    setSelectedType(nextType);
    setConfigCompetencyId(rec.competencyId);
    void handleCreateBlueprint({
      learningPathId: rec.learningPathId,
      assessmentType: nextType,
      competencyId: rec.competencyId,
    });
  };

  // --- Legacy Module Quizzes State (preserved intact) ---
  const [activeAssessmentId, setActiveAssessmentId] = useState<string>(() => {
    if (selectedModuleId) {
      const match = workspace.assessments.find(
        (a) => a.moduleId === selectedModuleId
      );
      if (match) return match.id;
    }
    return workspace.assessments[0]?.id ?? '';
  });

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

  const showRunner =
    activeSession &&
    (activeSession.status === 'in_progress' ||
      activeSession.status === 'created');
  const showResults =
    activeSession &&
    (activeSession.status === 'completed' ||
      activeSession.status === 'awaiting_review') &&
    activeReport;

  return (
    <div className="space-y-6">
      {/* Page Header & Mode Switch */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Assessments &amp; Mastery Verification
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-[70ch]">
            Generate structured, blueprint-driven adaptive assessments across your
            curriculum. Results feed verified evidence into your knowledge model
            without bypassing transfer or retention safeguards.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Assessment mode"
          className="inline-flex rounded-lg border border-white/10 bg-[#111622] p-1 shrink-0 self-start sm:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'adaptive'}
            onClick={() => setStudioTab('adaptive')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
              studioTab === 'adaptive'
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Adaptive Assessments</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'legacy'}
            onClick={() => setStudioTab('legacy')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
              studioTab === 'legacy'
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Module Quizzes</span>
          </button>
        </div>
      </div>

      {studioTab === 'adaptive' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Blueprint Builder & Session History */}
          <aside className="lg:col-span-4 space-y-5 min-w-0">
            {/* Blueprint Configuration */}
            <div className="rounded-xl border border-white/10 bg-[#111622] p-4 sm:p-5 space-y-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Configure Blueprint
              </div>

              {workspace.learningPaths.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Create a learning path first to generate an adaptive assessment
                  blueprint.
                </p>
              ) : (
                <div className="space-y-3.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="aa-path-select"
                      className="block text-xs text-slate-400"
                    >
                      Learning Path
                    </label>
                    <select
                      id="aa-path-select"
                      value={selectedPathId}
                      onChange={(e) => setSelectedPathId(e.target.value)}
                      className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {workspace.learningPaths.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="aa-type-select"
                      className="block text-xs text-slate-400"
                    >
                      Assessment Type
                    </label>
                    <select
                      id="aa-type-select"
                      value={selectedType}
                      onChange={(e) =>
                        setSelectedType(e.target.value as AdaptiveAssessmentType)
                      }
                      className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {ASSESSMENT_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {ADAPTIVE_ASSESSMENT_TYPE_META[type].label}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-slate-400 leading-relaxed pt-0.5">
                      {ADAPTIVE_ASSESSMENT_TYPE_META[selectedType].description}
                    </p>
                  </div>

                  {selectedType === 'module' && pathModules.length > 0 && (
                    <div className="space-y-1">
                      <label
                        htmlFor="aa-module-select"
                        className="block text-xs text-slate-400"
                      >
                        Target Module
                      </label>
                      <select
                        id="aa-module-select"
                        value={configModuleId}
                        onChange={(e) => setConfigModuleId(e.target.value)}
                        className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                      >
                        {pathModules.map((mod) => (
                          <option key={mod.id} value={mod.id}>
                            {mod.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {(selectedType === 'competency' ||
                    selectedType === 'transfer' ||
                    selectedType === 'retention') &&
                    pathCompetencies.length > 0 && (
                      <div className="space-y-1">
                        <label
                          htmlFor="aa-competency-select"
                          className="block text-xs text-slate-400"
                        >
                          Target Competency
                        </label>
                        <select
                          id="aa-competency-select"
                          value={configCompetencyId}
                          onChange={(e) => setConfigCompetencyId(e.target.value)}
                          className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                        >
                          {pathCompetencies.map((comp) => (
                            <option key={comp.id} value={comp.id}>
                              {comp.code} — {comp.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="aa-item-count"
                        className="block text-xs text-slate-400"
                      >
                        Items (2–8)
                      </label>
                      <input
                        id="aa-item-count"
                        type="number"
                        min={2}
                        max={8}
                        value={targetItemCount}
                        onChange={(e) =>
                          setTargetItemCount(
                            Math.max(2, Math.min(8, Number(e.target.value) || 3))
                          )
                        }
                        className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="aa-time-limit"
                        className="block text-xs text-slate-400"
                      >
                        Time Limit (min)
                      </label>
                      <input
                        id="aa-time-limit"
                        type="number"
                        min={5}
                        max={180}
                        placeholder="Default"
                        value={timeLimitMinutes}
                        onChange={(e) => setTimeLimitMinutes(e.target.value)}
                        className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs font-mono tabular-nums text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={buildingBlueprint || !selectedPathId}
                    onClick={() => handleCreateBlueprint()}
                    data-testid="generate-blueprint-btn"
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium transition-colors"
                  >
                    {buildingBlueprint ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Building Blueprint...</span>
                      </>
                    ) : (
                      <>
                        <ClipboardList className="w-4 h-4" />
                        <span>Generate Assessment Blueprint</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* Session History */}
            <div className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden">
              <div className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Assessment Sessions ({adaptiveSessions.length})
              </div>
              {adaptiveSessions.length === 0 ? (
                <div className="p-4 text-xs text-slate-400">
                  No adaptive assessment sessions yet. Generate a blueprint and
                  start an assessment to build verified evidence.
                </div>
              ) : (
                adaptiveSessions.slice(0, 10).map((sess) => {
                  const isCurrent = activeSession?.id === sess.id;
                  const canResume =
                    sess.status === 'in_progress' ||
                    (sess.status === 'abandoned' &&
                      sess.blueprint.conditions.allowResume);
                  const canViewResults =
                    sess.status === 'completed' ||
                    sess.status === 'awaiting_review';
                  return (
                    <div
                      key={sess.id}
                      className={`p-4 space-y-2 text-xs ${
                        isCurrent ? 'bg-blue-600/10' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-100 truncate">
                            {sess.title}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {
                              ADAPTIVE_ASSESSMENT_TYPE_META[sess.assessmentType]
                                .shortLabel
                            }{' '}
                            · {formatAssessmentStatus(sess.status)}
                            {sess.resubmissionRequested
                              ? ' · Resubmission requested'
                              : sess.humanReviewId && sess.status === 'completed'
                                ? ' · Human reviewed'
                                : ''}
                          </div>
                        </div>
                        {sess.report && (
                          <span
                            className={`font-mono font-semibold tabular-nums shrink-0 ${
                              sess.report.passed
                                ? 'text-emerald-400'
                                : 'text-amber-400'
                            }`}
                          >
                            {sess.report.overallScorePercent}%
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="tabular-nums">
                          {Object.values(sess.responses).filter((r) => r.answered).length}
                          /{sess.items.length} answered
                        </span>
                        {(canResume || canViewResults) && (
                          <button
                            type="button"
                            onClick={() => handleResumeOrInspectSession(sess)}
                            data-testid={
                              canResume
                                ? `resume-session-${sess.id}`
                                : `view-results-${sess.id}`
                            }
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium"
                          >
                            {canResume ? (
                              <>
                                <Play className="w-3 h-3" />
                                <span>Resume</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3 h-3" />
                                <span>View Report</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Column: Blueprint Preview / Active Runner / Results Report */}
          <div className="lg:col-span-8 space-y-6 min-w-0">
            {adaptiveError && (
              <div
                role="alert"
                className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{adaptiveError}</span>
              </div>
            )}

            {showResults && activeReport ? (
              <AssessmentResultsReport
                session={activeSession}
                report={activeReport}
                itemEvaluations={activeEvaluations}
                onExecuteRemediation={handleExecuteRemediation}
                onStartNewAssessment={() => {
                  setActiveSession(null);
                  setActiveReport(null);
                  setActiveEvaluations([]);
                }}
              />
            ) : showRunner ? (
              <AssessmentRunner
                session={activeSession}
                drafts={drafts}
                currentIndex={currentItemIndex}
                selfReportedAssisted={selfReportedAssisted}
                saving={savingResponse}
                submitting={submittingAdaptive}
                conflictNotice={conflictNotice}
                lastSavedAt={lastSavedAt}
                onChangeDraft={(itemId, next) =>
                  setDrafts((prev) => ({ ...prev, [itemId]: next }))
                }
                onChangeIndex={setCurrentItemIndex}
                onChangeSelfReportedAssisted={setSelfReportedAssisted}
                onSaveProgress={handleSaveProgress}
                onSubmitAssessment={handleSubmitAdaptive}
                onAbandonSession={handleAbandonSession}
                onReloadSession={handleReloadActiveSession}
              />
            ) : blueprint ? (
              <AssessmentBlueprintPreview
                blueprint={blueprint}
                starting={startingSession}
                onStartAssessment={handleStartAssessment}
              />
            ) : (
              <div className="p-8 rounded-xl border border-white/10 bg-[#111622] space-y-2">
                <h2 className="font-display text-lg font-semibold text-white">
                  Build an Assessment Blueprint
                </h2>
                <p className="text-sm text-slate-400 max-w-[60ch] leading-relaxed">
                  Select a learning path and assessment type on the left to inspect
                  competency weights, target objectives, prerequisite health, and
                  scoring rules before starting your assessment.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Legacy Module Quizzes View (preserved intact) */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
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
                        latestResult.passed
                          ? 'text-emerald-400'
                          : 'text-amber-400'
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
      )}
    </div>
  );
}
