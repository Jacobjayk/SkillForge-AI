import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FlaskConical,
  Loader2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import type {
  AIEffectiveTaskRoute,
  AIModelRoutingOverviewResponse,
  AIProviderCatalogEntry,
  AIProviderConfigPublic,
  AITaskRouteKey,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';

function formatContextWindow(tokens?: number): string {
  if (!tokens) return 'Unknown ctx';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M ctx`;
  return `${Math.round(tokens / 1_000)}k ctx`;
}

export const AIModelRoutingPanel: React.FC = () => {
  const [overview, setOverview] = useState<AIModelRoutingOverviewResponse | null>(null);
  const [configs, setConfigs] = useState<AIProviderConfigPublic[]>([]);
  const [catalog, setCatalog] = useState<AIProviderCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingTask, setSavingTask] = useState<string | null>(null);
  const [testingTask, setTestingTask] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  // Local draft for global default
  const [defaultConfigId, setDefaultConfigId] = useState<string>('');
  const [defaultModel, setDefaultModel] = useState<string>('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [routingResp, providersResp] = await Promise.all([
        apiClient.getAIModelRouting(),
        apiClient.getAIProviders(),
      ]);
      setOverview(routingResp);
      setConfigs(providersResp.configs);
      setCatalog(providersResp.catalog);
      setDefaultConfigId(routingResp.routing.defaultTarget?.configId ?? '');
      setDefaultModel(routingResp.routing.defaultTarget?.model ?? '');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load model routing settings.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const modelsForConfig = (configId: string): string[] => {
    const cfg = configs.find((c) => c.id === configId);
    if (!cfg) return [];
    const cat = catalog.find((e) => e.provider === cfg.provider);
    const presetIds = cat ? cat.models.map((m) => m.id) : [];
    return Array.from(new Set([cfg.model, ...presetIds]));
  };

  const handleSaveDefault = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTask('default');
    setError(null);
    try {
      const updated = await apiClient.updateAIModelRouting({
        defaultTarget: defaultConfigId
          ? {
              configId: defaultConfigId,
              ...(defaultModel.trim() ? { model: defaultModel.trim() } : {}),
            }
          : null,
      });
      setOverview(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update default route.');
    } finally {
      setSavingTask(null);
    }
  };

  const handleTaskOverrideChange = async (
    task: AITaskRouteKey,
    configId: string,
    model?: string
  ) => {
    setSavingTask(task);
    setError(null);
    try {
      const updated = configId
        ? await apiClient.updateAIModelRouting({
            taskOverrides: {
              [task]: {
                configId,
                ...(model && model.trim() ? { model: model.trim() } : {}),
              },
            },
          })
        : await apiClient.resetAIModelTaskOverride(task);
      setOverview(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update task override.');
    } finally {
      setSavingTask(null);
    }
  };

  const handleTestRoute = async (route: AIEffectiveTaskRoute) => {
    setTestingTask(route.task);
    setError(null);
    try {
      const resp = await apiClient.testAIModelRoute({
        task: route.task,
        configId: route.configId ?? undefined,
        model: route.model ?? undefined,
      });
      setTestResults((prev) => ({
        ...prev,
        [route.task]: {
          ok: resp.result.ok,
          message: resp.result.ok
            ? `${resp.result.provider}/${resp.result.model} OK (${resp.result.latencyMs}ms)`
            : resp.result.message,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [route.task]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Route test failed.',
        },
      }));
    } finally {
      setTestingTask(null);
    }
  };

  return (
    <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
            <Cpu className="w-4 h-4 text-violet-400" />
            <span>Model Routing &amp; Capability Management</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Configure a global default provider/model and optional per-task overrides.
            Incompatible models are blocked explicitly — SkillForge never silently falls back
            to another provider or resets learning records.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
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

      {loading && !overview ? (
        <div className="flex items-center gap-2 text-xs text-slate-400 py-4">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading model routing configuration...</span>
        </div>
      ) : overview ? (
        <>
          {/* Global Default Selector */}
          <form
            onSubmit={handleSaveDefault}
            className="p-4 rounded-lg border border-white/8 bg-[#0c101a] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
                  Global Default Provider &amp; Model
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Inherited by all tasks without a custom override. Leave unset to follow your
                  active BYOK provider.
                </p>
              </div>
              <button
                type="submit"
                disabled={savingTask === 'default'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                {savingTask === 'default' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Default</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Provider Configuration</span>
                <select
                  value={defaultConfigId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setDefaultConfigId(nextId);
                    const cfg = configs.find((c) => c.id === nextId);
                    setDefaultModel(cfg?.model ?? '');
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                >
                  <option value="">Follow Active Provider (Automatic)</option>
                  {configs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} ({c.provider})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Default Model ID</span>
                <input
                  type="text"
                  list="sf-default-model-list"
                  disabled={!defaultConfigId}
                  value={defaultModel}
                  onChange={(e) => setDefaultModel(e.target.value)}
                  placeholder={
                    defaultConfigId ? 'Select or type model ID' : 'Uses active provider model'
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white disabled:opacity-50"
                />
                <datalist id="sf-default-model-list">
                  {modelsForConfig(defaultConfigId).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </label>
            </div>
          </form>

          {/* Per-Task Overrides */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
              Per-Task Model Overrides ({overview.tasks.length} Tasks)
            </h3>

            <div className="space-y-2">
              {overview.tasks.map((taskMeta) => {
                const route = overview.effectiveRoutes.find((r) => r.task === taskMeta.key);
                if (!route) return null;
                const override = overview.routing.taskOverrides[taskMeta.key];
                const isOverridden = Boolean(override);
                const selectedConfigId = override?.configId ?? '';
                const selectedModel = override?.model ?? '';
                const testState = testResults[taskMeta.key];
                const caps = route.capabilities;

                return (
                  <div
                    key={taskMeta.key}
                    className="p-3.5 rounded-lg border border-white/8 bg-[#0c101a] space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-white">
                            {taskMeta.label}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] border ${
                              isOverridden
                                ? 'bg-violet-500/15 text-violet-300 border-violet-500/30'
                                : 'bg-white/5 text-slate-400 border-white/10'
                            }`}
                          >
                            {isOverridden
                              ? 'Override'
                              : route.source === 'global_default'
                                ? 'Global Default'
                                : route.source === 'active_provider'
                                  ? 'Active Provider'
                                  : route.source === 'server_fallback'
                                    ? 'Server Fallback'
                                    : 'Unconfigured'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {taskMeta.description}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleTestRoute(route)}
                          disabled={testingTask === taskMeta.key || !route.provider}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-white/12 hover:bg-white/5 text-[11px] text-slate-200 disabled:opacity-40"
                        >
                          {testingTask === taskMeta.key ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <FlaskConical className="w-3 h-3" />
                          )}
                          <span>Test</span>
                        </button>
                        {isOverridden && (
                          <button
                            type="button"
                            onClick={() => void handleTaskOverrideChange(taskMeta.key, '')}
                            disabled={savingTask === taskMeta.key}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-white/12 hover:bg-white/5 text-[11px] text-slate-300"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reset</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <select
                        aria-label={`${taskMeta.label} provider`}
                        value={selectedConfigId}
                        disabled={savingTask === taskMeta.key}
                        onChange={(e) => {
                          const cid = e.target.value;
                          const cfg = configs.find((c) => c.id === cid);
                          void handleTaskOverrideChange(taskMeta.key, cid, cfg?.model);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white"
                      >
                        <option value="">
                          Inherit Default
                          {route.provider && !isOverridden
                            ? ` (${route.provider}/${route.model})`
                            : ''}
                        </option>
                        {configs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label} ({c.provider})
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label={`${taskMeta.label} model`}
                        value={selectedModel || route.model || ''}
                        disabled={!selectedConfigId || savingTask === taskMeta.key}
                        onChange={(e) =>
                          void handleTaskOverrideChange(
                            taskMeta.key,
                            selectedConfigId,
                            e.target.value
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/10 text-xs text-white disabled:opacity-50"
                      >
                        {selectedConfigId ? (
                          modelsForConfig(selectedConfigId).map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))
                        ) : (
                          <option value={route.model || ''}>
                            {route.model || 'No model configured'}
                          </option>
                        )}
                      </select>
                    </div>

                    {/* Capability pills & last handled by */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {caps && (
                          <>
                            <span
                              className={`px-1.5 py-0.5 rounded border ${
                                caps.structuredOutputs
                                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                                  : 'border-red-500/30 bg-red-500/10 text-red-300'
                              }`}
                            >
                              JSON: {caps.structuredOutputs ? 'Yes' : 'No'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-300">
                              Tools: {caps.toolCalling ? 'Yes' : 'No'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-300">
                              Vision: {caps.imageInputs ? 'Yes' : 'No'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-300">
                              Reasoning: {caps.reasoningControl ? 'Yes' : 'No'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-300">
                              Streaming: {caps.streaming ? 'Yes' : 'No'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-300">
                              {formatContextWindow(caps.contextWindowTokens)}
                            </span>
                          </>
                        )}
                      </div>

                      {route.lastHandledBy && (
                        <span className="text-slate-400">
                          Last handled by{' '}
                          <span className="text-slate-200 font-medium">
                            {route.lastHandledBy.provider}/{route.lastHandledBy.model}
                          </span>
                        </span>
                      )}
                    </div>

                    {/* Compatibility errors & warnings */}
                    {route.compatibility.errors.map((errMsg, idx) => (
                      <div
                        key={`err-${idx}`}
                        className="p-2 rounded border border-red-500/30 bg-red-500/10 text-[11px] text-red-200 flex items-start gap-1.5"
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{errMsg}</span>
                      </div>
                    ))}
                    {route.compatibility.warnings.map((warnMsg, idx) => (
                      <div
                        key={`warn-${idx}`}
                        className="p-2 rounded border border-amber-500/25 bg-amber-500/10 text-[11px] text-amber-200 flex items-start gap-1.5"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{warnMsg}</span>
                      </div>
                    ))}
                    {testState && (
                      <div
                        className={`p-2 rounded border text-[11px] flex items-center gap-1.5 ${
                          testState.ok
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                            : 'border-red-500/30 bg-red-500/10 text-red-200'
                        }`}
                      >
                        {testState.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{testState.message}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
};
