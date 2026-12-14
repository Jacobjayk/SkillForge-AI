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

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  color: string;
  shape: 'ribbon' | 'diamond' | 'spark';
  rot: number;
  vRot: number;
  wobble: number;
  wobbleSpeed: number;
  gravity: number;
  drag: number;
  life: number;
  maxLife: number;
}

const FORGE_PALETTE = [
  '#34d399', // emerald
  '#22d3ee', // cyan
  '#fbbf24', // forge gold
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#fb7185', // coral
];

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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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

  // Foreground canvas forge celebration burst (renders in front of modal at z-30)
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    const syncSize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    syncSize();
    window.addEventListener('resize', syncSize);

    const particles: ConfettiParticle[] = [];

    const spawnCannon = (originX: number, originY: number, baseAngle: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const spread = (Math.random() - 0.5) * 0.9;
        const angle = baseAngle + spread;
        const speed = 5.2 + Math.random() * 7.8;
        const roll = Math.random();
        const shape: ConfettiParticle['shape'] =
          roll < 0.5 ? 'ribbon' : roll < 0.78 ? 'diamond' : 'spark';
        particles.push({
          x: originX,
          y: originY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          w: shape === 'spark' ? 3.5 + Math.random() * 3 : 6 + Math.random() * 6,
          h: shape === 'ribbon' ? 3 + Math.random() * 3.5 : 6 + Math.random() * 4,
          color: FORGE_PALETTE[Math.floor(Math.random() * FORGE_PALETTE.length)],
          shape,
          rot: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.24,
          wobble: Math.random() * Math.PI * 2,
          wobbleSpeed: 0.08 + Math.random() * 0.08,
          gravity: shape === 'spark' ? 0.14 : 0.17,
          drag: 0.985,
          life: 0,
          maxLife: 135 + Math.floor(Math.random() * 55),
        });
      }
    };

    const spawnRadialCrown = (originX: number, originY: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI + Math.random() * Math.PI * 2;
        const speed = 3 + Math.random() * 6.5;
        const shape: ConfettiParticle['shape'] =
          Math.random() < 0.45 ? 'spark' : 'ribbon';
        particles.push({
          x: originX,
          y: originY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 2.2,
          w: shape === 'spark' ? 3 + Math.random() * 2.8 : 5 + Math.random() * 5,
          h: shape === 'spark' ? 3 : 2.8 + Math.random() * 2.5,
          color: FORGE_PALETTE[Math.floor(Math.random() * FORGE_PALETTE.length)],
          shape,
          rot: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.22,
          wobble: Math.random() * Math.PI * 2,
          wobbleSpeed: 0.1,
          gravity: 0.15,
          drag: 0.982,
          life: 0,
          maxLife: 120 + Math.floor(Math.random() * 45),
        });
      }
    };

    const cardLeft = Math.max(40, width * 0.5 - 220);
    const cardRight = Math.min(width - 40, width * 0.5 + 220);
    const midY = height * 0.52;
    const crownY = height * 0.34;

    // Wave 1: Side cannons framing the modal + ember ring around check badge
    spawnCannon(cardLeft, midY, -Math.PI * 0.32, 34);
    spawnCannon(cardRight, midY, -Math.PI * 0.68, 34);
    spawnRadialCrown(width * 0.5, crownY, 26);

    // Wave 2: Secondary crown shimmer slightly delayed
    const wave2Timer = window.setTimeout(() => {
      spawnCannon(width * 0.5 - 90, crownY, -Math.PI * 0.58, 22);
      spawnCannon(width * 0.5 + 90, crownY, -Math.PI * 0.42, 22);
    }, 280);

    let rafId = 0;
    const renderFrame = () => {
      ctx.clearRect(0, 0, width, height);
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += 1;
        if (p.life >= p.maxLife || p.y > height + 40) {
          particles.splice(i, 1);
          continue;
        }
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.wobble += p.wobbleSpeed;
        p.x += p.vx + Math.sin(p.wobble) * 0.45;
        p.y += p.vy;
        p.rot += p.vRot;

        const progress = p.life / p.maxLife;
        const alpha = progress < 0.72 ? 1 : Math.max(0, (1 - progress) / 0.28);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;

        if (p.shape === 'spark') {
          ctx.shadowColor = p.color;
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.arc(0, 0, p.w * 0.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.shape === 'diamond') {
          const halfW = p.w * 0.5;
          const halfH = p.h * 0.5;
          ctx.beginPath();
          ctx.moveTo(0, -halfH);
          ctx.lineTo(halfW, 0);
          ctx.lineTo(0, halfH);
          ctx.lineTo(-halfW, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          // Tumbling 3D ribbon simulated by cosine width scale
          const flipScale = 0.35 + 0.65 * Math.abs(Math.cos(p.wobble * 1.4));
          ctx.fillRect(-p.w * 0.5, -p.h * 0.5 * flipScale, p.w, p.h * flipScale);
        }
        ctx.restore();
      }

      if (particles.length > 0) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.clearTimeout(wave2Timer);
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncSize);
      ctx.clearRect(0, 0, width, height);
    };
  }, [open]);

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
        className="sf-modal-enter relative z-20 w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative rounded-2xl border border-emerald-400/30 bg-[#0D1324] shadow-[0_24px_80px_rgba(0,0,0,0.65)] overflow-hidden">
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
            {/* Vivid celebratory check badge with emerald/cyan pulse rings */}
            <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
              <span
                aria-hidden="true"
                className="sf-badge-ring pointer-events-none absolute inset-0 rounded-full border border-emerald-400/55"
              />
              <span
                aria-hidden="true"
                className="sf-badge-ring-delayed pointer-events-none absolute inset-0 rounded-full border border-cyan-400/45"
              />
              <div className="relative w-16 h-16 rounded-full bg-emerald-400 text-slate-950 flex items-center justify-center shadow-[0_0_32px_rgba(52,211,153,0.45)]">
                <Check className="w-9 h-9 stroke-[3]" />
              </div>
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
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-white/12 bg-white/4 hover:bg-white/8 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors"
              >
                <Eye className="w-3.5 h-3.5 shrink-0" />
                <span>Review Solution</span>
              </button>
              <button
                type="button"
                data-testid="challenge-complete-continue-btn"
                onClick={onContinue}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-linear-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-xs font-semibold text-white shadow-lg shadow-emerald-950/40 whitespace-nowrap transition-all"
              >
                <span>{primaryLabel}</span>
                {canAdvance && <ArrowRight className="w-3.5 h-3.5 shrink-0" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Foreground confetti & forge sparks burst above the modal card */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-testid="challenge-celebration-canvas"
        className="pointer-events-none fixed inset-0 z-30"
      />
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
}
