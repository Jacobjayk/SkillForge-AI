import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import type {
  LearningPath,
  NavSection,
  OrchestratorRecommendation,
  WorkspaceSnapshot,
} from '../shared/types';
import { LearningJourneyArchitect } from './components/architect/LearningJourneyArchitect';
import { AppShell } from './components/layout/AppShell';
import { RetentionReviewModal } from './components/retention/RetentionReviewModal';
import { AchievementsView } from './components/views/AchievementsView';
import {
  AssessmentsView,
  type AssessmentLaunchPreset,
} from './components/views/AssessmentsView';
import { ClassroomView } from './components/views/ClassroomView';
import { CodingLabsView } from './components/views/CodingLabsView';
import { DashboardView } from './components/views/DashboardView';
import { ExploreSubjectsView } from './components/views/ExploreSubjectsView';
import { HumanReviewsView } from './components/views/HumanReviewsView';
import { LearningPathsView } from './components/views/LearningPathsView';
import { MentorView } from './components/views/MentorView';
import { ProgressSkillsView } from './components/views/ProgressSkillsView';
import { RetentionView } from './components/views/RetentionView';
import { SettingsView } from './components/views/SettingsView';
import { useAuth } from './context/AuthContext';
import { apiClient } from './services/apiClient';
import {
  type ClassroomOrchestratorIntent,
  resolveLessonTargetForRecommendation,
} from './utils/orchestratorUi';
import {
  buildNavigationUrl,
  clearNavigationStateStorage,
  loadInitialNavigationState,
  parseNavigationStateFromSearch,
  sanitizeNavigationStateForWorkspace,
  saveNavigationStateToStorage,
} from './utils/navigationState';
import { classifyScheduleStatus } from './utils/retention';

