import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Coins,
  Gauge,
  Loader2,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type { AIUsageDashboardResponse, AIUsageRecord } from '../../../shared/types';
import { apiClient } from '../../services/apiClient';

function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Unavailable';
  if (value === 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(5)}`;
  return `$${value.toFixed(4)}`;
}

function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Not reported';
  return value.toLocaleString();
}

function formatStatusBadge(status: AIUsageRecord['status']): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'success':
      return {
        label: 'Success',
        cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'rate_limited':
      return {
        label: 'Rate Limited',
        cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    case 'quota_exceeded':
      return {
        label: 'Quota Exceeded',
        cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
      };
    case 'timeout':
      return {
        label: 'Timeout',
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };
    default:
      return {
        label: 'Error',
        cls: 'bg-red-500/15 text-red-300 border-red-500/30',
      };
  }
}

export const AIUsagePanel: React.FC = () => {
  const [data, setData] = useState<AIUsageDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingQuota, setSavingQuota] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [dailyRequestLimit, setDailyRequestLimit] = useState('250');
  const [dailyTokenLimit, setDailyTokenLimit] = useState('');
  const [dailyCostLimit, setDailyCostLimit] = useState('');
  const [maxConcurrent, setMaxConcurrent] = useState('4');
  const [connTestsPerMin, setConnTestsPerMin] = useState('10');

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await apiClient.getAIUsage();
      setData(resp);
      setDailyRequestLimit(
        resp.personalByokLimits
          ? resp.personalByokLimits.dailyRequestLimit !== null
            ? String(resp.personalByokLimits.dailyRequestLimit)
            : ''
          : String(resp.quota.dailyRequestLimit)
      );
      setDailyTokenLimit(
        resp.personalByokLimits
          ? resp.personalByokLimits.dailyTokenLimit !== null
            ? String(resp.personalByokLimits.dailyTokenLimit)
            : ''
          : resp.quota.dailyTokenLimit !== null
            ? String(resp.quota.dailyTokenLimit)
            : ''
      );
      setDailyCostLimit(
        resp.personalByokLimits
          ? resp.personalByokLimits.dailyEstimatedCostLimitUsd !== null
            ? String(resp.personalByokLimits.dailyEstimatedCostLimitUsd)
            : ''
          : resp.quota.dailyEstimatedCostLimitUsd !== null
            ? String(resp.quota.dailyEstimatedCostLimitUsd)
            : ''
      );
      setMaxConcurrent(
        resp.personalByokLimits
          ? resp.personalByokLimits.maxConcurrentRequests !== null
            ? String(resp.personalByokLimits.maxConcurrentRequests)
            : ''
          : String(resp.quota.maxConcurrentRequests)
      );
      setConnTestsPerMin(
        resp.personalByokLimits
          ? resp.personalByokLimits.connectionTestsPerMinute !== null
            ? String(resp.personalByokLimits.connectionTestsPerMinute)
            : ''
          : String(resp.quota.connectionTestsPerMinute)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI usage metrics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  const handleSaveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingQuota(true);
    setError(null);
    setSavedNotice(false);
    try {
      const reqLimit = dailyRequestLimit.trim()
        ? Math.max(1, parseInt(dailyRequestLimit, 10) || 1)
        : null;
      const tokenLimit = dailyTokenLimit.trim()
        ? Math.max(100, parseInt(dailyTokenLimit, 10) || 100)
        : null;
      const costLimit = dailyCostLimit.trim()
        ? Math.max(0.01, parseFloat(dailyCostLimit) || 0.01)
        : null;
      const concurrentLimit = maxConcurrent.trim()
        ? Math.max(1, parseInt(maxConcurrent, 10) || 1)
        : null;
      const testLimit = connTestsPerMin.trim()
        ? Math.max(1, parseInt(connTestsPerMin, 10) || 1)
        : null;

      await apiClient.updateAIUsageQuota({
        dailyRequestLimit: reqLimit,
        dailyTokenLimit: tokenLimit,
        dailyEstimatedCostLimitUsd: costLimit,
        maxConcurrentRequests: concurrentLimit,
        connectionTestsPerMinute: testLimit,
      });
      await loadUsage();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save quota limits.');
    } finally {
      setSavingQuota(false);
    }
  };

  return (
    <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-400" />
            <span>AI Usage, Cost Tracking &amp; Guardrails</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Provider-independent telemetry across all configured AI providers. Costs from the
            pricing registry are clearly labeled as estimates; unreported tokens are never invented.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadUsage()}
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

      {loading && !data ? (
        <div className="flex items-center gap-2 text-xs text-slate-400 py-4">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading usage metrics...</span>
        </div>
      ) : data ? (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a]">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                Today&apos;s Requests
              </div>
              <div className="mt-1 text-lg font-semibold text-white">
                {data.today.requestCount.toLocaleString()}
                <span className="text-xs font-normal text-slate-400">
                  {' '}
                  / {data.quota.dailyRequestLimit.toLocaleString()}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                All-time: {data.totals.requestCount.toLocaleString()} ({data.totals.successCount}{' '}
                ok, {data.totals.errorCount} err)
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a]">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                Today&apos;s Tokens
              </div>
              <div className="mt-1 text-lg font-semibold text-white">
                {data.today.totalTokens.toLocaleString()}
                {data.quota.dailyTokenLimit !== null && (
                  <span className="text-xs font-normal text-slate-400">
                    {' '}
                    / {data.quota.dailyTokenLimit.toLocaleString()}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.totals.unreportedTokenRequests > 0
                  ? `${data.totals.unreportedTokenRequests} req(s) without token reporting`
                  : 'All requests reported tokens'}
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a]">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1">
                <Coins className="w-3 h-3 text-amber-400" />
                <span>Today&apos;s Cost</span>
              </div>
              <div className="mt-1 text-lg font-semibold text-white">
                {formatUsd(data.today.actualCostUsd > 0 ? data.today.actualCostUsd : data.today.estimatedCostUsd)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Est. {formatUsd(data.today.estimatedCostUsd)} · Actual{' '}
                {formatUsd(data.today.actualCostUsd)}
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a]">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1">
                <Gauge className="w-3 h-3 text-cyan-400" />
                <span>Concurrency</span>
              </div>
              <div className="mt-1 text-lg font-semibold text-white">
                {data.today.activeConcurrentRequests}
                <span className="text-xs font-normal text-slate-400">
                  {' '}
                  / {data.quota.maxConcurrentRequests} active
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Conn tests: max {data.quota.connectionTestsPerMinute}/min
              </div>
            </div>
          </div>

          {/* Personal BYOK Safety Limits (cannot raise platform ceilings) */}
          <form
            onSubmit={handleSaveQuota}
            className="p-4 rounded-lg border border-white/8 bg-[#0c101a] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-blue-400" />
                  <span>Personal BYOK Safety Limits</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Optional caps for your own API keys. Platform-enforced ceilings for SkillForge&apos;s
                  shared key cannot be raised or removed here.
                </p>
              </div>
              <span className="text-[11px] text-slate-500">
                Pricing registry: {data.pricingVersion}
              </span>
            </div>

            {data.platformLimits && (
              <div className="p-2.5 rounded-lg border border-blue-500/20 bg-blue-500/5 text-[11px] text-slate-300 flex flex-wrap gap-x-4 gap-y-1">
                <span className="font-medium text-blue-300">Platform Ceilings (Read-only):</span>
                <span>Shared req/day: {data.platformLimits.dailyRequestLimit.toLocaleString()}</span>
                <span>Shared tokens/day: {data.platformLimits.dailyTokenLimit.toLocaleString()}</span>
                <span>Shared cost/day: ${data.platformLimits.dailyEstimatedCostLimitUsd.toFixed(2)}</span>
                <span>BYOK req/day max: {data.platformLimits.byokDailyRequestCeiling.toLocaleString()}</span>
                <span>Max concurrent: {data.platformLimits.maxConcurrentRequests}</span>
                <span>Tests/min: {data.platformLimits.connectionTestsPerMinute}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Daily Requests</span>
                <input
                  type="number"
                  min={1}
                  max={100000}
                  value={dailyRequestLimit}
                  onChange={(e) => setDailyRequestLimit(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Daily Tokens (optional)</span>
                <input
                  type="number"
                  min={100}
                  placeholder="Unlimited"
                  value={dailyTokenLimit}
                  onChange={(e) => setDailyTokenLimit(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white placeholder:text-slate-600"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Daily Est. Cost USD (opt)</span>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  placeholder="Unlimited"
                  value={dailyCostLimit}
                  onChange={(e) => setDailyCostLimit(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white placeholder:text-slate-600"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Max Concurrent</span>
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={maxConcurrent}
                  onChange={(e) => setMaxConcurrent(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Tests / Min</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={connTestsPerMin}
                  onChange={(e) => setConnTestsPerMin(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                />
              </label>
            </div>

            <div className="flex items-center justify-between pt-1">
              <div className="text-xs text-emerald-400">
                {savedNotice && (
                  <span className="inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    <span>Quota guardrails updated</span>
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={savingQuota}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                {savingQuota && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Guardrails</span>
              </button>
            </div>
          </form>

          {/* Provider / Model Breakdown */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
              Provider &amp; Model Breakdown
            </h3>
            {data.breakdown.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                No AI requests recorded yet. Switching providers preserves all historical usage.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-white/8">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0c101a] text-slate-400 border-b border-white/8">
                    <tr>
                      <th className="py-2 px-3 font-medium">Provider / Model</th>
                      <th className="py-2 px-3 font-medium">Requests</th>
                      <th className="py-2 px-3 font-medium">Tokens (In / Out)</th>
                      <th className="py-2 px-3 font-medium">Est. Cost</th>
                      <th className="py-2 px-3 font-medium">Actual Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-slate-300">
                    {data.breakdown.map((row) => (
                      <tr key={`${row.provider}::${row.model}`}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-white">{row.model}</div>
                          <div className="text-[11px] text-slate-500">{row.provider}</div>
                        </td>
                        <td className="py-2 px-3">
                          {row.requestCount} ({row.successCount} ok
                          {row.errorCount > 0 ? `, ${row.errorCount} err` : ''})
                        </td>
                        <td className="py-2 px-3">
                          {row.totalTokens.toLocaleString()} (
                          {row.inputTokens.toLocaleString()} / {row.outputTokens.toLocaleString()})
                          {row.unreportedTokenRequests > 0 && (
                            <div className="text-[10px] text-amber-400">
                              +{row.unreportedTokenRequests} unreported
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3">
                          {row.estimatedCostUsd > 0 ? (
                            <span>{formatUsd(row.estimatedCostUsd)} (Est.)</span>
                          ) : row.hasUnpricedUsage ? (
                            <span className="text-slate-500">Unpriced</span>
                          ) : (
                            '$0.00'
                          )}
                        </td>
                        <td className="py-2 px-3">
                          {row.actualCostUsd > 0 ? (
                            <span className="text-emerald-300">
                              {formatUsd(row.actualCostUsd)}
                            </span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent Requests */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
              Recent Request History
            </h3>
            {data.recentRequests.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">No recent AI requests.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-white/8 max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0c101a] text-slate-400 border-b border-white/8 sticky top-0">
                    <tr>
                      <th className="py-2 px-3 font-medium">Time</th>
                      <th className="py-2 px-3 font-medium">Task</th>
                      <th className="py-2 px-3 font-medium">Provider / Model</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">Tokens</th>
                      <th className="py-2 px-3 font-medium">Latency</th>
                      <th className="py-2 px-3 font-medium">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-slate-300">
                    {data.recentRequests.map((rec) => {
                      const badge = formatStatusBadge(rec.status);
                      return (
                        <tr key={rec.id}>
                          <td className="py-2 px-3 whitespace-nowrap text-slate-400">
                            {new Date(rec.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </td>
                          <td className="py-2 px-3 capitalize">
                            {rec.taskType.replace(/_/g, ' ')}
                          </td>
                          <td className="py-2 px-3">
                            <span className="text-slate-200">{rec.model}</span>
                            <span className="text-slate-500"> · {rec.provider}</span>
                            {rec.fallbackUsed && (
                              <span
                                className="ml-1.5 px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-[10px] text-violet-300"
                                title={`Fallback from ${rec.requestedProvider ?? '?'}/${rec.requestedModel ?? '?'} (${rec.fallbackReason ?? 'transient failure'}, attempt #${rec.attemptNumber ?? '?'})`}
                              >
                                Fallback
                              </span>
                            )}
                            {rec.ambiguousOutcome && (
                              <span
                                className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300"
                                title="Request timed out; upstream provider may still have processed and billed it."
                              >
                                Ambiguous
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-medium ${badge.cls}`}
                              title={rec.errorSummary ?? undefined}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {rec.tokenUsageReported
                              ? formatTokens(rec.totalTokens)
                              : 'Not reported'}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap text-slate-400">
                            {rec.latencyMs} ms
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {rec.costSource === 'provider_reported' ? (
                              <span className="text-emerald-300">
                                {formatUsd(rec.actualCostUsd)} (Actual)
                              </span>
                            ) : rec.costSource === 'estimated_registry' ? (
                              <span className="text-slate-200">
                                {formatUsd(rec.estimatedCostUsd)} (Est.)
                              </span>
                            ) : (
                              <span className="text-slate-500">Unavailable</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
};
