import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, Eye, ShieldCheck, Sparkles, X } from 'lucide-react';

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
  { tx: '-190px', ty: '-175px', rot: '260deg', color: 'bg-emerald-400', size: 'w-2 h-2 rounded-xs', delay: '0ms' },
  { tx: '-145px', ty: '-210px', rot: '-210deg', color: 'bg-cyan-400', size: 'w-1.5 h-3.5 rounded-full', delay: '40ms' },
  { tx: '-95px', ty: '-225px', rot: '310deg', color: 'bg-amber-300', size: 'w-2.5 h-1.5 rounded-xs', delay: '70ms' },
  { tx: '-42px', ty: '-230px', rot: '-180deg', color: 'bg-violet-400', size: 'w-2 h-2 rounded-full', delay: '20ms' },
  { tx: '18px', ty: '-235px', rot: '220deg', color: 'bg-rose-400', size: 'w-1.5 h-3 rounded-xs', delay: '55ms' },
  { tx: '72px', ty: '-222px', rot: '-270deg', color: 'bg-sky-400', size: 'w-2.5 h-1.5 rounded-xs', delay: '90ms' },
  { tx: '128px', ty: '-205px', rot: '295deg', color: 'bg-yellow-300', size: 'w-2 h-2 rounded-full', delay: '30ms' },
  { tx: '184px', ty: '-172px', rot: '-240deg', color: 'bg-fuchsia-400', size: 'w-1.5 h-3.5 rounded-xs', delay: '65ms' },
  { tx: '-230px', ty: '-108px', rot: '190deg', color: 'bg-cyan-300', size: 'w-2 h-1.5 rounded-xs', delay: '85ms' },
  { tx: '-240px', ty: '-36px', rot: '-300deg', color: 'bg-rose-400', size: 'w-2 h-2 rounded-full', delay: '15ms' },
  { tx: '-228px', ty: '42px', rot: '250deg', color: 'bg-amber-400', size: 'w-1.5 h-3 rounded-xs', delay: '110ms' },
  { tx: '-205px', ty: '122px', rot: '-195deg', color: 'bg-emerald-300', size: 'w-2 h-2 rounded-xs', delay: '140ms' },
  { tx: '228px', ty: '-112px', rot: '-220deg', color: 'bg-emerald-400', size: 'w-2 h-1.5 rounded-xs', delay: '50ms' },
  { tx: '242px', ty: '-34px', rot: '285deg', color: 'bg-violet-400', size: 'w-2 h-2 rounded-full', delay: '95ms' },
  { tx: '225px', ty: '46px', rot: '-260deg', color: 'bg-sky-300', size: 'w-1.5 h-3 rounded-xs', delay: '120ms' },
  { tx: '202px', ty: '126px', rot: '205deg', color: 'bg-yellow-300', size: 'w-2 h-2 rounded-xs', delay: '150ms' },
  { tx: '-156px', ty: '188px', rot: '275deg', color: 'bg-fuchsia-400', size: 'w-2 h-2 rounded-full', delay: '130ms' },
  { tx: '-86px', ty: '210px', rot: '-235deg', color: 'bg-sky-400', size: 'w-1.5 h-3 rounded-xs', delay: '165ms' },
  { tx: '88px', ty: '208px', rot: '240deg', color: 'bg-emerald-400', size: 'w-2.5 h-1.5 rounded-xs', delay: '175ms' },
  { tx: '158px', ty: '186px', rot: '-290deg', color: 'bg-rose-300', size: 'w-2 h-2 rounded-full', delay: '145ms' },
  { tx: '-118px', ty: '-132px', rot: '170deg', color: 'bg-yellow-300', size: 'w-1.5 h-2.5 rounded-xs', delay: '180ms' },
  { tx: '120px', ty: '-134px', rot: '-175deg', color: 'bg-cyan-300', size: 'w-1.5 h-2.5 rounded-xs', delay: '190ms' },
  { tx: '-168px', ty: '-68px', rot: '330deg', color: 'bg-violet-300', size: 'w-2 h-1.5 rounded-xs', delay: '205ms' },
  { tx: '170px', ty: '-66px', rot: '-325deg', color: 'bg-amber-300', size: 'w-2 h-1.5 rounded-xs', delay: '215ms' },
  { tx: '-164px', ty: '84px', rot: '215deg', color: 'bg-cyan-400', size: 'w-2 h-2 rounded-full', delay: '220ms' },
  { tx: '166px', ty: '86px', rot: '-215deg', color: 'bg-emerald-300', size: 'w-2 h-2 rounded-full', delay: '230ms' },
  { tx: '-58px', ty: '-185px', rot: '250deg', color: 'bg-emerald-300', size: 'w-2 h-1.5 rounded-xs', delay: '125ms' },
  { tx: '58px', ty: '-182px', rot: '-250deg', color: 'bg-fuchsia-300', size: 'w-2 h-1.5 rounded-xs', delay: '135ms' },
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
    ? 'Mark Completed & Continue'
    : hasModuleQuiz
      ? 'Open Module Quiz'
      : 'Done';

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="challenge-complete-heading"
      data-testid="challenge-complete-modal"
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 overflow-hidden"
      onClick={onReviewSolution}
    >
      <div
        className="relative w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Unclipped multi-color confetti burst radiating around the dialog */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 overflow-visible"
        >
          {CONFETTI_SPECS.map((piece, idx) => (
            <span
              key={idx}
              style={
                {
                  top: '36%',
                  left: '50%',
                  '--tx': piece.tx,
                  '--ty': piece.ty,
                  '--rot': piece.rot,
                  animationDelay: piece.delay,
                } as React.CSSProperties
              }
              className={`sf-confetti-piece pointer-events-none absolute ${piece.size} ${piece.color}`}
            />
          ))}
        </div>

        <div className="relative z-20 rounded-2xl border border-emerald-400/30 bg-[#0D1324] shadow-[0_24px_80px_rgba(0,0,0,0.65)] overflow-hidden">
          <div className="h-1 w-full bg-linear-to-r from-emerald-400 via-cyan-400 to-indigo-500" />

          <button
            type="button"
            onClick={onReviewSolution}
            aria-label="Close completion dialog"
            className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/6 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="px-6 pt-8 pb-6 text-center space-y-5">
            {/* Vivid celebratory check badge */}
            <div className="mx-auto w-16 h-16 rounded-full bg-emerald-400 text-slate-950 flex items-center justify-center shadow-[0_0_32px_rgba(52,211,153,0.45)]">
              <Check className="w-9 h-9 stroke-[3]" />
            </div>

            <div className="space-y-1.5">
              <h2
                id="challenge-complete-heading"
                className="text-xl font-bold tracking-tight text-white"
              >
                Challenge Complete!
              </h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                Great job! You solved{' '}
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
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
}
