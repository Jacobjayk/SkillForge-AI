import { useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Paperclip,
  Search,
  Send,
} from 'lucide-react';
import type {
  AIConversationMessage,
  MentorMode,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { getMentorSuggestedPrompts } from '../../utils/lessonLayout';
import { RichText } from '../common/RichText';

interface MentorViewProps {
  workspace: WorkspaceSnapshot;
  selectedPathId?: string | null;
  selectedModuleId?: string | null;
  selectedLessonId?: string | null;
  onWorkspaceRefresh: () => Promise<void>;
}

const MODES: { id: MentorMode; label: string; summary: string }[] = [
  { id: 'hint', label: 'Hint', summary: 'Guides you step by step without giving away the answer.' },
  { id: 'explain', label: 'Explain', summary: 'Breaks down how a concept or mechanism works.' },
  { id: 'debug', label: 'Debug', summary: 'Traces errors, logs, or failing code systematically.' },
  { id: 'review', label: 'Review', summary: 'Critiques your code, design, or written reasoning.' },
  { id: 'challenge', label: 'Challenge', summary: 'Tests your transfer with a realistic follow-up problem.' },
  { id: 'solution', label: 'Solution', summary: 'Provides a full worked reference approach with trade-offs.' },
];

function findMentorConversation(
  conversations: WorkspaceSnapshot['conversations'],
  pathId: string
) {
  return conversations.find(
    (c) =>
      c.contextType === 'mentor' &&
      (pathId ? c.learningPathId === pathId : !c.learningPathId)
  );
}

export function MentorView({
  workspace,
  selectedPathId: initialPathId,
  selectedModuleId: initialModuleId,
  selectedLessonId: initialLessonId,
  onWorkspaceRefresh,
}: MentorViewProps) {
  const defaultPath =
    (initialPathId
      ? workspace.learningPaths.find((p) => p.id === initialPathId)
      : undefined) ??
    workspace.learningPaths.find((p) => p.status === 'active') ??
    workspace.learningPaths[0];

  const [panelTab, setPanelTab] = useState<'chat' | 'docs'>('chat');
  const [selectedPathId, setSelectedPathId] = useState(defaultPath?.id ?? '');
  const activePath = workspace.learningPaths.find(
    (p) => p.id === selectedPathId
  );
  const modules = activePath?.milestones.flatMap((ms) => ms.modules) ?? [];
  const activeMod =
    (initialPathId === selectedPathId && initialModuleId
      ? modules.find((m) => m.id === initialModuleId)
      : undefined) ?? modules[0];
  const activeLesson =
    initialPathId === selectedPathId && initialLessonId
      ? modules.flatMap((m) => m.lessons).find((l) => l.id === initialLessonId)
      : undefined;

  const [mode, setMode] = useState<MentorMode>('hint');
  const [message, setMessage] = useState('');
  const [attachOpen, setAttachOpen] = useState(false);
  const [codeOrArtifact, setCodeOrArtifact] = useState('');
  const [errorOutput, setErrorOutput] = useState('');
  const [useDocSearch, setUseDocSearch] = useState(false);

  const initialConv = findMentorConversation(
    workspace.conversations,
    defaultPath?.id ?? ''
  );
  const [conversationId, setConversationId] = useState<string | undefined>(
    initialConv?.id
  );
  const [messages, setMessages] = useState<AIConversationMessage[]>(
    initialConv?.messages ?? []
  );
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [docQuery, setDocQuery] = useState('');
  const [docLoading, setDocLoading] = useState(false);
  const [docResult, setDocResult] = useState<{
    summary: string;
    citations: { title: string; uri: string }[];
  } | null>(null);

  const activeModeMeta = MODES.find((m) => m.id === mode) ?? MODES[0];
  const openGapTopics = workspace.knowledgeGaps
    .filter((g) => !g.resolved && (!selectedPathId || g.learningPathId === selectedPathId))
    .map((g) => g.topic);

  const suggestedPrompts = getMentorSuggestedPrompts({
    subject: activePath?.subject,
    moduleTitle: activeMod?.title,
    gapTopics: openGapTopics,
  });

  const handleSelectPath = (nextPathId: string) => {
    setSelectedPathId(nextPathId);
    setErrorMsg(null);
    const matchingConv = findMentorConversation(
      workspace.conversations,
      nextPathId
    );
    setConversationId(matchingConv?.id);
    setMessages(matchingConv?.messages ?? []);
  };

  const sendMessageText = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setErrorMsg(null);

    try {
      const resp = await apiClient.sendMentorMessage({
        conversationId,
        contextType: 'mentor',
        mode,
        message: trimmed,
        codeOrArtifact: codeOrArtifact.trim() || undefined,
        errorOutput: errorOutput.trim() || undefined,
        useDocSearch,
        learningPathId: selectedPathId || undefined,
        moduleId: activeMod?.id || undefined,
        lessonId: activeLesson?.id || undefined,
      });
      setConversationId(resp.conversation.id);
      setMessages(resp.conversation.messages);
      setMessage('');
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to reach AI Mentor.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendMessageText(message);
  };

  const handleDocSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docQuery.trim() || docLoading) return;
    setDocLoading(true);
    setErrorMsg(null);
    try {
      const result = await apiClient.searchDocs({
        subject: activePath?.subject || 'Software Engineering',
        query: docQuery.trim(),
      });
      setDocResult(result);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Documentation lookup failed.'
      );
    } finally {
      setDocLoading(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-5">
      {/* Header + Visible Context Selector + Chat/Docs Switch */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-white">
            AI Mentor
          </h1>
          <p className="text-sm text-slate-400 mt-0.5 truncate">
            {activePath
              ? `Context: ${activePath.subject} · ${activePath.title}${
                  activeLesson ? ` · ${activeLesson.title}` : ''
                }`
              : 'Context: General Technical Study'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <label htmlFor="mentor-path-select" className="sr-only">
            Learning path context
          </label>
          <select
            id="mentor-path-select"
            value={selectedPathId}
            onChange={(e) => handleSelectPath(e.target.value)}
            className="rounded-lg bg-[#111622] border border-white/12 px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none max-w-[220px]"
          >
            <option value="">General Engineering</option>
            {workspace.learningPaths.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <div
            role="tablist"
            aria-label="Mentor tools"
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/8"
          >
            <button
              type="button"
              role="tab"
              aria-selected={panelTab === 'chat'}
              onClick={() => setPanelTab('chat')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                panelTab === 'chat'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Tutor Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={panelTab === 'docs'}
              onClick={() => setPanelTab('docs')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                panelTab === 'docs'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Docs Search
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-xs flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {panelTab === 'chat' ? (
        <div className="rounded-xl border border-white/10 bg-[#111622] flex flex-col overflow-hidden">
          {/* Quiet Tutor Mode Bar */}
          <div className="px-5 py-3 border-b border-white/8 bg-[#0E121B] space-y-2">
            <div
              className="flex flex-wrap gap-1.5"
              role="tablist"
              aria-label="Mentor assistance mode"
            >
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === m.id}
                  onClick={() => {
                    setMode(m.id);
                    if (m.id === 'debug' || m.id === 'review') {
                      setAttachOpen(true);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === m.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-400">{activeModeMeta.summary}</p>
          </div>

          {/* Conversation Canvas */}
          <div className="p-5 sm:p-6 space-y-5 min-h-[320px] max-h-[500px] overflow-y-auto">
            {messages.length === 0 ? (
              <div className="py-6 space-y-4 max-w-2xl mx-auto">
                <div className="space-y-1">
                  <h2 className="font-display text-base font-semibold text-white">
                    Start a Conversation
                  </h2>
                  <p className="text-xs text-slate-400">
                    Choose a suggested question below or ask anything in your own words.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {suggestedPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessageText(prompt)}
                      className="text-left p-3.5 rounded-lg border border-white/10 bg-[#0B0E14] hover:border-blue-500/40 hover:bg-blue-500/[0.05] text-xs text-slate-200 leading-relaxed transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`space-y-1.5 ${
                    msg.role === 'user'
                      ? 'ml-auto max-w-[85%] rounded-xl bg-blue-600/12 border border-blue-500/25 p-4'
                      : 'max-w-[92%] border-b border-white/6 pb-5 last:border-0 last:pb-0'
                  }`}
                >
                  <div className="text-xs font-medium text-slate-400 capitalize">
                    {msg.role === 'user'
                      ? 'You'
                      : `Tutor · ${msg.mode || 'explain'}`}
                  </div>
                  <div className="max-w-[68ch]">
                    <RichText text={msg.content} />
                  </div>
                  {msg.citations && msg.citations.length > 0 && (
                    <div className="mt-3 pt-2 border-t border-white/8 space-y-1 text-xs">
                      <div className="text-slate-400 font-medium">
                        Referenced Sources
                      </div>
                      {msg.citations.map((c, idx) => (
                        <a
                          key={idx}
                          href={c.uri}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 text-blue-400 hover:text-blue-300"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span>{c.title}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}

            {sending && (
              <div className="text-xs text-slate-400 flex items-center gap-2 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                <span>Thinking through your question...</span>
              </div>
            )}
          </div>

          {/* Input Composer */}
          <form
            onSubmit={handleSend}
            className="p-4 border-t border-white/8 bg-[#0E121B] space-y-3"
          >
            {attachOpen && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="mentor-code-input" className="sr-only">
                    Code or artifact snippet
                  </label>
                  <textarea
                    id="mentor-code-input"
                    rows={3}
                    value={codeOrArtifact}
                    onChange={(e) => setCodeOrArtifact(e.target.value)}
                    placeholder="Paste code, config, or work to review..."
                    className="w-full rounded-lg bg-[#0B0E14] border border-white/12 p-2.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mentor-error-input" className="sr-only">
                    Error output or logs
                  </label>
                  <textarea
                    id="mentor-error-input"
                    rows={3}
                    value={errorOutput}
                    onChange={(e) => setErrorOutput(e.target.value)}
                    placeholder="Paste error output or test failures..."
                    className="w-full rounded-lg bg-[#0B0E14] border border-white/12 p-2.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3">
              <label htmlFor="mentor-message-input" className="sr-only">
                Message to AI Mentor
              </label>
              <input
                id="mentor-message-input"
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={`Ask your tutor (${mode} mode)...`}
                className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!message.trim() || sending}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-medium whitespace-nowrap shrink-0"
              >
                <Send className="w-4 h-4" />
                <span>Send</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useDocSearch}
                  onChange={(e) => setUseDocSearch(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Include live documentation links</span>
              </label>

              <button
                type="button"
                aria-expanded={attachOpen}
                onClick={() => setAttachOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>{attachOpen ? 'Hide code & logs' : 'Attach code or error'}</span>
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-4">
          <form onSubmit={handleDocSearch} className="flex gap-2">
            <label htmlFor="doc-search-input" className="sr-only">
              Search official documentation
            </label>
            <input
              id="doc-search-input"
              type="text"
              value={docQuery}
              onChange={(e) => setDocQuery(e.target.value)}
              placeholder={`Search ${activePath?.subject || 'technical'} documentation...`}
              className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!docQuery.trim() || docLoading}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-medium whitespace-nowrap"
            >
              {docLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Search className="w-4 h-4" />
              )}
              <span>Search</span>
            </button>
          </form>

          {docResult ? (
            <div className="pt-4 border-t border-white/8 space-y-4 text-sm max-w-[68ch]">
              <RichText text={docResult.summary} />
              {docResult.citations.length > 0 && (
                <div className="space-y-1.5 pt-3 border-t border-white/6 text-xs">
                  <div className="font-medium text-slate-400">
                    Official Sources
                  </div>
                  {docResult.citations.map((c, idx) => (
                    <a
                      key={idx}
                      href={c.uri}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 text-blue-400 hover:text-blue-300"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{c.title}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400 leading-relaxed">
              Look up official documentation, standards, or API references for{' '}
              {activePath?.subject || 'your current study topic'}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
