import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  code: string;
  language?: string;
  title?: string;
  /** Dometrain-style clean snippet card without redundant title header bar */
  compact?: boolean;
}

const GENERIC_KEYWORDS = new Set([
  'async', 'await', 'bool', 'break', 'case', 'catch', 'class', 'const',
  'continue', 'def', 'default', 'elif', 'else', 'enum', 'except', 'export',
  'extends', 'false', 'False', 'finally', 'float', 'for', 'from', 'func',
  'function', 'if', 'implements', 'import', 'in', 'int', 'interface', 'is',
  'lambda', 'let', 'new', 'None', 'null', 'or', 'and', 'not', 'pass',
  'private', 'protected', 'public', 'raise', 'readonly', 'record', 'return',
  'static', 'str', 'string', 'struct', 'switch', 'this', 'throw', 'true',
  'True', 'try', 'type', 'typeof', 'undefined', 'using', 'var', 'void',
  'while', 'with', 'yield',
]);

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightSnippet(code: string, language: string): string {
  const lang = language.toLowerCase();
  const isHashComment =
    lang === 'python' ||
    lang === 'py' ||
    lang === 'bash' ||
    lang === 'sh' ||
    lang === 'yaml' ||
    lang === 'yml' ||
    lang === 'shell';
  const commentSrc = isHashComment
    ? '#[^\\n]*'
    : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  const tokenRegex = new RegExp(
    `(${commentSrc})|("([^"\\\\]|\\\\.)*"|'([^'\\\\]|\\\\.)*'|\`([^\`\\\\]|\\\\.)*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*\\b)`,
    'g'
  );

  let out = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }
    const [full, comment, str, , , , num, ident] = match;
    if (comment) {
      out += `<span class="text-emerald-400/75 italic">${escapeHtml(full)}</span>`;
    } else if (str) {
      out += `<span class="text-amber-300">${escapeHtml(full)}</span>`;
    } else if (num) {
      out += `<span class="text-orange-300">${escapeHtml(full)}</span>`;
    } else if (ident) {
      if (GENERIC_KEYWORDS.has(ident)) {
        out += `<span class="text-violet-300 font-medium">${escapeHtml(full)}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident)) {
        out += `<span class="text-cyan-300">${escapeHtml(full)}</span>`;
      } else {
        out += escapeHtml(full);
      }
    } else {
      out += escapeHtml(full);
    }
    lastIdx = tokenRegex.lastIndex;
  }
  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  return out;
}

function normalizeCodeDisplay(raw: string): string {
  // Convert accidental literal "\n" sequences from JSON string over-escaping into real newlines,
  // while keeping Windows paths (.venv\Scripts\activate) and quoted string escapes ("\n") intact.
  return raw.replace(/(\\\\)|\\n(?![\\"'])/g, (match, doubleSlash) =>
    doubleSlash ? match : '\n'
  );
}

export function CodeBlock({
  code,
  language = 'text',
  title,
  compact = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const displayCode = useMemo(() => normalizeCodeDisplay(code), [code]);
  const highlighted = useMemo(
    () => highlightSnippet(displayCode, language),
    [displayCode, language]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  if (compact) {
    return (
      <div className="group relative rounded-lg border border-white/8 bg-[#070A12] overflow-hidden">
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Copied code' : `Copy ${title || language} code`}
          className="absolute top-2.5 right-2.5 opacity-70 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-white rounded border border-white/10 bg-[#101624]/90 transition-opacity"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
        <pre className="p-4 pr-16 overflow-x-auto text-[13px] leading-6 font-mono text-slate-200">
          <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-white/10 bg-[#090C11] overflow-hidden">
      <div className="flex items-center justify-between gap-4 px-4 py-2 border-b border-white/8 bg-[#101521]">
        <div className="flex items-center gap-2 text-xs text-slate-400 min-w-0">
          {title && (
            <span className="font-medium text-slate-200 truncate">{title}</span>
          )}
          {title && <span aria-hidden="true">·</span>}
          <span className="font-mono text-slate-400 shrink-0">{language}</span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Copied code' : `Copy ${title || language} code`}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white rounded border border-white/10 hover:border-white/20 bg-white/[0.03] transition-colors whitespace-nowrap shrink-0"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-[13px] leading-relaxed font-mono text-slate-200">
        <code dangerouslySetInnerHTML={{ __html: highlighted }} />
      </pre>
    </div>
  );
}
