import { useEffect, useState, type ReactNode } from 'react';
import {
  Award,
  BookOpen,
  Brain,
  ClipboardCheck,
  Compass,
  FileCheck2,
  LayoutDashboard,
  LogIn,
  LogOut,
  Map as MapIcon,
  Menu,
  MessageSquareCode,
  Plus,
  Settings,
  TerminalSquare,
  Trophy,
  X,
} from 'lucide-react';
import type { NavSection, User } from '../../../shared/types';
import { useAuth } from '../../context/AuthContext';

interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  onStartJourney: () => void;
  user: User;
  activePathTitle?: string;
  openGapCount: number;
  dueReviewCount: number;
  isReviewer?: boolean;
  onOpenRetentionReview: () => void;
  children: ReactNode;
}

interface NavGroup {
  groupLabel: string;
  items: {
    id: NavSection;
    label: string;
    icon: typeof LayoutDashboard;
  }[];
}

function buildNavGroups(isReviewer: boolean): NavGroup[] {
  return [
    {
      groupLabel: 'Overview',
      items: [
        { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
        { id: 'paths', label: 'Paths', icon: MapIcon },
        { id: 'explore', label: 'Subjects', icon: Compass },
      ],
    },
    {
      groupLabel: 'Study',
      items: [
        { id: 'classroom', label: 'Classroom', icon: BookOpen },
        { id: 'labs', label: 'Coding Labs', icon: TerminalSquare },
        { id: 'assessments', label: 'Assessments', icon: FileCheck2 },
        { id: 'retention', label: 'Retention', icon: Brain },
        ...(isReviewer
          ? [
              {
                id: 'reviews' as NavSection,
                label: 'Human Reviews',
                icon: ClipboardCheck,
              },
            ]
          : []),
      ],
    },
    {
      groupLabel: 'Growth',
      items: [
        { id: 'progress', label: 'Progress', icon: Award },
        { id: 'achievements', label: 'Achievements', icon: Trophy },
        { id: 'mentor', label: 'AI Mentor', icon: MessageSquareCode },
        { id: 'settings', label: 'Settings', icon: Settings },
      ],
    },
  ];
}

export function AppShell({
  activeSection,
  onNavigate,
  onStartJourney,
  user,
  activePathTitle,
  openGapCount,
  dueReviewCount,
  isReviewer = false,
  onOpenRetentionReview,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const {
    firebaseUser,
    authBusy,
    authError,
    signInWithGoogle,
    signOut,
    clearAuthError,
  } = useAuth();

  const navGroups = buildNavGroups(isReviewer);
  const activeNav = navGroups
    .flatMap((g) => g.items)
    .find((item) => item.id === activeSection);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const handleSelect = (id: NavSection) => {
    onNavigate(id);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0E121B] border-r border-white/8">
      <div className="h-16 px-5 flex items-center border-b border-white/8">
        <button
          type="button"
          onClick={() => handleSelect('dashboard')}
          className="text-left font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          SkillForge AI
        </button>
      </div>

      <nav
        aria-label="Primary navigation"
        className="flex-1 overflow-y-auto px-3 py-5 space-y-6"
      >
        {navGroups.map((group) => (
          <div key={group.groupLabel} className="space-y-1">
            <div className="px-3 pb-1 text-xs font-medium text-slate-500">
              {group.groupLabel}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeSection;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full min-h-[40px] flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-600/15 text-blue-300 border border-blue-500/25'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'progress' && openGapCount > 0 && (
                    <span className="text-xs font-mono tabular-nums text-amber-400 shrink-0">
                      {openGapCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="p-4 border-t border-white/8 space-y-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-100 truncate">
            {firebaseUser?.displayName || user.displayName}
          </div>
          <div className="text-xs text-slate-400 truncate">
            {firebaseUser ? firebaseUser.email : 'Local workspace'}
          </div>
        </div>

        {authError && (
          <div className="p-2 rounded border border-red-500/25 bg-red-500/10 text-xs text-red-200 flex items-start justify-between gap-2">
            <span className="line-clamp-2">{authError}</span>
            <button
              type="button"
              onClick={clearAuthError}
              aria-label="Dismiss auth error"
              className="text-red-300 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {firebaseUser ? (
          <button
            type="button"
            onClick={signOut}
            disabled={authBusy}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-white/10 hover:bg-white/[0.05] text-xs font-medium text-slate-200 disabled:opacity-50 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={signInWithGoogle}
            disabled={authBusy}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-white/10 hover:border-blue-500/40 hover:bg-blue-500/[0.06] text-xs font-medium text-slate-200 disabled:opacity-50 whitespace-nowrap"
          >
            <LogIn className="w-3.5 h-3.5 text-blue-400" />
            <span>Sign in with Google</span>
          </button>
        )}
      </div>
    </div>
  );

  const isClassroomStudio = activeSection === 'classroom';

  return (
    <div
      className={
        isClassroomStudio
          ? 'h-screen overflow-hidden bg-[#0B0E14] text-slate-100 flex'
          : 'min-h-screen bg-[#0B0E14] text-slate-100 flex'
      }
    >
      {/* Desktop sidebar (hidden in full-bleed Classroom Studio) */}
      {!isClassroomStudio && (
        <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
          {sidebarContent}
        </aside>
      )}

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="fixed inset-0 z-50 lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-68 max-w-[85vw] h-full z-10">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-3 right-3 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!isClassroomStudio && (
          <header className="sticky top-0 z-30 h-16 bg-[#0B0E14]/95 backdrop-blur border-b border-white/8 px-4 sm:px-8 flex items-center justify-between gap-4 sm:gap-8">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="lg:hidden p-2 -ml-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.06] shrink-0"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="font-display font-semibold text-slate-100 whitespace-nowrap shrink-0">
                  {activeNav?.label}
                </span>
                {activePathTitle &&
                  (activeSection === 'assessments' ||
                    activeSection === 'retention') && (
                    <>
                      <span
                        className="text-slate-600 hidden sm:inline"
                        aria-hidden="true"
                      >
                        /
                      </span>
                      <span className="text-slate-400 truncate hidden sm:inline max-w-md">
                        {activePathTitle}
                      </span>
                    </>
                  )}
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {dueReviewCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenRetentionReview}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15 text-amber-200 text-xs font-medium whitespace-nowrap shrink-0"
                >
                  <Brain className="w-3.5 h-3.5 text-amber-300" />
                  <span className="tabular-nums">{dueReviewCount} Due</span>
                </button>
              )}

              <button
                type="button"
                onClick={onStartJourney}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>New Path</span>
              </button>
            </div>
          </header>
        )}

        <main
          className={
            isClassroomStudio
              ? 'flex-1 min-h-0 w-full flex flex-col overflow-hidden'
              : 'flex-1 w-full max-w-[1200px] mx-auto px-4 sm:px-8 py-8'
          }
        >
          {children}
        </main>
      </div>
    </div>
  );
}
