import { useState } from 'react';
import { Check, Loader2, LogIn, LogOut, RotateCcw } from 'lucide-react';
import type { LearnerProfile, WorkspaceSnapshot } from '../../../shared/types';
import { useAuth } from '../../context/AuthContext';
import { apiClient } from '../../services/apiClient';
import { AIProvidersPanel } from '../settings/AIProvidersPanel';
import { AIModelRoutingPanel } from '../settings/AIModelRoutingPanel';
import { AIUsagePanel } from '../settings/AIUsagePanel';
import { AIBenchmarksPanel } from '../settings/AIBenchmarksPanel';

interface SettingsViewProps {
  workspace: WorkspaceSnapshot;
  onWorkspaceRefresh: () => Promise<void>;
}

export function SettingsView({
  workspace,
  onWorkspaceRefresh,
}: SettingsViewProps) {
  const { firebaseUser, authBusy, signInWithGoogle, signOut } = useAuth();
  const [primaryRole, setPrimaryRole] = useState(workspace.profile.primaryRole);
  const [experienceLevel, setExperienceLevel] = useState(
    workspace.profile.experienceLevel
  );
  const [weeklyHoursAvailable, setWeeklyHoursAvailable] = useState(
    workspace.profile.weeklyHoursAvailable
  );
  const [preferredApproach, setPreferredApproach] = useState(
    workspace.profile.preferredApproach
  );
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      await apiClient.updateProfile({
        primaryRole,
        experienceLevel,
        weeklyHoursAvailable,
        preferredApproach,
      });
      await onWorkspaceRefresh();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setResetError(null);
    try {
      await apiClient.resetWorkspace();
      await onWorkspaceRefresh();
      setConfirmReset(false);
    } catch (err) {
      setResetError(
        err instanceof Error ? err.message : 'Workspace reset is unavailable.'
      );
      setConfirmReset(false);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Settings</h1>
        <p className="text-sm text-slate-400 mt-1">
          Adjust your study preferences and account session.
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4"
      >
        <h2 className="font-display text-base font-semibold text-white">
          Study Profile
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="settings-role"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Role / Focus
            </label>
            <input
              id="settings-role"
              type="text"
              value={primaryRole}
              onChange={(e) => setPrimaryRole(e.target.value)}
              className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="settings-exp"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Experience Level
            </label>
            <select
              id="settings-exp"
              value={experienceLevel}
              onChange={(e) =>
                setExperienceLevel(
                  e.target.value as LearnerProfile['experienceLevel']
                )
              }
              className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option>
              <option value="advanced">Advanced</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="settings-hours"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Weekly Study Hours
            </label>
            <input
              id="settings-hours"
              type="number"
              min={1}
              max={60}
              value={weeklyHoursAvailable}
              onChange={(e) =>
                setWeeklyHoursAvailable(Number(e.target.value) || 4)
              }
              className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="settings-approach"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Preferred Style
            </label>
            <select
              id="settings-approach"
              value={preferredApproach}
              onChange={(e) =>
                setPreferredApproach(
                  e.target.value as LearnerProfile['preferredApproach']
                )
              }
              className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="hands_on_first">Hands-on First</option>
              <option value="theory_then_practice">Theory Then Practice</option>
              <option value="project_driven">Project-Driven</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <div className="text-xs text-emerald-400">
            {savedNotice && (
              <span className="inline-flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                <span>Saved</span>
              </span>
            )}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Save Changes</span>
          </button>
        </div>
      </form>

      <AIProvidersPanel />

      <AIModelRoutingPanel />

      <AIUsagePanel />

      <AIBenchmarksPanel />

      <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
        <h2 className="font-display text-base font-semibold text-white">
          Account &amp; Workspace
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-4 text-sm">
          <div>
            <div className="text-slate-200 font-medium">
              {firebaseUser
                ? firebaseUser.displayName || firebaseUser.email
                : 'Local Workspace'}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              {firebaseUser
                ? 'Progress synced to your signed-in Google account.'
                : 'Sign in with Google to save progress under your account.'}
            </p>
          </div>

          {firebaseUser ? (
            <button
              type="button"
              onClick={signOut}
              disabled={authBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={signInWithGoogle}
              disabled={authBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign in with Google</span>
            </button>
          )}
        </div>

        <div className="pt-3 border-t border-white/8 flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs text-slate-400">
            Clear all learning paths and progress to start fresh from scratch.
            {resetError && (
              <p className="text-red-300 mt-1">{resetError}</p>
            )}
          </div>
          {confirmReset ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-3 py-1.5 rounded-lg border border-white/10 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReset}
                disabled={resetting}
                className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-medium text-white"
              >
                {resetting ? 'Clearing...' : 'Confirm Clear'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Start Fresh</span>
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
