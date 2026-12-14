import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Eye, ShieldCheck, Sparkles, X } from 'lucide-react';

export interface ChallengeCompleteModalProps {
  open: boolean;
  lessonTitle: string;
  scorePercent: number;
  passedTests?: number;
  totalTests?: number;
  durationMs?: number;
  verificationLabel: string;
  assistanceLabel: string;
  hasNextLesson: boolean;
  hasModuleQuiz: boolean;
  autoAdvance: boolean;
  onToggleAutoAdvance: (next: boolean) => void;
  onReviewSolution: () => void;
  onContinue: () => void;
}

const CONFETTI_SPECS = [
  { tx: '-88px', ty: '-58px', color: 'bg-emerald-400', size: 'w-2 h-2 rounded-xs', delay: '0ms' },
  { tx: '-62px', ty: '-82px', color: 'bg-cyan-400', size: 'w-1.5 h-3 rounded-full', delay: '60ms' },
  { tx: '-26px', ty: '-92px', color: 'bg-blue-400', size: 'w-2 h-2 rounded-full', delay: '30ms' },
  { tx: '30px', ty: '-90px', color: 'bg-emerald-300', size: 'w-1.5 h-3 rounded-xs', delay: '45ms' },
  { tx: '68px', ty: '-76px', color: 'bg-amber-300', size: 'w-2 h-2 rounded-full', delay: '80ms' },
  { tx: '92px', ty: '-52px', color: 'bg-cyan-300', size: 'w-2 h-2 rounded-xs', delay: '20ms' },
  { tx: '-96px', ty: '-14px', color: 'bg-teal-400', size: 'w-2 h-1.5 rounded-xs', delay: '90ms' },
  { tx: '96px', ty: '-16px', color: 'bg-sky-400', size: 'w-2 h-1.5 rounded-xs', delay: '70ms' },
  { tx: '-54px', ty: '28px', color: 'bg-emerald-400', size: 'w-1.5 h-1.5 rounded-full', delay: '100ms' },
  { tx: '58px', ty: '26px', color: 'bg-cyan-400', size: 'w-1.5 h-1.5 rounded-full', delay: '110ms' },
] as const;

export function ChallengeCompleteModal({
  open,
  lessonTitle,
  scorePercent,
  passedTests,
  totalTests,
  durationMs,
  verificationLabel,
  assistanceLabel,
  hasNextLesson,
  hasModuleQuiz,
  autoAdvance,
  onToggleAutoAdvance,
  onReviewSolution,
  onContinue,
}: ChallengeCompleteModalProps) {
  const canAdvance = hasNextLesson || hasModuleQuiz;
  const [countdown, setCountdown] = useState<number | null>(null);
  const onContinueRef = useRef(onContinue);
  onContinueRef.current = onContinue;

  useEffect(() => {
    if (!open || !autoAdvance || !canAdvance) {
      setCountdown(null);
      return;
    }
    setCountdown(3);
    const interval = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(interval);
          onContinueRef.current();
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [open, autoAdvance, canAdvance]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onReviewSolution();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onReviewSolution]);

  if (!open) return null;

  const primaryLabel = hasNextLesson
    ? 'Complete & Continue'
    : hasModuleQuiz
      ? 'Open Module Quiz'
      : 'Done';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="challenge-complete-heading"
      data-testid="challenge-complete-modal"
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onReviewSolution}
    >
      <div
        className="relative w-full max-w-md rounded-2xl border border-emerald-400/25 bg-[#0C1220] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-1 w-full bg-linear-to-r from-emerald-400 via-cyan-400 to-blue-500" />

        <button
          type="button"
          onClick={onReviewSolution}
          aria-label="Close completion dialog"
          className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/6 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="px-6 pt-8 pb-6 text-center space-y-5">
          {/* Celebratory forge emblem + lightweight CSS spark burst */}
          <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
            {CONFETTI_SPECS.map((piece, idx) => (
              <span
                key={idx}
                aria-hidden="true"
                style={
                  {
                    '--tx': piece.tx,
                    '--ty': piece.ty,
                    animationDelay: piece.delay,
                  } as React.CSSProperties
                }
                className={`sf-confetti-piece pointer-events-none absolute ${piece.size} ${piece.color}`}
              />
            ))}
            <div className="w-16 h-16 rounded-full bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center shadow-[0_0_28px_rgba(16,185,129,0.28)]">
              <CheckCircle2 className="w-9 h-9 text-emerald-400" />
            </div>
          </div>

          <div className="space-y-1.5">
            <h2
              id="challenge-complete-heading"
              className="text-xl font-bold tracking-tight text-white"
            >
              Challenge Forged!
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Nice work solving{' '}
              <span className="font-medium text-emerald-300">{lessonTitle}</span>.
            </p>
          </div>

          {/* SkillForge verification telemetry strip */}
          <div className="rounded-xl border border-white/8 bg-[#101829] px-3.5 py-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11px] font-mono">
            <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              {Math.round(scorePercent)}%
            </span>
            {typeof passedTests === 'number' &&
              typeof totalTests === 'number' &&
              totalTests > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-slate-200">
                    {passedTests}/{totalTests} tests
                    {typeof durationMs === 'number' && durationMs > 0
                      ? ` (${durationMs}ms)`
                      : ''}
                  </span>
                </>
              )}
            <span className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1 text-cyan-300">
              <ShieldCheck className="w-3.5 h-3.5" />
              {verificationLabel}
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-300">{assistanceLabel}</span>
          </div>

          {/* Auto-advance preference toggle */}
          {canAdvance && (
            <div className="rounded-xl border border-white/8 bg-white/3 px-3.5 py-2.5 flex items-center justify-between gap-3 text-left">
              <div>
                <div className="text-xs font-medium text-slate-200">
                  Auto-advance to next lesson
                </div>
                {countdown !== null && (
                  <div className="text-[11px] text-cyan-300 font-mono">
                    Continuing in {countdown}s...{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setCountdown(null);
                        onToggleAutoAdvance(false);
                      }}
                      className="underline hover:text-white ml-1"
                    >
                      Stay here
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoAdvance}
                aria-label="Auto-advance to next lesson"
                onClick={() => onToggleAutoAdvance(!autoAdvance)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                  autoAdvance
                    ? 'bg-emerald-500 border-emerald-400'
                    : 'bg-slate-700 border-white/15'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    autoAdvance ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          )}

          {/* Primary actions */}
          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onReviewSolution}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-white/12 bg-white/4 hover:bg-white/8 text-xs font-medium text-slate-200 transition-colors"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Review Solution</span>
            </button>
            <button
              type="button"
              data-testid="challenge-complete-continue-btn"
              onClick={onContinue}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-linear-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-xs font-semibold text-white shadow-lg shadow-emerald-950/40 transition-all"
            >
              <span>{primaryLabel}</span>
              {canAdvance && <ArrowRight className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
