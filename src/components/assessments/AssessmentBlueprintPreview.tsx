import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  Loader2,
  Play,
  ShieldCheck,
} from 'lucide-react';
import type { AssessmentBlueprint } from '../../../shared/types';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  formatExerciseFormatLabel,
} from '../../utils/adaptiveAssessmentUi';

interface AssessmentBlueprintPreviewProps {
  blueprint: AssessmentBlueprint;
  starting: boolean;
  onStartAssessment: () => void;
}

export function AssessmentBlueprintPreview({
  blueprint,
  starting,
  onStartAssessment,
}: AssessmentBlueprintPreviewProps) {
  const typeMeta = ADAPTIVE_ASSESSMENT_TYPE_META[blueprint.assessmentType];
  const difficultyEntries = Object.entries(
    blueprint.difficultyDistribution
  ).filter(([, count]) => count > 0);
  const unhealthyPrereqs = blueprint.prerequisites.filter((p) => !p.healthy);

  return (
    <section
      aria-label="Assessment blueprint preview"
      className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8"
    >
      {/* Header */}
      <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="text-xs font-medium text-blue-400">
            {typeMeta.label} · {blueprint.subject}
          </div>
          <h2 className="font-display text-xl font-bold text-white leading-snug">
            {blueprint.title}
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
            {blueprint.purpose}
          </p>
          <p className="text-xs text-slate-400">{blueprint.scopeSummary}</p>
        </div>

        <button
          type="button"
          onClick={onStartAssessment}
          disabled={starting}
          data-testid="start-adaptive-assessment-btn"
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap shrink-0 transition-colors"
        >
          {starting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Generating Items...</span>
            </>
          ) : (
            <>
              <Play className="w-4 h-4" />
              <span>Start Assessment</span>
            </>
          )}
        </button>
      </div>

      {/* Key Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/8 bg-[#0E121B]">
        <div className="p-4">
          <div className="text-xs text-slate-400">Items</div>
          <div className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
            {blueprint.totalItems}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-400">Pass Threshold</div>
          <div className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
            {blueprint.scoringRules.passThresholdPercent}%
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-400">Duration</div>
          <div className="mt-1 font-mono text-lg font-semibold text-white tabular-nums flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-slate-400" />
            <span>
              {blueprint.conditions.timeLimitMinutes
                ? `${blueprint.conditions.timeLimitMinutes} min limit`
                : `~${blueprint.estimatedMinutes} min`}
            </span>
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-400">Completion Mode</div>
          <div className="mt-1 text-sm font-semibold text-slate-100">
            {blueprint.conditions.independentCompletionRequired
              ? 'Independent'
              : 'Guided / Flexible'}
          </div>
        </div>
      </div>

      {/* Delivery Conditions & Scoring Rules */}
      <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Delivery Conditions
          </h3>
          <dl className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-3 py-1 border-b border-white/6">
              <dt className="text-slate-400">Question navigation</dt>
              <dd className="text-slate-200 font-medium">
                {blueprint.conditions.allowNavigation
                  ? 'Free navigation across items'
                  : 'Sequential progression only'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-1 border-b border-white/6">
              <dt className="text-slate-400">Hints</dt>
              <dd className="text-slate-200 font-medium">
                {blueprint.conditions.hintsPermitted
                  ? 'Permitted (recorded as assisted)'
                  : 'Disabled'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-1 border-b border-white/6">
              <dt className="text-slate-400">Reference material</dt>
              <dd className="text-slate-200 font-medium">
                {blueprint.conditions.referenceMaterialsPermitted
                  ? 'Permitted where provided'
                  : 'Closed-book'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-1">
              <dt className="text-slate-400">Save &amp; resume</dt>
              <dd className="text-slate-200 font-medium">
                {blueprint.conditions.allowResume ? 'Allowed' : 'Single sitting'}
              </dd>
            </div>
          </dl>
        </div>

        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Scoring &amp; Evidence Rules
          </h3>
          <ul className="space-y-1.5 text-xs text-slate-300">
            <li className="flex items-start gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
              <span>
                Weighted by competency blueprint; partial credit{' '}
                {blueprint.scoringRules.partialCreditEnabled
                  ? 'enabled'
                  : 'disabled'}
                ; unanswered items score 0.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <FileCheck2 className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
              <span>
                {blueprint.scoringRules.requireRichEvidenceForPass
                  ? 'Requires substantive non-objective verification for pass.'
                  : 'Objective items remain confidence-capped (max 65) in the Phase 4.0 knowledge model.'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                Uncertain or ambiguous evaluations trigger review rather than silent
                promotion. Passing never bypasses mastery transfer or retention gates.
              </span>
            </li>
          </ul>
        </div>
      </div>

      {/* Competency Weights & Learner State */}
      <div className="p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Target Competencies &amp; Weights
          </h3>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {blueprint.competencies.length} competenc
            {blueprint.competencies.length === 1 ? 'y' : 'ies'} · 100% total
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2 pr-3 font-medium">Competency</th>
                <th className="py-2 px-3 font-medium text-right">Weight</th>
                <th className="py-2 px-3 font-medium text-right">Items</th>
                <th className="py-2 px-3 font-medium">Current State</th>
                <th className="py-2 pl-3 font-medium text-right">Confidence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {blueprint.competencies.map((comp) => (
                <tr key={comp.competencyId}>
                  <td className="py-2.5 pr-3">
                    <div className="font-mono text-blue-300">{comp.code}</div>
                    <div className="text-slate-200 mt-0.5">{comp.title}</div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">
                    {comp.weightPercent}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                    {comp.targetItemCount}
                  </td>
                  <td className="py-2.5 px-3 text-slate-300">
                    <div>{comp.currentProficiency}</div>
                    <div className="text-[11px] text-slate-400">
                      {comp.currentEvidenceMaturity.replace(/_/g, ' ')} ·{' '}
                      {comp.freshnessStatus.replace(/_/g, ' ')}
                    </div>
                  </td>
                  <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-slate-200">
                    {comp.currentConfidence}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Format Mix, Difficulty Distribution & Objectives */}
      <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Learning Objectives Covered ({blueprint.objectives.length})
          </h3>
          <ul className="space-y-1.5 text-xs text-slate-300">
            {blueprint.objectives.slice(0, 8).map((obj) => (
              <li key={obj.id} className="leading-relaxed">
                <span className="font-mono text-blue-300 mr-1.5">
                  {obj.competencyCode}
                </span>
                <span>{obj.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Difficulty &amp; Format Mix
            </h3>
            <div className="text-xs text-slate-300 space-y-1">
              <div className="tabular-nums">
                <span className="text-slate-400">Difficulty: </span>
                {difficultyEntries
                  .map(([tier, count]) => `${tier} (${count})`)
                  .join(' · ')}
              </div>
              <div>
                <span className="text-slate-400">Formats: </span>
                {blueprint.requiredFormats
                  .map(formatExerciseFormatLabel)
                  .join(' · ')}
              </div>
            </div>
          </div>

          {unhealthyPrereqs.length > 0 && (
            <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Prerequisite Caution</span>
              </div>
              <p className="text-xs text-amber-100/90 leading-relaxed">
                {unhealthyPrereqs.length} prerequisite competenc
                {unhealthyPrereqs.length === 1 ? 'y has' : 'ies have'} limited or
                unverified evidence ({unhealthyPrereqs.map((p) => p.code).join(', ')}
                ). Results may highlight prerequisite gaps for remediation.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
