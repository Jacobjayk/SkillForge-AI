import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  code: string;
  language?: string;
  title?: string;
}

export function CodeBlock({ code, language = 'text', title }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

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
        <code>{code}</code>
      </pre>
    </div>
  );
}
