import React, { useMemo, useRef, useState } from 'react';
import type { LabLanguage } from '../../../shared/types';

interface CodeIdeEditorProps {
  id?: string;
  fileName: string;
  language: LabLanguage;
  value: string;
  onChange: (next: string) => void;
  onRunShortcut?: () => void;
  readOnly?: boolean;
}

const KEYWORDS_BY_LANG: Record<LabLanguage, Set<string>> = {
  javascript: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'default', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from',
    'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of',
    'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
    'typeof', 'undefined', 'var', 'void', 'while', 'yield',
  ]),
  typescript: new Set([
    'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class',
    'const', 'continue', 'default', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in',
    'instanceof', 'interface', 'keyof', 'let', 'never', 'new', 'null', 'number',
    'of', 'private', 'protected', 'public', 'readonly', 'return', 'static',
    'string', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
    'typeof', 'undefined', 'unknown', 'var', 'void', 'while',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
    'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass',
    'raise', 'return', 'True', 'try', 'while', 'with', 'yield',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
    'fallthrough', 'false', 'for', 'func', 'go', 'goto', 'if', 'import',
    'interface', 'map', 'nil', 'package', 'range', 'return', 'select', 'struct',
    'switch', 'true', 'type', 'var', 'error', 'string', 'int', 'bool', 'byte',
  ]),
  csharp: new Set([
    'abstract', 'as', 'async', 'await', 'base', 'bool', 'break', 'byte', 'case',
    'catch', 'char', 'class', 'const', 'continue', 'decimal', 'default', 'do',
    'double', 'else', 'enum', 'false', 'finally', 'float', 'for', 'foreach', 'if',
    'in', 'int', 'interface', 'internal', 'is', 'lock', 'long', 'namespace', 'new',
    'null', 'object', 'override', 'private', 'protected', 'public', 'readonly',
    'record', 'ref', 'return', 'sealed', 'static', 'string', 'struct', 'switch',
    'this', 'throw', 'true', 'try', 'typeof', 'using', 'var', 'virtual', 'void',
    'while',
  ]),
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightCodeHtml(code: string, language: LabLanguage): string {
  const keywords = KEYWORDS_BY_LANG[language] ?? KEYWORDS_BY_LANG.javascript;
  const commentRegex =
    language === 'python'
      ? /#[^\n]*/g
      : /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

  // Tokenize comments, strings, numbers, identifiers, and other text safely
  const tokenRegex = new RegExp(
    `(${commentRegex.source})|("([^"\\\\]|\\\\.)*"|'([^'\\\\]|\\\\.)*'|\`([^\`\\\\]|\\\\.)*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*\\b)`,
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
      out += `<span class="text-slate-500 italic">${escapeHtml(full)}</span>`;
    } else if (str) {
      out += `<span class="text-emerald-300">${escapeHtml(full)}</span>`;
    } else if (num) {
      out += `<span class="text-amber-300">${escapeHtml(full)}</span>`;
    } else if (ident) {
      if (keywords.has(ident)) {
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
  // Trailing newline ensures overlay height stays aligned with textarea
  return out + (code.endsWith('\n') ? ' ' : '');
}

export const CodeIdeEditor: React.FC<CodeIdeEditorProps> = ({
  id = 'lab-code-editor',
  fileName,
  language,
  value,
  onChange,
  onRunShortcut,
  readOnly = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });

  const lines = useMemo(() => value.split('\n'), [value]);
  const highlightedHtml = useMemo(
    () => highlightCodeHtml(value, language),
    [value, language]
  );

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const updateCursor = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const pos = ta.selectionStart ?? 0;
    const before = value.slice(0, pos);
    const line = before.split('\n').length;
    const lastNl = before.lastIndexOf('\n');
    const col = pos - lastNl;
    setCursor({ line, col });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onRunShortcut?.();
      return;
    }

    if (readOnly) return;
    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    if (e.key === 'Tab') {
      e.preventDefault();
      const indent = language === 'python' ? '    ' : '  ';
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const linePrefix = value.slice(lineStart, start);
        const spacesToRemove = linePrefix.startsWith(indent)
          ? indent.length
          : linePrefix.startsWith(' ')
            ? 1
            : 0;
        if (spacesToRemove > 0) {
          const next =
            value.slice(0, lineStart) + value.slice(lineStart + spacesToRemove);
          onChange(next);
          requestAnimationFrame(() => {
            ta.selectionStart = Math.max(lineStart, start - spacesToRemove);
            ta.selectionEnd = Math.max(lineStart, end - spacesToRemove);
          });
        }
      } else {
        const next = value.slice(0, start) + indent + value.slice(end);
        onChange(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + indent.length;
        });
      }
      return;
    }

    if (e.key === 'Enter') {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const currentLine = value.slice(lineStart, start);
      const leadingSpaces = currentLine.match(/^\s*/)?.[0] ?? '';
      const trimmed = currentLine.trimEnd();
      const extraIndent =
        trimmed.endsWith('{') || trimmed.endsWith(':')
          ? language === 'python'
            ? '    '
            : '  '
          : '';
      if (leadingSpaces || extraIndent) {
        e.preventDefault();
        const insert = `\n${leadingSpaces}${extraIndent}`;
        const next = value.slice(0, start) + insert + value.slice(end);
        onChange(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + insert.length;
        });
      }
    }
  };

  return (
    <div className="flex flex-col bg-[#090C11]">
      <div className="relative flex h-[360px] lg:h-[420px] overflow-hidden font-mono text-[13px] leading-6">
        {/* Line numbers gutter */}
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="select-none overflow-hidden bg-[#0c1018] border-r border-white/8 text-right px-3 py-3 text-slate-600 shrink-0 min-w-[3.25rem]"
        >
          {lines.map((_, idx) => (
            <div
              key={idx}
              className={
                idx + 1 === cursor.line ? 'text-slate-300 font-medium' : ''
              }
            >
              {idx + 1}
            </div>
          ))}
        </div>

        {/* Highlighted code overlay + interactive textarea */}
        <div className="relative flex-1 overflow-hidden">
          <pre
            ref={preRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 p-3 overflow-hidden whitespace-pre text-slate-200 font-mono text-[13px] leading-6"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          <label htmlFor={id} className="sr-only">
            Code editor for {fileName}
          </label>
          <textarea
            ref={textareaRef}
            id={id}
            value={value}
            readOnly={readOnly}
            onChange={(e) => onChange(e.target.value)}
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            onClick={updateCursor}
            onKeyUp={updateCursor}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="absolute inset-0 w-full h-full resize-none bg-transparent p-3 text-transparent caret-blue-400 selection:bg-blue-500/30 font-mono text-[13px] leading-6 whitespace-pre overflow-auto focus:outline-none"
          />
        </div>
      </div>

      {/* IDE Status Bar */}
      <div className="px-3.5 py-1.5 border-t border-white/8 bg-[#0c1018] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
        <div className="flex items-center gap-3">
          <span className="text-slate-300">{fileName}</span>
          <span className="uppercase text-blue-400">{language}</span>
          <span>
            Ln {cursor.line}, Col {cursor.col}
          </span>
        </div>
        <div className="text-slate-500">
          Tab: indent · Ctrl+Enter: run tests
        </div>
      </div>
    </div>
  );
};
