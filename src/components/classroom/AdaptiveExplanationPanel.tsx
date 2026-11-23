import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  Eye,
  EyeOff,
  Lightbulb,
  Loader2,
  RefreshCw,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AdaptiveExplanationResponse,
  Competency,
  ExplanationRequestMode,
} from '../../../shared/types';
import {
  formatAdaptiveContextMetadata,
  formatExampleKindLabel,
} from '../../utils/adaptiveExplanationUi';
import { CodeBlock } from '../common/CodeBlock';
import { renderInline, RichText } from '../common/RichText';

interface AdaptiveExplanationPanelProps {
  lessonTitle: string;
  moduleCompetencies: Competency[];
  selectedCompetencyId?: string;
  onChangeCompetencyId?: (competencyId: string) => void;
  questionDraft: string;
  onChangeQuestionDraft: (value: string) => void;
  loading: boolean;
  activeRequestMode: ExplanationRequestMode | null;
  error: string | null;
  response: AdaptiveExplanationResponse | null;
  onRequestExplanation: (mode: ExplanationRequestMode) => void;
  onDismissError: () => void;
  onDismissExplanation: () => void;
}

export function AdaptiveExplanationPanel({
  lessonTitle,
  moduleCompetencies,
  selectedCompetencyId,
  onChangeCompetencyId,
  questionDraft,
  onChangeQuestionDraft,
  loading,
  activeRequestMode,
  error,
  response,
  onRequestExplanation,
  onDismissError,
  onDismissExplanation,
}: AdaptiveExplanationPanelProps) {
  const [selfCheckRevealed, setSelfCheckRevealed] = useState(false);

  const handleTrigger = (mode: ExplanationRequestMode) => {
    setSelfCheckRevealed(false);
    onRequestExplanation(mode);
  };

  const renderDiagram = () => {
    const visual = response?.explanation.visualRepresentation;
    if (!visual || visual.nodes.length === 0) return null;
    const nodeById = new Map(visual.nodes.map((n) => [n.id, n]));

    return (
      <div className="p-4 rounded-lg border border-white/10 bg-[#0B0E14] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-white">{visual.title}</h4>
          <span className="text-[11px] text-slate-400 capitalize">
            {visual.diagramType.replace('_', ' ')}
          </span>
        </div>

        {visual.edges.length > 0 && (
          <ol className="space-y-1.5">
            {visual.edges.map((edge, idx) => {
              const fromNode = nodeById.get(edge.from);
              const toNode = nodeById.get(edge.to);
              return (
                <li
                  key={`${edge.from}-${edge.to}-${idx}`}
                  className="flex flex-wrap items-center gap-1.5 text-xs text-slate-200"
                >
                  <span className="font-mono text-slate-500 tabular-nums w-4">
                    {idx + 1}.
                  </span>
                  <span className="font-medium text-blue-300">
                    {fromNode?.label ?? edge.from}
                  </span>
                  <ArrowRight
                    className="w-3 h-3 text-slate-500 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="text-slate-400 italic">{edge.label}</span>
                  <ArrowRight
                    className="w-3 h-3 text-slate-500 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-slate-100">
                    {toNode?.label ?? edge.to}
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {visual.nodes.map((node) => (
            <div
              key={node.id}
              className="p-3 rounded-lg bg-[#111622] border border-white/8 space-y-1"
            >
              <div className="text-xs font-mono text-blue-300">{node.label}</div>
              <div className="text-xs text-slate-300 leading-relaxed">
                {node.role}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const metadataParts = response
    ? formatAdaptiveContextMetadata(response)
    : [];

  return (
    <section
      aria-label="Adaptive Explanation Controls"
      className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4"
    >
      <div className="space-y-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
            <Compass className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
            <span className="font-semibold text-slate-100">
              Adaptive Teaching Assistant
            </span>
            {moduleCompetencies.length === 1 && (
              <span className="text-slate-400">
                <span className="mr-2" aria-hidden="true">·</span>
                {moduleCompetencies[0].code} {moduleCompetencies[0].title}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Tailors explanations for <span className="text-slate-200">{lessonTitle}</span> using your demonstrated progress, prerequisites, and common sticking points.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => handleTrigger('help_understand')}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap transition-colors"
          >
            {loading && activeRequestMode === 'help_understand' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>Help me understand</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => handleTrigger('explain_differently')}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors"
          >
            {loading && activeRequestMode === 'explain_differently' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-slate-300" />
            )}
            <span>Explain differently</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => handleTrigger('practical_example')}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors"
          >
            {loading && activeRequestMode === 'practical_example' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
            ) : (
              <Wrench className="w-3.5 h-3.5 text-slate-300" />
            )}
            <span>Practical example</span>
          </button>
        </div>
      </div>

      {/* Optional focus prompt and competency selector (when module covers multiple competencies) */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        {moduleCompetencies.length > 1 && onChangeCompetencyId && (
          <div className="sm:w-64 shrink-0">
            <label htmlFor="adaptive-competency-select" className="sr-only">
              Target competency
            </label>
            <select
              id="adaptive-competency-select"
              value={selectedCompetencyId ?? moduleCompetencies[0].id}
              onChange={(e) => onChangeCompetencyId(e.target.value)}
              disabled={loading}
              className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {moduleCompetencies.map((comp) => (
                <option key={comp.id} value={comp.id}>
                  {comp.code} — {comp.title}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex-1 min-w-0">
          <label htmlFor="adaptive-question-input" className="sr-only">
            Specific question or sticking point (optional)
          </label>
          <input
            id="adaptive-question-input"
            type="text"
            maxLength={500}
            value={questionDraft}
            onChange={(e) => onChangeQuestionDraft(e.target.value)}
            disabled={loading}
            placeholder="Optional: tell us what feels confusing (e.g., why does Scoped fail inside Singleton?)..."
            className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="p-4 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] flex items-center gap-3 text-xs text-blue-100"
        >
          <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
          <span>
            Analyzing your persisted knowledge state, prerequisites, and recent attempts to prepare a tailored explanation...
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-200"
        >
          <div className="space-y-1">
            <div className="font-semibold text-red-100">
              Could not generate an adaptive explanation
            </div>
            <div>
              {error} The original lesson below remains intact for study.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleTrigger(activeRequestMode ?? 'help_understand')}
              className="px-3 py-1.5 rounded-lg border border-red-400/30 hover:bg-red-500/15 text-xs font-medium text-red-100 whitespace-nowrap"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss adaptive explanation error"
              className="p-1.5 rounded hover:bg-red-500/15 text-red-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {response && !loading && (
        <div
          aria-label="Adaptive Explanation Content"
          className="pt-4 border-t border-white/10 space-y-5"
        >
          {/* Adaptive Header & Strategy Rationale */}
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                {metadataParts.map((part, idx) => (
                  <span key={part} className="inline-flex items-center gap-2">
                    {idx > 0 && <span aria-hidden="true">·</span>}
                    <span
                      className={
                        idx === 0 ? 'font-semibold text-blue-300' : 'text-slate-400'
                      }
                    >
                      {part}
                    </span>
                  </span>
                ))}
              </div>
              <h3 className="font-display text-lg font-semibold text-white">
                {response.explanation.teachingObjective}
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed max-w-[74ch]">
                {response.strategyDecision.rationale}
              </p>
            </div>

            <button
              type="button"
              onClick={onDismissExplanation}
              aria-label="Hide adaptive explanation"
              className="p-1.5 rounded-lg border border-white/10 hover:bg-white/[0.06] text-slate-400 hover:text-white shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Opening & Core Explanation */}
          <div className="space-y-3 max-w-[68ch]">
            <p className="text-sm text-blue-100 leading-relaxed">
              {renderInline(response.explanation.opening)}
            </p>
            <RichText text={response.explanation.coreExplanation} />
          </div>

          {/* Active Misconception Address */}
          {response.explanation.commonMisunderstanding && (
            <div className="p-4 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] space-y-2 max-w-[68ch]">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  Misconception Check:{' '}
                  {response.explanation.commonMisunderstanding.misconceptionLabel}
                </span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                <span className="font-medium text-slate-200">Why this trap happens: </span>
                {response.explanation.commonMisunderstanding.whyItHappens}
              </p>
              <p className="text-xs text-amber-100 leading-relaxed">
                <span className="font-medium text-amber-200">Accurate mental model: </span>
                {response.explanation.commonMisunderstanding.correction}
              </p>
            </div>
          )}

          {/* Concrete Example */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white">
                {response.explanation.concreteExample.title}
              </span>
              <span className="text-slate-400">
                {formatExampleKindLabel(
                  response.explanation.concreteExample.format
                )}
              </span>
            </div>

            {response.explanation.concreteExample.format === 'code' ? (
              <CodeBlock
                title={response.explanation.concreteExample.title}
                language={
                  response.explanation.concreteExample.language || 'text'
                }
                code={response.explanation.concreteExample.content}
              />
            ) : (
              <div className="p-4 rounded-lg border border-white/10 bg-[#0B0E14] overflow-x-auto">
                <pre className="text-xs leading-relaxed font-mono text-slate-200 whitespace-pre-wrap break-words">
                  {response.explanation.concreteExample.content}
                </pre>
              </div>
            )}

            <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
              {renderInline(response.explanation.concreteExample.walkthrough)}
            </p>
          </div>

          {/* Optional Visual Representation */}
          {renderDiagram()}

          {/* Practical Connection & Key Takeaway */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div className="p-4 rounded-lg border border-white/8 bg-[#0B0E14] space-y-1.5">
              <div className="text-xs font-semibold text-slate-200">
                Practical Connection
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                {renderInline(response.explanation.practicalConnection)}
              </p>
            </div>
            <div className="p-4 rounded-lg border border-white/8 bg-[#0B0E14] space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Lightbulb className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span>Key Takeaway</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                {renderInline(response.explanation.keyTakeaway)}
              </p>
            </div>
          </div>

          {/* Non-Mastery Formative Understanding Self-Check */}
          <div className="p-4 rounded-lg border border-blue-500/20 bg-blue-500/[0.05] space-y-3 max-w-[68ch]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-blue-200">
                Quick Self-Check
              </div>
              <span className="text-[11px] text-slate-400">
                {response.explanation.understandingCheck.selfCheckNote}
              </span>
            </div>

            <p className="text-sm text-slate-100 leading-relaxed">
              {renderInline(response.explanation.understandingCheck.prompt)}
            </p>

            {selfCheckRevealed && (
              <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/10 text-xs text-slate-200 leading-relaxed space-y-1">
                <div className="font-semibold text-blue-300">
                  Expected Reasoning
                </div>
                <p>{renderInline(response.explanation.understandingCheck.expectedReasoning)}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSelfCheckRevealed((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-400/30 hover:bg-blue-500/15 text-xs font-medium text-blue-200 whitespace-nowrap"
              >
                {selfCheckRevealed ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Hide Reasoning</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    <span>Reveal Expected Reasoning</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleTrigger('explain_differently')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Still unclear? Try a different approach</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
