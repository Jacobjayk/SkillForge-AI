import { Fragment } from 'react';
import { CodeBlock } from './CodeBlock';

interface RichTextProps {
  text: string;
  compact?: boolean;
}

export type RichTextBlock =
  | {
      kind: 'glossary';
      heading: string;
      entries: Array<{ term: string; desc: string }>;
    }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'heading_list'; heading: string; items: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'hr' }
  | { kind: 'paragraph'; text: string };

function normalizeDisplayText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/(\\\\)|\\n(?![\\"'])/g, (match, doubleSlash) =>
      doubleSlash ? match : '\n'
    );
}

function parseInlineGlossaryBlock(
  block: string
): { heading: string; entries: Array<{ term: string; desc: string }> } | null {
  const match = block.match(/^([^:\n]{3,80}):\s*\{([^}]+)\}\s*$/);
  if (!match) return null;
  const heading = match[1].trim();
  const body = match[2].trim();
  const entries = body
    .split(/\s*;\s*/)
    .map((pair) => {
      const colonIdx = pair.indexOf(':');
      if (colonIdx <= 0) return null;
      const term = pair.slice(0, colonIdx).trim();
      const desc = pair.slice(colonIdx + 1).trim();
      return term && desc ? { term, desc } : null;
    })
    .filter((e): e is { term: string; desc: string } => e !== null);
  return entries.length >= 2 ? { heading, entries } : null;
}

const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const BULLET_RE = /^[-*]\s+(.+)$/;
const ORDERED_RE = /^\d+[.)]\s+(.+)$/;
const TABLE_SEP_RE = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;
const HR_RE = /^(?:[-*_]){3,}$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;

function splitPipeRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isBlockStart(lines: string[], idx: number): boolean {
  const trimmed = lines[idx]?.trim() ?? '';
  if (!trimmed) return true;
  if (parseInlineGlossaryBlock(trimmed)) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (BULLET_RE.test(trimmed)) return true;
  if (ORDERED_RE.test(trimmed)) return true;
  if (BLOCKQUOTE_RE.test(trimmed)) return true;
  if (
    trimmed.includes('|') &&
    idx + 1 < lines.length &&
    TABLE_SEP_RE.test(lines[idx + 1]?.trim() ?? '')
  ) {
    return true;
  }
  return false;
}

/**
 * Expands inline sequential numbered instructions (e.g. `Your task: 1. Do A 2. Do B`)
 * into newline-separated steps while leaving inline code spans and decimals untouched.
 */
export function expandInlineNumberedSteps(raw: string): string {
  const normalized = normalizeDisplayText(raw);
  const codeProtected = normalized.split(/(`[^`]+`)/g);
  // Mask backticked code spans with placeholders during step scanning
  const placeholders: string[] = [];
  const masked = codeProtected
    .map((part) => {
      if (part.startsWith('`') && part.endsWith('`')) {
        const key = `\u0000CODE${placeholders.length}\u0000`;
        placeholders.push(part);
        return key;
      }
      return part;
    })
    .join('');

  const lines = masked.split('\n');
  const expanded = lines.map((line) => {
    if (!/(?:^|[\s:])1\.\s+\S/.test(line) || !/\s2\.\s+\S/.test(line)) {
      return line;
    }
    let nextStep = 1;
    let changed = false;
    const stepRe = /(^|\s)(\d+)\.\s+(?=[A-Za-z`"'\(\[\u0000])/g;
    let out = '';
    let lastIdx = 0;
    for (const match of line.matchAll(stepRe)) {
      const stepNum = Number(match[2]);
      const matchIdx = match.index ?? 0;
      if (stepNum === nextStep) {
        const prefix = match[1];
        const before = line.slice(lastIdx, matchIdx);
        const lead =
          before.length === 0 && out.length === 0
            ? ''
            : nextStep === 1
              ? '\n\n'
              : '\n';
        out += before + lead + `${stepNum}. `;
        lastIdx = matchIdx + prefix.length + match[2].length + 2;
        // Consume any extra spaces after `N.`
        while (line[lastIdx] === ' ') lastIdx += 1;
        nextStep += 1;
        changed = true;
      }
    }
    if (!changed || nextStep <= 2) return line;
    out += line.slice(lastIdx);
    return out;
  });

  const rejoined = expanded.join('\n');
  return rejoined.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '');
}

