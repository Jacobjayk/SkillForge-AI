import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import type {
  LearningPath,
  NavSection,
  WorkspaceSnapshot,
} from '../shared/types';
import { LearningJourneyArchitect } from './components/architect/LearningJourneyArchitect';
import { AppShell } from './components/layout/AppShell';
import { RetentionReviewModal } from './components/retention/RetentionReviewModal';
import { AssessmentsView } from './components/views/AssessmentsView';
import { ClassroomView } from './components/views/ClassroomView';
import { CodingLabsView } from './components/views/CodingLabsView';
import { DashboardView } from './components/views/DashboardView';
import { ExploreSubjectsView } from './components/views/ExploreSubjectsView';
import { LearningPathsView } from './components/views/LearningPathsView';
import { MentorView } from './components/views/MentorView';
import { ProgressSkillsView } from './components/views/ProgressSkillsView';
import { SettingsView } from './components/views/SettingsView';
import { useAuth } from './context/AuthContext';
import { apiClient } from './services/apiClient';
import { classifyScheduleStatus } from './utils/retention';

export default function App() {
  const { firebaseUser, authReady } = useAuth();
  const prevUidRef = useRef<string | null | undefined>(undefined);

  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [architectOpen, setArchitectOpen] = useState(false);
  const [architectPrompt, setArchitectPrompt] = useState('');

  const [retentionModalOpen, setRetentionModalOpen] = useState(false);
  const [retentionScheduleId, setRetentionScheduleId] = useState<string | null>(
    null
  );

  const [selectedPathId, setSelectedPathId] = useState<string | null>(null);
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(null);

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

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // Refresh workspace seamlessly if Firebase auth identity changes after mount
  useEffect(() => {
    if (!authReady) return;
    const currentUid = firebaseUser?.uid ?? null;
    if (prevUidRef.current === undefined) {
      prevUidRef.current = currentUid;
      if (currentUid !== null) {
        loadWorkspace();
      }
      return;
    }
    if (prevUidRef.current !== currentUid) {
      prevUidRef.current = currentUid;
      loadWorkspace();
    }
  }, [authReady, firebaseUser?.uid, loadWorkspace]);

  const openJourneyArchitect = (prefill = '') => {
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

  const handleApprovePath = async (pathId: string) => {
    await apiClient.updatePath(pathId, { approve: true });
    await loadWorkspace();
  };

  const handleArchivePath = async (
    pathId: string,
    status: LearningPath['status']
  ) => {
    await apiClient.updatePath(pathId, { status });
    await loadWorkspace();
  };

  const handleDeletePath = async (pathId: string) => {
    await apiClient.deletePath(pathId);
    await loadWorkspace();
  };

  const handleResolveGap = async (gapId: string, resolved: boolean) => {
    await apiClient.resolveGap(gapId, resolved);
    await loadWorkspace();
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
        onOpenRetentionReview={() => openRetentionReview()}
      >
        {activeSection === 'dashboard' && (
          <DashboardView
            workspace={workspace}
            onStartJourney={() => openJourneyArchitect('')}
            onOpenLesson={handleOpenLesson}
            onOpenAssessment={handleOpenAssessment}
            onNavigate={setActiveSection}
            onResolveGap={handleResolveGap}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

        {activeSection === 'paths' && (
          <LearningPathsView
            workspace={workspace}
            onStartJourney={() => openJourneyArchitect('')}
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
            onWorkspaceRefresh={loadWorkspace}
            onOpenAssessment={handleOpenAssessment}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

        {activeSection === 'labs' && (
          <CodingLabsView
            workspace={workspace}
            onWorkspaceRefresh={loadWorkspace}
          />
        )}

        {activeSection === 'assessments' && (
          <AssessmentsView
            workspace={workspace}
            selectedModuleId={selectedModuleId}
            onWorkspaceRefresh={loadWorkspace}
            onOpenLesson={handleOpenLesson}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

        {activeSection === 'progress' && (
          <ProgressSkillsView
            workspace={workspace}
            onResolveGap={handleResolveGap}
            onOpenLesson={handleOpenLesson}
            onOpenRetentionReview={openRetentionReview}
          />
        )}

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
        initialScheduleId={retentionScheduleId}
        onClose={() => setRetentionModalOpen(false)}
        onWorkspaceRefresh={loadWorkspace}
      />

      {architectOpen && (
        <LearningJourneyArchitect
          initialSubjectPrompt={architectPrompt}
          onClose={() => {
            setArchitectOpen(false);
            loadWorkspace();
          }}
          onPathApproved={async (approvedPathId) => {
            setArchitectOpen(false);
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
