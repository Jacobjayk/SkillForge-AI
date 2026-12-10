import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  PlugZap,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  AIConnectionTestResult,
  AIProviderConfigPublic,
  AIProvidersOverviewResponse,
  AIProviderType,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';

export function AIProvidersPanel() {
  const [overview, setOverview] = useState<AIProvidersOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [provider, setProvider] = useState<AIProviderType>('openai');
  const [label, setLabel] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AIConnectionTestResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<
    { id: string; label: string }[]
  >([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState('');

  const loadOverview = useCallback(async () => {
    setError(null);
    try {
      const data = await apiClient.getAIProviders();
      setOverview(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to load AI provider settings.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const selectedCatalogEntry = useMemo(
    () => overview?.catalog.find((c) => c.provider === provider) ?? null,
    [overview, provider]
  );

  const openNewForm = (defaultProvider: AIProviderType = 'openai') => {
    const entry = overview?.catalog.find((c) => c.provider === defaultProvider);
    setEditingId(null);
    setProvider(defaultProvider);
    setLabel('');
    setModel(entry?.defaultModel ?? '');
    setApiKey('');
    setBaseUrl(
      defaultProvider === 'openai_compatible'
        ? entry?.defaultBaseUrl ?? 'http://127.0.0.1:11434/v1'
        : ''
    );
    setIsActive(true);
    setTestResult(null);
    setDiscoveredModels([]);
    setModelsNotice(null);
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (cfg: AIProviderConfigPublic) => {
    setEditingId(cfg.id);
    setProvider(cfg.provider);
    setLabel(cfg.label);
    setModel(cfg.model);
    setApiKey(''); // Never pre-fill; leave blank to keep existing encrypted key
    setBaseUrl(cfg.baseUrl ?? '');
    setIsActive(cfg.isActive);
    setTestResult(null);
    setDiscoveredModels([]);
    setModelsNotice(null);
    setError(null);
    setFormOpen(true);
  };

  const handleProviderChange = (nextProvider: AIProviderType) => {
    setProvider(nextProvider);
    const entry = overview?.catalog.find((c) => c.provider === nextProvider);
    if (entry) {
      setModel(entry.defaultModel);
      setBaseUrl(
        nextProvider === 'openai_compatible'
          ? entry.defaultBaseUrl ?? 'http://127.0.0.1:11434/v1'
          : ''
      );
    }
    setDiscoveredModels([]);
    setModelsNotice(null);
    setTestResult(null);
  };

  const handleLoadModels = async () => {
    setLoadingModels(true);
    setError(null);
    setModelsNotice(null);
    try {
      const resp = await apiClient.fetchAIProviderModels({
        ...(editingId && !apiKey.trim() ? { configId: editingId } : {}),
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      });
      setDiscoveredModels(resp.models);
      if (resp.models.length > 0) {
        if (!resp.models.some((m) => m.id === model)) {
          setModel(resp.models[0].id);
        }
        setModelsNotice(`Loaded ${resp.models.length} models from endpoint.`);
      } else {
        setModelsNotice('Endpoint returned 0 models. Enter a Model ID manually.');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to load models from endpoint.'
      );
    } finally {
      setLoadingModels(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (editingId) {
        await apiClient.updateAIProvider(editingId, {
          label: label.trim() || undefined,
          model: model.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          baseUrl: baseUrl.trim() ? baseUrl.trim() : null,
          isActive,
        });
      } else {
        await apiClient.createAIProvider({
          provider,
          label:
            label.trim() ||
            `${selectedCatalogEntry?.label ?? provider} (${model.trim()})`,
          model: model.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
          isActive,
        });
      }
      setApiKey('');
      setFormOpen(false);
      setEditingId(null);
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to save AI provider configuration.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestDraft = async () => {
    setTestingId('draft');
    setError(null);
    setTestResult(null);
    try {
      const resp = await apiClient.testAIProviderConnection(
        editingId && !apiKey.trim()
          ? { configId: editingId }
          : {
              provider,
              model: model.trim(),
              ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
            }
      );
      setTestResult(resp.result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Connection test failed.'
      );
    } finally {
      setTestingId(null);
    }
  };

  const handleTestSaved = async (configId: string) => {
    setTestingId(configId);
    setError(null);
    setTestResult(null);
    try {
      const resp = await apiClient.testAIProviderConnection({ configId });
      setTestResult(resp.result);
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Connection test failed.'
      );
    } finally {
      setTestingId(null);
    }
  };

  const handleActivate = async (configId: string) => {
    setError(null);
    try {
      await apiClient.activateAIProvider(configId);
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to activate provider.'
      );
    }
  };

  const handleDelete = async (configId: string) => {
    setError(null);
    try {
      await apiClient.deleteAIProvider(configId);
      if (editingId === configId) {
        setFormOpen(false);
        setEditingId(null);
      }
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete provider.'
      );
    }
  };

  return (
    <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-blue-400" />
            <h2 className="font-display text-base font-semibold text-white">
              AI Providers &amp; Models (BYOK)
            </h2>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Bring your own API key from Google Gemini, OpenAI, Anthropic, OpenRouter, or any OpenAI-compatible endpoint. Keys are encrypted on the server and never returned to the browser.
          </p>
        </div>

        <button
          type="button"
          onClick={() => openNewForm()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Provider</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {testResult && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            testResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          {testResult.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
          )}
          <div className="space-y-0.5">
            <div className="font-medium">
              {testResult.ok ? 'Connection Verified' : 'Connection Failed'} ({testResult.latencyMs}ms)
            </div>
            <div>{testResult.message}</div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-400 py-3">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading AI provider configurations...</span>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-white/8 bg-[#0B0E14] px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              {overview?.activeConfigId ? (
                <span>
                  Active BYOK provider:{' '}
                  <strong className="text-white">
                    {
                      overview.configs.find(
                        (c) => c.id === overview.activeConfigId
                      )?.label
                    }
                  </strong>
                </span>
              ) : overview?.fallbackServerGeminiConfigured ? (
                <span>
                  Using server-configured <strong className="text-white">Google Gemini</strong> fallback. Add your own provider key to override.
                </span>
              ) : (
                <span className="text-amber-300">
                  No AI provider configured yet. Add an API key below to enable tutoring, curriculum generation, and assessments.
                </span>
              )}
            </div>
          </div>

          {overview && overview.configs.length > 0 && (
            <div className="space-y-2.5">
              {overview.configs.map((cfg) => (
                <div
                  key={cfg.id}
                  className={`rounded-lg border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    cfg.isActive
                      ? 'border-blue-500/40 bg-blue-500/[0.06]'
                      : 'border-white/10 bg-[#0B0E14]'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-white">
                        {cfg.label}
                      </span>
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/8 text-slate-300">
                        {cfg.provider}
                      </span>
                      {cfg.isActive && (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-500/20 text-blue-300">
                          Active
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span className="font-mono text-slate-300">{cfg.model}</span>
                      {cfg.hasApiKey && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <KeyRound className="w-3 h-3" />
                          {cfg.keyFingerprint || '••••'}
                        </span>
                      )}
                      {cfg.baseUrl && (
                        <span className="truncate max-w-[220px]">{cfg.baseUrl}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-0.5 text-[10px] text-slate-400">
                      {cfg.capabilities.structuredOutputs && (
                        <span className="px-1.5 py-0.5 rounded bg-white/5">JSON</span>
                      )}
                      {cfg.capabilities.toolCalling && (
                        <span className="px-1.5 py-0.5 rounded bg-white/5">Tools</span>
                      )}
                      {cfg.capabilities.imageInputs && (
                        <span className="px-1.5 py-0.5 rounded bg-white/5">Vision</span>
                      )}
                      {cfg.capabilities.webSearchGrounding && (
                        <span className="px-1.5 py-0.5 rounded bg-white/5">Web Search</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!cfg.isActive && (
                      <button
                        type="button"
                        onClick={() => handleActivate(cfg.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 text-xs font-medium"
                      >
                        Set Active
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleTestSaved(cfg.id)}
                      disabled={testingId === cfg.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-200 disabled:opacity-50"
                    >
                      {testingId === cfg.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <PlugZap className="w-3 h-3" />
                      )}
                      <span>Test</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForm(cfg)}
                      className="px-2.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-200"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(cfg.id)}
                      aria-label={`Delete ${cfg.label}`}
                      className="p-1.5 rounded-lg border border-white/10 hover:border-red-500/40 hover:text-red-400 text-slate-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {formOpen && (
            <form
              onSubmit={handleSave}
              className="rounded-lg border border-white/12 bg-[#0B0E14] p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  {editingId ? 'Edit Provider Configuration' : 'Add AI Provider'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingId(null);
                    setApiKey('');
                  }}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="byok-provider"
                    className="block text-xs text-slate-400 mb-1"
                  >
                    Provider
                  </label>
                  <select
                    id="byok-provider"
                    value={provider}
                    disabled={Boolean(editingId)}
                    onChange={(e) =>
                      handleProviderChange(e.target.value as AIProviderType)
                    }
                    className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm text-slate-100 disabled:opacity-60"
                  >
                    {(overview?.catalog ?? []).map((entry) => (
                      <option key={entry.provider} value={entry.provider}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="byok-label"
                    className="block text-xs text-slate-400 mb-1"
                  >
                    Display Label
                  </label>
                  <input
                    id="byok-label"
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. Work OpenAI GPT-4o"
                    className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm text-slate-100"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="byok-model-preset"
                      className="block text-xs text-slate-400"
                    >
                      {discoveredModels.length > 0
                        ? `Endpoint Models (${discoveredModels.length})`
                        : 'Model Preset'}
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleLoadModels()}
                      disabled={loadingModels}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50"
                    >
                      {loadingModels && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      <span>
                        {loadingModels ? 'Loading...' : 'Load Models'}
                      </span>
                    </button>
                  </div>
                  {discoveredModels.length > 10 && (
                    <input
                      type="text"
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                      placeholder="Filter loaded models (e.g. claude, gpt, gemini)..."
                      className="w-full mb-1.5 rounded-lg bg-[#111622] border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500"
                    />
                  )}
                  <select
                    id="byok-model-preset"
                    value={
                      (discoveredModels.length > 0
                        ? discoveredModels
                        : selectedCatalogEntry?.models ?? []
                      ).some((m) => m.id === model)
                        ? model
                        : '__custom__'
                    }
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setModel('');
                      } else {
                        setModel(e.target.value);
                      }
                    }}
                    className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm text-slate-100"
                  >
                    {(discoveredModels.length > 0
                      ? discoveredModels.filter(
                          (m) =>
                            !modelFilter.trim() ||
                            m.id
                              .toLowerCase()
                              .includes(modelFilter.trim().toLowerCase()) ||
                            m.label
                              .toLowerCase()
                              .includes(modelFilter.trim().toLowerCase())
                        )
                      : selectedCatalogEntry?.models ?? []
                    ).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    <option value="__custom__">Custom Model ID...</option>
                  </select>
                  {modelsNotice && (
                    <p className="text-[11px] text-emerald-400 mt-1">
                      {modelsNotice}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="byok-model-id"
                    className="block text-xs text-slate-400 mb-1"
                  >
                    Model ID
                  </label>
                  <input
                    id="byok-model-id"
                    type="text"
                    required
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="e.g. gpt-4o-mini or claude-3-5-sonnet-latest"
                    className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm font-mono text-slate-100"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="byok-api-key"
                    className="block text-xs text-slate-400 mb-1"
                  >
                    API Key{' '}
                    {editingId
                      ? '(leave blank to keep existing encrypted key)'
                      : selectedCatalogEntry?.requiresApiKey
                        ? '(required)'
                        : '(optional for local endpoints)'}
                  </label>
                  <input
                    id="byok-api-key"
                    type="password"
                    autoComplete="off"
                    required={
                      !editingId && Boolean(selectedCatalogEntry?.requiresApiKey)
                    }
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Paste API key — stored encrypted on server only"
                    className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm font-mono text-slate-100"
                  />
                </div>

                {selectedCatalogEntry?.supportsCustomEndpoint && (
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="byok-base-url"
                      className="block text-xs text-slate-400 mb-1"
                    >
                      Custom Base URL{' '}
                      {provider === 'openai_compatible'
                        ? '(required)'
                        : '(optional override)'}
                    </label>
                    <input
                      id="byok-base-url"
                      type="url"
                      required={provider === 'openai_compatible'}
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={
                        selectedCatalogEntry.defaultBaseUrl ??
                        'https://api.example.com/v1'
                      }
                      className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm font-mono text-slate-100"
                    />
                    {baseUrl.trim().toLowerCase().startsWith('http://') &&
                      !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(
                        baseUrl.trim()
                      ) && (
                        <div className="mt-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                          <span>
                            <strong>Security Warning:</strong> This endpoint uses unencrypted{' '}
                            <code className="font-mono">http://</code> on a non-local address.
                            API keys and prompts can be intercepted in transit. Use{' '}
                            <code className="font-mono">https://</code> before sending real
                            credentials or sensitive learning data.
                          </span>
                        </div>
                      )}
                  </div>
                )}
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="rounded border-white/20 bg-[#111622]"
                />
                <span>Set as active AI provider for my workspace</span>
              </label>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleTestDraft}
                  disabled={testingId === 'draft' || !model.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 disabled:opacity-50"
                >
                  {testingId === 'draft' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="w-3.5 h-3.5" />
                  )}
                  <span>Test Connection</span>
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingId ? 'Save Changes' : 'Save Provider'}</span>
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