/**
 * Parses a non-fenced markdown segment into structured blocks (headings, pipe tables,
 * ordered/unordered lists, glossaries, blockquotes, horizontal rules, and paragraphs).
 */
export function parseRichTextBlocks(segment: string): RichTextBlock[] {
  const lines = normalizeDisplayText(segment).split('\n');
  const blocks: RichTextBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i]?.trim() ?? '';
    if (!trimmed) {
      i += 1;
      continue;
    }

    const glossary = parseInlineGlossaryBlock(trimmed);
    if (glossary) {
      blocks.push({ kind: 'glossary', ...glossary });
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: Math.min(4, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1]?.trim() ?? '')
    ) {
      const headers = splitPipeRow(trimmed);
      if (headers.length >= 2) {
        i += 2; // Skip header + separator row
        const rows: string[][] = [];
        while (i < lines.length) {
          const rowTrimmed = lines[i]?.trim() ?? '';
          if (!rowTrimmed || !rowTrimmed.includes('|') || TABLE_SEP_RE.test(rowTrimmed)) {
            break;
          }
          const cells = splitPipeRow(rowTrimmed);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
          i += 1;
        }
        blocks.push({ kind: 'table', headers, rows });
        continue;
      }
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    if (
      trimmed.endsWith(':') &&
      i + 1 < lines.length &&
      BULLET_RE.test(lines[i + 1]?.trim() ?? '')
    ) {
      const items: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const bm = (lines[j]?.trim() ?? '').match(BULLET_RE);
        if (!bm) break;
        items.push(bm[1]);
        j += 1;
      }
      const isShortHeading = trimmed.length <= 72 && !/[.!?]\s+/.test(trimmed);
      if (isShortHeading) {
        blocks.push({
          kind: 'heading_list',
          heading: trimmed.slice(0, -1),
          items,
        });
      } else {
        const trailingHeadingMatch = trimmed.match(
          /^([\s\S]+?[.!?])\s+([A-Za-z0-9 &/-]{3,60}:)$/
        );
        if (trailingHeadingMatch) {
          blocks.push({ kind: 'paragraph', text: trailingHeadingMatch[1].trim() });
          blocks.push({
            kind: 'heading_list',
            heading: trailingHeadingMatch[2].slice(0, -1),
            items,
          });
        } else {
          blocks.push({ kind: 'paragraph', text: trimmed });
          blocks.push({ kind: 'ul', items });
        }
      }
      i = j;
      continue;
    }

    if (BULLET_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const bm = (lines[i]?.trim() ?? '').match(BULLET_RE);
        if (!bm) break;
        items.push(bm[1]);
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (ORDERED_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const om = (lines[i]?.trim() ?? '').match(ORDERED_RE);
        if (!om) break;
        items.push(om[1]);
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    if (BLOCKQUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = (lines[i]?.trim() ?? '').match(BLOCKQUOTE_RE);
        if (!qm) break;
        quoteLines.push(qm[1]);
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      const nextTrimmed = lines[i]?.trim() ?? '';
      if (
        nextTrimmed.endsWith(':') &&
        i + 1 < lines.length &&
        BULLET_RE.test(lines[i + 1]?.trim() ?? '')
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

/**
 * Lightweight, safe renderer for technical prose containing fenced code blocks,
 * ATX headings, pipe tables, ordered/unordered lists, glossaries, inline code,
 * bold, and italics without heavy dependencies.
 */
export function RichText({ text, compact = false }: RichTextProps) {
  const normalizedText = normalizeDisplayText(text);
  const segments = normalizedText.split(/(```[\s\S]*?```)/g);

  return (
    <div
      className={
        compact
          ? 'space-y-2 text-sm leading-relaxed text-slate-200'
          : 'space-y-3 text-[15px] leading-relaxed text-slate-300'
      }
    >
      {segments.map((segment, idx) => {
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const lang =
            firstNewline !== -1 ? inner.slice(0, firstNewline).trim() || 'code' : 'code';
          const code =
            firstNewline !== -1 ? inner.slice(firstNewline + 1).trimEnd() : inner;
          return <CodeBlock key={idx} code={code} language={lang} />;
        }

        const blocks = parseRichTextBlocks(segment);
        return (
          <Fragment key={idx}>
            {blocks.map((block, bIdx) => {
              if (block.kind === 'glossary') {
                return (
                  <div
                    key={bIdx}
                    className="rounded-lg border border-white/8 bg-white/2.5 p-3.5 space-y-2"
                  >
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      {block.heading}
                    </div>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                      {block.entries.map((entry, eIdx) => (
                        <div key={eIdx} className="space-y-0.5">
                          <dt className="font-mono font-semibold text-cyan-300">
                            {entry.term}
                          </dt>
                          <dd className="text-slate-300 leading-relaxed">
                            {renderInline(entry.desc)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                );
              }

              if (block.kind === 'heading') {
                const headingClasses =
                  block.level === 1
                    ? 'font-display text-lg font-semibold text-white pt-2'
                    : block.level === 2
                      ? 'font-display text-base font-semibold text-white pt-1.5'
                      : block.level === 3
                        ? 'font-display text-sm font-semibold text-slate-100 pt-1'
                        : 'text-xs font-semibold uppercase tracking-wider text-slate-300 pt-1';
                return (
                  <h4 key={bIdx} className={headingClasses}>
                    {renderInline(block.text)}
                  </h4>
                );
              }

              if (block.kind === 'table') {
                return (
                  <div
                    key={bIdx}
                    className="overflow-x-auto rounded-lg border border-white/10 bg-[#0A0E17]"
                  >
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-white/10 bg-white/4 text-slate-200">
                          {block.headers.map((header, hIdx) => (
                            <th
                              key={hIdx}
                              className="px-3 py-2 font-semibold whitespace-nowrap"
                            >
                              {renderInline(header)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/8 text-slate-300">
                        {block.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-white/2.5">
                            {row.map((cell, cIdx) => (
                              <td key={cIdx} className="px-3 py-2 align-top leading-relaxed">
                                {renderInline(cell)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }

              if (block.kind === 'heading_list') {
                return (
                  <div key={bIdx} className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      {renderInline(block.heading)}
                    </div>
                    <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-300">
                      {block.items.map((item, lIdx) => (
                        <li key={lIdx}>{renderInline(item)}</li>
                      ))}
                    </ul>
                  </div>
                );
              }

              if (block.kind === 'ul') {
                return (
                  <ul key={bIdx} className="list-disc pl-5 space-y-1.5">
                    {block.items.map((item, lIdx) => (
                      <li key={lIdx}>{renderInline(item)}</li>
                    ))}
                  </ul>
                );
              }

              if (block.kind === 'ol') {
                return (
                  <ol key={bIdx} className="list-decimal pl-5 space-y-1.5">
                    {block.items.map((item, lIdx) => (
                      <li key={lIdx}>{renderInline(item)}</li>
                    ))}
                  </ol>
                );
              }

              if (block.kind === 'blockquote') {
                return (
                  <blockquote
                    key={bIdx}
                    className="border-l-2 border-cyan-400/50 pl-3 py-0.5 text-sm text-slate-300/90 space-y-1"
                  >
                    {block.lines.map((qLine, qIdx) => (
                      <p key={qIdx}>{renderInline(qLine)}</p>
                    ))}
                  </blockquote>
                );
              }

              if (block.kind === 'hr') {
                return <hr key={bIdx} className="border-white/10 my-2" />;
              }

              return (
                <p key={bIdx} className="whitespace-pre-line">
                  {renderInline(block.text)}
                </p>
              );
            })}
          </Fragment>
        );
      })}
    </div>
  );
}

export function renderInline(line: string) {
  const tokens = line.split(/(`[^`]+`|\*\*[^*\n]+\*\*|\*[^\s*\n][^*\n]*?\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-white/6 border border-white/10 font-mono text-[13px] text-blue-200"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-100">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (
      tok.startsWith('*') &&
      tok.endsWith('*') &&
      !tok.startsWith('**') &&
      tok.length > 2
    ) {
      return (
        <em key={i} className="italic text-slate-100">
          {tok.slice(1, -1)}
        </em>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}
