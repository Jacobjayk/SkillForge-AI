import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  AIBenchmarkDashboardResponse,
  AIBenchmarkDatasetAuditReport,
  AIBenchmarkDomain,
  AIBenchmarkExecutionMode,
  AIBenchmarkPreRunEstimate,
  AIHumanVsAiReliabilityReport,
  AIProviderConfigPublic,
} from '../../../shared/types';
import { apiClient, ApiRequestError } from '../../services/apiClient';

function formatUsd(val: number): string {
  if (val === 0) return '$0.00';
  if (val < 0.01) return `$${val.toFixed(5)}`;
  return `$${val.toFixed(4)}`;
}

export const AIBenchmarksPanel: React.FC = () => {
  const [dashboard, setDashboard] = useState<AIBenchmarkDashboardResponse | null>(null);
  const [datasetAudit, setDatasetAudit] = useState<AIBenchmarkDatasetAuditReport | null>(null);
  const [reliability, setReliability] = useState<AIHumanVsAiReliabilityReport | null>(null);
  const [configs, setConfigs] = useState<AIProviderConfigPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [running, setRunning] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [estimate, setEstimate] = useState<AIBenchmarkPreRunEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedConfigIds, setSelectedConfigIds] = useState<string[]>([]);
  const [selectedDomains, setSelectedDomains] = useState<AIBenchmarkDomain[]>([]);
  const [judgeConfigId, setJudgeConfigId] = useState<string>('');
  const [repetitions, setRepetitions] = useState<number>(1);
  const [caseLimit, setCaseLimit] = useState<number>(12);
  const [adversarialOnly, setAdversarialOnly] = useState<boolean>(false);
  const [confirmLive, setConfirmLive] = useState<boolean>(false);
  const [modeFilter, setModeFilter] = useState<AIBenchmarkExecutionMode | 'all'>('all');
  const [viewTab, setViewTab] = useState<
    'domains' | 'tasks' | 'consistency' | 'dataset_audit' | 'human_reliability' | 'profiles' | 'failed' | 'history' | 'audit'
  >('domains');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const [benchResp, provResp, auditResp, revResp] = await Promise.all([
        apiClient.getAIBenchmarks(modeFilter === 'all' ? undefined : modeFilter),
        apiClient.getAIProviders(),
        apiClient.getAIBenchmarkAudit(),
        apiClient.getAIBenchmarkReviews(),
      ]);
      setDashboard(benchResp);
      setDatasetAudit(auditResp.audit);
      setReliability(revResp.reliability);
      setConfigs(provResp.configs);
      if (selectedConfigIds.length === 0 && provResp.configs.length > 0) {
        setSelectedConfigIds(provResp.configs.slice(0, 2).map((c) => c.id));
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        setForbidden(true);
      } else {
        setError(
          err instanceof Error ? err.message : 'Failed to load AI evaluation benchmarks.'
        );
      }
    } finally {
      setLoading(false);
    }
  }, [modeFilter, selectedConfigIds.length]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const toggleConfig = (id: string) => {
    setEstimate(null);
    setSelectedConfigIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length < 4
          ? [...prev, id]
          : prev
    );
  };

  const toggleDomain = (d: AIBenchmarkDomain) => {
    setEstimate(null);
    setSelectedDomains((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
    );
  };

  const buildPayload = () => ({
    targets: selectedConfigIds.map((configId) => ({ configId })),
    ...(selectedDomains.length > 0 ? { domains: selectedDomains } : {}),
    ...(adversarialOnly ? { adversarialOnly: true } : {}),
    limit: caseLimit,
    repetitions,
    ...(judgeConfigId ? { judgeTarget: { configId: judgeConfigId } } : {}),
  });

  const handleEstimate = async () => {
    if (selectedConfigIds.length === 0 || estimating) return;
    setEstimating(true);
    setError(null);
    try {
      const resp = await apiClient.estimateAIBenchmark(buildPayload());
      setEstimate(resp.estimate);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to estimate benchmark cost.');
    } finally {
      setEstimating(false);
    }
  };

  const handleRunBenchmark = async () => {
    if (selectedConfigIds.length === 0 || running) return;
    setRunning(true);
    setError(null);
    try {
      const resp = await apiClient.runAIBenchmark({
        ...buildPayload(),
        executionMode: 'live_provider',
        confirmLiveExecution: confirmLive,
      });
      setDashboard(resp.dashboard);
      setEstimate(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Benchmark execution failed.'
      );
    } finally {
      setRunning(false);
    }
  };

  if (forbidden) {
    return (
      <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-2">
        <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-cyan-400" />
          <span>AI Quality Evaluation &amp; Benchmarking</span>
        </h2>
        <p className="text-xs text-slate-400">
          Administrator or authorized evaluator privileges are required to run cross-provider
          educational quality benchmarks.
        </p>
      </section>
    );
  }

  return (
    <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-cyan-400" />
            <span>AI Quality Evaluation &amp; Cross-Provider Benchmarks</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Isolated multi-domain benchmarks across 6 subject areas and 10 educational tasks.
            Deterministic checks (schema, prerequisites, duplicates, answer keys, neutrality) are
            always reported separately from optional AI-judged rubric scores. Never alters learner
            records or active providers.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-200 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !dashboard ? (
        <div className="flex items-center gap-2 text-xs text-slate-400 py-4">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading benchmark suite...</span>
        </div>
      ) : dashboard ? (
        <>
          {/* Runner Configuration */}
          <div className="p-4 rounded-lg border border-white/8 bg-[#0c101a] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                <FlaskConical className="w-3.5 h-3.5 text-cyan-400" />
                <span>Run Identical Benchmark Suite ({dashboard.suiteVersion})</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={estimating || selectedConfigIds.length === 0}
                  onClick={() => void handleEstimate()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-50 text-xs text-slate-200"
                >
                  {estimating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Estimate Cost</span>
                </button>
                <button
                  type="button"
                  disabled={running || selectedConfigIds.length === 0 || !confirmLive}
                  onClick={() => void handleRunBenchmark()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white"
                  title={!confirmLive ? 'Confirm live provider execution below before running' : undefined}
                >
                  {running ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Running Live Benchmark...</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>Run Live ({selectedConfigIds.length})</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs pt-1 border-t border-white/8">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Cases to Run (max {dashboard.cases.length})</span>
                <input
                  type="number"
                  min={1}
                  max={dashboard.cases.length}
                  value={caseLimit}
                  onChange={(e) => {
                    setEstimate(null);
                    setCaseLimit(Math.max(1, Math.min(dashboard.cases.length, parseInt(e.target.value, 10) || 12)));
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Repetitions / Case (1–5)</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={repetitions}
                  onChange={(e) => {
                    setEstimate(null);
                    setRepetitions(Math.max(1, Math.min(5, parseInt(e.target.value, 10) || 1)));
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                />
              </label>

              <label className="flex items-center gap-2 pt-5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adversarialOnly}
                  onChange={(e) => {
                    setEstimate(null);
                    setAdversarialOnly(e.target.checked);
                  }}
                  className="rounded border-white/20 bg-[#111622]"
                />
                <span>Adversarial cases only</span>
              </label>

              <label className="flex items-center gap-2 pt-5 text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmLive}
                  onChange={(e) => setConfirmLive(e.target.checked)}
                  className="rounded border-amber-500/40 bg-[#111622]"
                />
                <span>Confirm live BYOK API calls</span>
              </label>
            </div>

            {estimate && (
              <div className="p-3 rounded-lg border border-cyan-500/25 bg-cyan-500/[0.06] text-xs space-y-1">
                <div className="font-medium text-cyan-200">
                  Pre-Run Estimate: {estimate.totalModelCalls} total model calls ({estimate.caseCount} cases × {estimate.targetCount} target(s) × {estimate.repetitions} rep(s)
                  {estimate.judgeCount > 0 ? ` + ${estimate.judgeCount} judge(s)` : ''}) · Est. {formatUsd(estimate.estimatedCostUsd)}
                </div>
                {estimate.warnings.map((w, i) => (
                  <div key={i} className="text-[11px] text-amber-300">
                    • {w}
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-400">
                  Target Providers / Models (select 1–4)
                </div>
                {configs.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    Add at least one provider above to run benchmarks.
                  </p>
                ) : (
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {configs.map((c) => (
                      <label
                        key={c.id}
                        className="flex items-center gap-2 text-slate-200 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedConfigIds.includes(c.id)}
                          onChange={() => toggleConfig(c.id)}
                          className="rounded border-white/20 bg-[#111622]"
                        />
                        <span className="truncate">
                          {c.label} ({c.provider}/{c.model})
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-400">
                  Subject Domains (empty = all 6 domains)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {dashboard.domains.map((d) => {
                    const active = selectedDomains.includes(d.key);
                    return (
                      <button
                        key={d.key}
                        type="button"
                        onClick={() => toggleDomain(d.key)}
                        className={`px-2 py-1 rounded text-[11px] border ${
                          active
                            ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                            : 'bg-[#111622] border-white/10 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {d.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">
                    Optional Independent AI Rubric Judge
                  </span>
                  <select
                    value={judgeConfigId}
                    onChange={(e) => setJudgeConfigId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                  >
                    <option value="">Deterministic Checks Only (Recommended)</option>
                    {configs.map((c) => (
                      <option key={c.id} value={c.id}>
                        Judge: {c.label} ({c.provider}/{c.model})
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-[10px] text-slate-500">
                  AI-judged scores are always displayed separately and never treated as ground truth.
                </p>
              </div>
            </div>
          </div>

          {/* Live vs Mocked Separator + Dashboard Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['domains', 'By Subject Domain'],
                  ['tasks', 'By Educational Task'],
                  ['consistency', 'Consistency & CIs'],
                  ['dataset_audit', 'Dataset Audit'],
                  ['human_reliability', 'Human vs AI Judge'],
                  ['profiles', 'Strengths, Weaknesses & Cost'],
                  ['failed', `Failed Cases (${dashboard.failedCases.length})`],
                  ['history', `History (${dashboard.runs.length})`],
                  ['audit', `Audit (${dashboard.auditTrail.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setViewTab(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
                    viewTab === key
                      ? 'bg-white/10 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 text-[11px]">
              {(
                [
                  ['all', `All (${dashboard.liveRunCount + dashboard.mockedRunCount})`],
                  ['live_provider', `Live (${dashboard.liveRunCount})`],
                  ['mocked_provider', `Mocked (${dashboard.mockedRunCount})`],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModeFilter(m)}
                  className={`px-2 py-1 rounded border ${
                    modeFilter === m
                      ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                      : 'border-white/10 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {dashboard.runs.length === 0 ? (
            <div className="p-6 rounded-lg border border-dashed border-white/10 text-xs text-slate-400 text-center">
              No benchmark runs recorded yet. Select one or more configured providers above to
              evaluate them on identical multi-domain tasks ({dashboard.cases.length} cases across 6
              domains).
            </div>
          ) : viewTab === 'domains' || viewTab === 'tasks' ? (
            <div className="overflow-x-auto rounded-lg border border-white/8">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0c101a] text-slate-400 border-b border-white/8">
                  <tr>
                    <th className="py-2 px-3 font-medium">
                      {viewTab === 'domains' ? 'Subject Domain' : 'Educational Task'}
                    </th>
                    <th className="py-2 px-3 font-medium">Provider / Model</th>
                    <th className="py-2 px-3 font-medium">Valid</th>
                    <th className="py-2 px-3 font-medium">Deterministic Score</th>
                    <th className="py-2 px-3 font-medium">AI-Judged Rubric</th>
                    <th className="py-2 px-3 font-medium">Avg Latency</th>
                    <th className="py-2 px-3 font-medium">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-slate-300">
                  {(viewTab === 'domains' ? dashboard.byDomain : dashboard.byTask).map((row) => (
                    <tr key={`${row.sliceKey}::${row.provider}::${row.model}`}>
                      <td className="py-2 px-3 font-medium text-white">{row.sliceLabel}</td>
                      <td className="py-2 px-3">
                        <span className="text-slate-200">{row.model}</span>
                        <span className="text-slate-500"> · {row.provider}</span>
                      </td>
                      <td className="py-2 px-3 font-mono">
                        {row.validCount}/{row.caseCount}
                      </td>
                      <td className="py-2 px-3 font-mono">
                        <span
                          className={
                            row.avgDeterministicScore >= 85
                              ? 'text-emerald-300'
                              : row.avgDeterministicScore >= 70
                                ? 'text-amber-300'
                                : 'text-red-300'
                          }
                        >
                          {row.avgDeterministicScore}%
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-400">
                        {row.avgQualitativeScore !== null
                          ? `${row.avgQualitativeScore}% (AI)`
                          : '—'}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-400">
                        {row.avgLatencyMs} ms
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-300">
                        {formatUsd(row.actualCostUsd > 0 ? row.actualCostUsd : row.estimatedCostUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : viewTab === 'consistency' ? (
            <div className="space-y-2.5">
              {dashboard.consistencyStats.map((st) => (
                <div
                  key={`${st.provider}::${st.model}`}
                  className="p-4 rounded-lg border border-white/8 bg-[#0c101a] text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-white">{st.model}</span>
                      <span className="text-slate-500"> · {st.provider}</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] border ${
                        st.sampleAdequacy === 'statistically_meaningful'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : st.sampleAdequacy === 'preliminary'
                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                            : 'border-red-500/30 bg-red-500/10 text-red-300'
                      }`}
                    >
                      {st.sampleAdequacy.replace(/_/g, ' ')} (n={st.sampleCount})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px] text-slate-300">
                    <div>Mean Det: {st.meanDeterministicScore}%</div>
                    <div>
                      95% CI:{' '}
                      {st.ci95Lower !== null && st.ci95Upper !== null
                        ? `[${st.ci95Lower}%, ${st.ci95Upper}%]`
                        : 'N/A (n<3)'}
                    </div>
                    <div>Consistency: {st.outputConsistencyRate}%</div>
                    <div>
                      Det vs AI Δ: {st.detVsQualDelta !== null ? `${st.detVsQualDelta}%` : '—'}
                    </div>
                    <div>
                      Judge Δ: {st.judgeAgreementDelta !== null ? `${st.judgeAgreementDelta}%` : '—'}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">{st.adequacyNote}</div>
                </div>
              ))}
            </div>
          ) : viewTab === 'dataset_audit' && datasetAudit ? (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-lg border border-white/8 bg-[#0c101a]">
                  <div className="text-[10px] text-slate-400 uppercase">Expert Curated</div>
                  <div className="text-base font-semibold text-emerald-300 mt-0.5">
                    {datasetAudit.expertCuratedCount} / {datasetAudit.totalCases}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-white/8 bg-[#0c101a]">
                  <div className="text-[10px] text-slate-400 uppercase">Template Scaffolds</div>
                  <div className="text-base font-semibold text-amber-300 mt-0.5">
                    {datasetAudit.templateScaffoldCount}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-white/8 bg-[#0c101a]">
                  <div className="text-[10px] text-slate-400 uppercase">Human-Verified Refs</div>
                  <div className="text-base font-semibold text-white mt-0.5">
                    {datasetAudit.humanVerifiedReferenceCount}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-white/8 bg-[#0c101a]">
                  <div className="text-[10px] text-slate-400 uppercase">Adversarial Cases</div>
                  <div className="text-base font-semibold text-cyan-300 mt-0.5">
                    {datasetAudit.adversarialCount}
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-400">
                Proficiency distribution: Beginner {datasetAudit.countsByProficiency.beginner} ·
                Intermediate {datasetAudit.countsByProficiency.intermediate} · Advanced{' '}
                {datasetAudit.countsByProficiency.advanced} · Empty domain×task cells:{' '}
                {datasetAudit.emptyDomainTaskCells} · Quality findings flagged:{' '}
                {datasetAudit.findings.length}
              </div>
            </div>
          ) : viewTab === 'human_reliability' && reliability ? (
            <div className="space-y-3 text-xs">
              <div className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Human Expert vs. AI Judge Reliability
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] border border-cyan-500/30 bg-cyan-500/10 text-cyan-200">
                    Auto-promotion disabled
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px] text-slate-300">
                  <div>Matched: {reliability.matchedEvaluations}</div>
                  <div>
                    MAE: {reliability.meanAbsoluteError !== null ? `${reliability.meanAbsoluteError} pts` : '—'}
                  </div>
                  <div>
                    ±10 Agreement:{' '}
                    {reliability.within10PointsAgreementRate !== null
                      ? `${reliability.within10PointsAgreementRate}%`
                      : '—'}
                  </div>
                  <div>
                    Pearson r: {reliability.pearsonCorrelation !== null ? reliability.pearsonCorrelation : '—'}
                  </div>
                  <div>
                    Rank ρ:{' '}
                    {reliability.rankingStabilitySpearman !== null
                      ? reliability.rankingStabilitySpearman
                      : '—'}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400">{reliability.summaryNote}</p>
              </div>
            </div>
          ) : viewTab === 'audit' ? (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {dashboard.auditTrail.length === 0 ? (
                <p className="text-xs text-slate-500">No governance audit events yet.</p>
              ) : (
                dashboard.auditTrail.map((a) => (
                  <div
                    key={a.id}
                    className="p-3 rounded-lg border border-white/8 bg-[#0c101a] text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-white font-medium">
                        {a.action.replace(/_/g, ' ')} · {a.executionMode}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Actor: {a.actorEmail} · Dataset {a.datasetVersion} · Rubric {a.rubricVersion} ·
                        Manifest <span className="font-mono">{a.inputManifestHash}</span>
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          ) : viewTab === 'profiles' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {dashboard.modelProfiles.map((p) => (
                <div
                  key={`${p.provider}::${p.model}`}
                  className="p-4 rounded-lg border border-white/8 bg-[#0c101a] space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-white">{p.model}</div>
                      <div className="text-[11px] text-slate-500">{p.provider}</div>
                    </div>
                    <div className="text-right font-mono text-[11px] text-slate-300">
                      <div>Det: {p.avgDeterministicScore}% · Valid: {p.validRatePercent}%</div>
                      <div className="text-slate-500">
                        {p.avgLatencyMs}ms · {formatUsd(p.actualCostUsd > 0 ? p.actualCostUsd : p.estimatedCostUsd)}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-emerald-300">Strengths</div>
                    {p.strengths.length > 0 ? (
                      <ul className="list-disc pl-4 text-[11px] text-slate-300 space-y-0.5">
                        {p.strengths.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="text-[11px] text-slate-500">None recorded yet.</div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-amber-300">Weaknesses</div>
                    {p.weaknesses.length > 0 ? (
                      <ul className="list-disc pl-4 text-[11px] text-slate-300 space-y-0.5">
                        {p.weaknesses.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="text-[11px] text-slate-500">No domain weaknesses flagged.</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : viewTab === 'failed' ? (
            dashboard.failedCases.length === 0 ? (
              <div className="p-4 rounded-lg border border-emerald-500/20 bg-emerald-500/5 text-xs text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                <span>No failed benchmark cases recorded.</span>
              </div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {dashboard.failedCases.map((fc, idx) => (
                  <div
                    key={`${fc.caseId}-${fc.model}-${idx}`}
                    className="p-3 rounded-lg border border-red-500/25 bg-red-500/[0.05] text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-white flex items-center gap-1.5">
                        {fc.status === 'error' ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-400" />
                        )}
                        <span>{fc.caseTitle}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {fc.provider}/{fc.model} · Det: {fc.deterministicScore}%
                      </span>
                    </div>
                    {fc.errorSummary ? (
                      <div className="text-red-200 font-mono text-[11px]">{fc.errorSummary}</div>
                    ) : (
                      <ul className="list-disc pl-5 text-[11px] text-red-200 space-y-0.5">
                        {fc.deterministicChecks
                          .filter((c) => !c.passed)
                          .map((c) => (
                            <li key={c.id}>
                              {c.name}: {c.detail}
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {dashboard.runs.map((run) => (
                <div
                  key={run.id}
                  className="p-3 rounded-lg border border-white/8 bg-[#0c101a] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-white">
                      {run.targets.map((t) => `${t.provider}/${t.model}`).join(' vs ')}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {run.caseIds.length} cases · manifest{' '}
                      <span className="font-mono">{run.inputManifestHash}</span> ·{' '}
                      {new Date(run.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-300">
                    {run.results.filter((r) => r.status === 'passed').length}/{run.results.length}{' '}
                    passed
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : null}
    </section>
  );
};