export default function App() {
  const { firebaseUser, authReady, signOut } = useAuth();
  const prevUidRef = useRef<string | null | undefined>(undefined);
  const initialNavRef = useRef<ReturnType<typeof loadInitialNavigationState> | null>(
    null
  );
  if (initialNavRef.current === null) {
    initialNavRef.current = loadInitialNavigationState();
  }
  const initialNav = initialNavRef.current;

  const isPopstateSyncRef = useRef(false);
  const hasMountedNavRef = useRef(false);

  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>(initialNav.section);
  const [architectOpen, setArchitectOpen] = useState(false);
  const [architectPrompt, setArchitectPrompt] = useState('');
  const [architectDraftPath, setArchitectDraftPath] = useState<LearningPath | null>(null);

  const [retentionModalOpen, setRetentionModalOpen] = useState(false);
  const [retentionScheduleId, setRetentionScheduleId] = useState<string | null>(
    null
  );

  const [selectedPathId, setSelectedPathId] = useState<string | null>(initialNav.pathId);
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(
    initialNav.moduleId
  );
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(
    initialNav.lessonId
  );
  const [assessmentPreset, setAssessmentPreset] =
    useState<AssessmentLaunchPreset | null>(null);
  const [classroomIntent, setClassroomIntent] =
    useState<ClassroomOrchestratorIntent | null>(null);

  const loadWorkspace = useCallback(async () => {
    try {
      const data = await apiClient.getWorkspace();
      setWorkspace(data);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load workspace.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Wait for Firebase Auth initialization before loading workspace so we don't
  // flash an anonymous empty state ("Classroom Ready") before authReady resolves.
  useEffect(() => {
    if (!authReady) return;
    const currentUid = firebaseUser?.uid ?? null;
    if (prevUidRef.current === undefined) {
      prevUidRef.current = currentUid;
      void loadWorkspace();
      return;
    }
    if (prevUidRef.current !== currentUid) {
      prevUidRef.current = currentUid;
      if (currentUid === null) {
        clearNavigationStateStorage();
      }
      setLoading(true);
      void loadWorkspace();
    }
  }, [authReady, firebaseUser?.uid, loadWorkspace]);

  // Restore navigation state on browser Back/Forward
  useEffect(() => {
    const handlePopState = () => {
      const parsed = parseNavigationStateFromSearch(window.location.search) ?? {
        section: 'dashboard' as NavSection,
        pathId: null,
        moduleId: null,
        lessonId: null,
      };
      isPopstateSyncRef.current = true;
      setActiveSection(parsed.section);
      setSelectedPathId(parsed.pathId);
      setSelectedModuleId(parsed.moduleId);
      setSelectedLessonId(parsed.lessonId);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Keep URL query parameters and localStorage synchronized with active view/lesson
  useEffect(() => {
    const nextState = {
      section: activeSection,
      pathId: selectedPathId,
      moduleId: selectedModuleId,
      lessonId: selectedLessonId,
    };
    saveNavigationStateToStorage(nextState);

    const nextUrl = buildNavigationUrl(nextState, window.location.pathname);
    const currentUrl = `${window.location.pathname}${window.location.search}`;

    if (isPopstateSyncRef.current) {
      isPopstateSyncRef.current = false;
      return;
    }

    if (!hasMountedNavRef.current) {
      hasMountedNavRef.current = true;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
      return;
    }

    if (nextUrl !== currentUrl) {
      window.history.pushState(null, '', nextUrl);
    }
  }, [activeSection, selectedPathId, selectedModuleId, selectedLessonId]);

  // Drop stale path/module/lesson selections if they no longer exist in workspace
  useEffect(() => {
    if (!workspace || !authReady) return;
    const sanitized = sanitizeNavigationStateForWorkspace(
      {
        section: activeSection,
        pathId: selectedPathId,
        moduleId: selectedModuleId,
        lessonId: selectedLessonId,
      },
      workspace
    );
    if (sanitized.pathId !== selectedPathId) {
      setSelectedPathId(sanitized.pathId);
    }
    if (sanitized.moduleId !== selectedModuleId) {
      setSelectedModuleId(sanitized.moduleId);
    }
    if (sanitized.lessonId !== selectedLessonId) {
      setSelectedLessonId(sanitized.lessonId);
    }
  }, [workspace, authReady, activeSection, selectedPathId, selectedModuleId, selectedLessonId]);

  const canAccessReviews = Boolean(
    workspace?.capabilities?.isReviewer || workspace?.capabilities?.isAdmin
  );

  useEffect(() => {
    if (workspace && activeSection === 'reviews' && !canAccessReviews) {
      setActiveSection('dashboard');
    }
  }, [workspace, activeSection, canAccessReviews]);

  const openJourneyArchitect = (prefill = '') => {
    setArchitectDraftPath(null);
    setArchitectPrompt(prefill);
    setArchitectOpen(true);
  };

  const openRetentionReview = (scheduleId?: string) => {
    setRetentionScheduleId(scheduleId ?? null);
    setRetentionModalOpen(true);
  };

  const handleOpenLesson = (
    pathId: string,
    moduleId: string,
    lessonId: string
  ) => {
    setSelectedPathId(pathId);
    setSelectedModuleId(moduleId);
    setSelectedLessonId(lessonId);
    setActiveSection('classroom');
  };

  const handleOpenAssessment = (moduleId: string) => {
    setSelectedModuleId(moduleId);
    setActiveSection('assessments');
  };

  const handleLaunchFormalRetentionAssessment = (
    learningPathId: string,
    competencyId?: string
  ) => {
    setAssessmentPreset({
      learningPathId,
      assessmentType: 'retention',
      competencyId,
      requestKey: Date.now(),
    });
    setActiveSection('assessments');
  };

  const handleExecuteOrchestratorRecommendation = (
    rec: OrchestratorRecommendation
  ) => {
    if (!workspace) return;
    const target = rec.actionTarget;
    const nowKey = Date.now();

    if (rec.actionType === 'human_review_followup') {
      if (target.moduleId) setSelectedModuleId(target.moduleId);
      setAssessmentPreset({
        learningPathId: target.learningPathId,
        moduleId: target.moduleId,
        assessmentType: target.assessmentType ?? 'module',
        competencyId: target.competencyId,
        sessionId: target.assessmentSessionId,
        requestKey: nowKey,
      });
      setActiveSection('assessments');
      return;
    }

    if (
      rec.actionType === 'formal_assessment' ||
      rec.actionType === 'transfer_assessment' ||
      (rec.actionType === 'retention_revision' &&
        target.assessmentType === 'retention') ||
      (rec.actionType === 'progress_next_objective' &&
        target.assessmentType === 'final_mastery')
    ) {
      if (target.moduleId) setSelectedModuleId(target.moduleId);
      setAssessmentPreset({
        learningPathId: target.learningPathId,
        moduleId: target.moduleId,
        assessmentType:
          target.assessmentType ??
          (rec.actionType === 'transfer_assessment' ? 'transfer' : 'module'),
        competencyId: target.competencyId,
        sessionId: target.assessmentSessionId,
        requestKey: nowKey,
      });
      setActiveSection('assessments');
      return;
    }

    if (rec.actionType === 'retention_revision') {
      if (target.scheduleId) {
        openRetentionReview(target.scheduleId);
      } else {
        setActiveSection('retention');
      }
      return;
    }

    if (rec.actionType === 'revisit_prerequisite' && target.scheduleId) {
      openRetentionReview(target.scheduleId);
      return;
    }

    const lessonTarget = resolveLessonTargetForRecommendation(workspace, rec);
    if (lessonTarget) {
      setSelectedPathId(lessonTarget.learningPathId);
      setSelectedModuleId(lessonTarget.moduleId);
      setSelectedLessonId(lessonTarget.lessonId);

      if (rec.actionType === 'alternative_explanation') {
        setClassroomIntent({
          kind: 'explain',
          ...lessonTarget,
          explanationMode: target.explanationMode ?? 'explain_differently',
          requestKey: nowKey,
        });
      } else if (rec.actionType === 'socratic_tutoring') {
        setClassroomIntent({
          kind: 'tutor',
          ...lessonTarget,
          requestKey: nowKey,
        });
      } else if (
        rec.actionType === 'guided_practice' ||
        rec.actionType === 'independent_practice' ||
        (rec.actionType === 'revisit_prerequisite' && target.practiceMode)
      ) {
        setClassroomIntent({
          kind: 'practice',
          ...lessonTarget,
          practiceMode:
            target.practiceMode ??
            (rec.actionType === 'guided_practice' ||
            rec.actionType === 'revisit_prerequisite'
              ? 'guided'
              : 'application'),
          requestKey: nowKey,
        });
      } else {
        setClassroomIntent(null);
      }

      setActiveSection('classroom');
      return;
    }

    if (rec.actionType === 'progress_next_objective') {
      setActiveSection('paths');
      return;
    }

    setActiveSection('progress');
  };

  const runWorkspaceAction = async (
    fn: () => Promise<unknown>,
    fallbackMessage: string
  ) => {
    setActionError(null);
    try {
      await fn();
      await loadWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : fallbackMessage);
    }
  };

  const handleApprovePath = async (pathId: string) => {
    await runWorkspaceAction(
      () => apiClient.updatePath(pathId, { approve: true }),
      'Failed to approve learning path.'
    );
  };

  const handleArchivePath = async (
    pathId: string,
    status: LearningPath['status']
  ) => {
    await runWorkspaceAction(
      () => apiClient.updatePath(pathId, { status }),
      'Failed to update learning path status.'
    );
  };

  const handleDeletePath = async (pathId: string) => {
    await runWorkspaceAction(
      () => apiClient.deletePath(pathId),
      'Failed to delete learning path.'
    );
  };

  const handleResolveGap = async (gapId: string, resolved: boolean) => {
    await runWorkspaceAction(
      () => apiClient.resolveGap(gapId, resolved),
      'Failed to update knowledge gap.'
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0B0E14] text-slate-200 flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm">
          <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
          <span>Loading SkillForge AI environment...</span>
        </div>
      </div>
    );
  }

  if (error || !workspace) {
    return (
      <div className="min-h-screen bg-[#0B0E14] text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-md w-full p-6 rounded-xl border border-red-500/30 bg-[#111622] space-y-4">
          <div className="flex items-center gap-2 text-red-400 font-semibold">
            <AlertCircle className="w-5 h-5" />
            <span>Failed to initialize workspace</span>
          </div>
          <p className="text-sm text-slate-300">{error}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                loadWorkspace();
              }}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium"
            >
              Retry
            </button>
            {firebaseUser && (
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  setLoading(true);
                  loadWorkspace();
                }}
                className="px-4 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-slate-200 text-sm font-medium"
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const primaryActivePath =
    workspace.learningPaths.find((p) => p.id === selectedPathId) ??
    workspace.learningPaths.find((p) => p.status === 'active');

  const openGapCount = workspace.knowledgeGaps.filter((g) => !g.resolved).length;
  const dueReviewCount = (workspace.reviewSchedules ?? []).filter((s) => {
    const st = classifyScheduleStatus(s);
    return st === 'overdue' || st === 'due';
  }).length;

  return (
    <>
      <AppShell
        activeSection={activeSection}
        onNavigate={setActiveSection}
        onStartJourney={() => openJourneyArchitect('')}
        user={workspace.user}
        activePathTitle={primaryActivePath?.title}
        openGapCount={openGapCount}
        dueReviewCount={dueReviewCount}
        isReviewer={canAccessReviews}
        onOpenRetentionReview={() => openRetentionReview()}
      >
        {actionError && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-xs text-red-300 hover:text-white underline"
            >
              Dismiss
            </button>
          </div>
        )}
        {activeSection === 'dashboard' && (
          <DashboardView
            workspace={workspace}
            onStartJourney={(prefill = '') => openJourneyArchitect(prefill)}
            onOpenLesson={handleOpenLesson}
            onOpenAssessment={handleOpenAssessment}
            onNavigate={setActiveSection}
            onResolveGap={handleResolveGap}
            onOpenRetentionReview={openRetentionReview}
            onExecuteRecommendation={handleExecuteOrchestratorRecommendation}
          />
        )}

        {activeSection === 'paths' && (
          <LearningPathsView
            workspace={workspace}
            onStartJourney={() => openJourneyArchitect('')}
            onReviewDraft={(path) => {
              setArchitectDraftPath(path);
              setArchitectPrompt('');
              setArchitectOpen(true);
            }}
            onApprovePath={handleApprovePath}
            onArchivePath={handleArchivePath}
            onDeletePath={handleDeletePath}
            onOpenLesson={handleOpenLesson}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

        {activeSection === 'explore' && (
          <ExploreSubjectsView
            onSelectSubjectPrompt={(prompt) => openJourneyArchitect(prompt)}
          />
        )}

        {activeSection === 'classroom' && (
          <ClassroomView
            workspace={workspace}
            selectedPathId={selectedPathId}
            selectedModuleId={selectedModuleId}
            selectedLessonId={selectedLessonId}
            onSelectLesson={handleOpenLesson}
            onExitClassroom={() => setActiveSection('paths')}
            onWorkspaceRefresh={loadWorkspace}
            onOpenAssessment={handleOpenAssessment}
            onOpenRetentionReview={openRetentionReview}
            onExecuteRecommendation={handleExecuteOrchestratorRecommendation}
            orchestratorIntent={classroomIntent}
            onConsumeOrchestratorIntent={() => setClassroomIntent(null)}
          />
        )}

        {activeSection === 'labs' && (
          <CodingLabsView
            workspace={workspace}
            onWorkspaceRefresh={loadWorkspace}
            onOpenLesson={handleOpenLesson}
          />
        )}

        {activeSection === 'assessments' && (
          <AssessmentsView
            workspace={workspace}
            selectedModuleId={selectedModuleId}
            initialPreset={assessmentPreset}
            onWorkspaceRefresh={loadWorkspace}
            onOpenLesson={handleOpenLesson}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

        {activeSection === 'retention' && (
          <RetentionView
            workspace={workspace}
            onWorkspaceRefresh={loadWorkspace}
            onOpenRetentionReviewModal={openRetentionReview}
            onLaunchFormalRetentionAssessment={
              handleLaunchFormalRetentionAssessment
            }
          />
        )}

        {activeSection === 'reviews' && canAccessReviews && (
          <HumanReviewsView
            workspace={workspace}
            onWorkspaceRefresh={loadWorkspace}
          />
        )}

        {activeSection === 'progress' && (
          <ProgressSkillsView
            workspace={workspace}
            onResolveGap={handleResolveGap}
            onOpenLesson={handleOpenLesson}
            onOpenRetentionReview={openRetentionReview}
            onOpenRetentionStudio={() => setActiveSection('retention')}
          />
        )}

        {activeSection === 'achievements' && <AchievementsView />}

        {activeSection === 'mentor' && (
          <MentorView
            workspace={workspace}
            selectedPathId={selectedPathId}
            selectedModuleId={selectedModuleId}
            selectedLessonId={selectedLessonId}
            onWorkspaceRefresh={loadWorkspace}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            workspace={workspace}
            onWorkspaceRefresh={loadWorkspace}
          />
        )}
      </AppShell>

      <RetentionReviewModal
        open={retentionModalOpen}
        schedules={workspace.reviewSchedules ?? []}
        attempts={workspace.reviewAttempts ?? []}
        initialScheduleId={retentionScheduleId}
        onClose={() => setRetentionModalOpen(false)}
        onWorkspaceRefresh={loadWorkspace}
        onOpenRetentionStudio={() => setActiveSection('retention')}
      />

      {architectOpen && (
        <LearningJourneyArchitect
          initialSubjectPrompt={architectPrompt}
          initialDraftPath={architectDraftPath}
          onClose={() => {
            setArchitectOpen(false);
            setArchitectDraftPath(null);
            loadWorkspace();
          }}
          onPathApproved={async (approvedPathId) => {
            setArchitectOpen(false);
            setArchitectDraftPath(null);
            await loadWorkspace();
            const refreshed = await apiClient.getWorkspace();
            const created = refreshed.learningPaths.find(
              (p) => p.id === approvedPathId
            );
            const firstMod = created?.milestones[0]?.modules[0];
            const firstLes = firstMod?.lessons[0];
            if (created && firstMod && firstLes) {
              handleOpenLesson(created.id, firstMod.id, firstLes.id);
            } else {
              setActiveSection('paths');
            }
          }}
        />
      )}
    </>
  );
}
