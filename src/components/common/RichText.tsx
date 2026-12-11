import { Fragment } from 'react';
import { CodeBlock } from './CodeBlock';

interface RichTextProps {
  text: string;
}

function normalizeDisplayText(raw: string): string {
  return raw.replace(/(\\\\)|\\n(?![\\"'])/g, (match, doubleSlash) =>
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

/**
 * Lightweight, safe renderer for technical prose containing fenced code blocks,
 * inline code (`...`), bold (**...**), and paragraphs/lists without heavy deps.
 */
export function RichText({ text }: RichTextProps) {
  const normalizedText = normalizeDisplayText(text);
  const segments = normalizedText.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-3 text-[15px] leading-relaxed text-slate-300">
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

        const blocks = segment
          .split(/\n{2,}/)
          .map((b) => b.trim())
          .filter(Boolean);

        return (
          <Fragment key={idx}>
            {blocks.map((block, bIdx) => {
              const glossary = parseInlineGlossaryBlock(block);
              if (glossary) {
                return (
                  <div
                    key={bIdx}
                    className="rounded-lg border border-white/8 bg-white/[0.025] p-3.5 space-y-2"
                  >
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      {glossary.heading}
                    </div>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                      {glossary.entries.map((entry, eIdx) => (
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

              const lines = block.split('\n');
              const firstLineTrimmed = lines[0]?.trim() ?? '';
              const restLines = lines.slice(1);
              if (
                restLines.length > 0 &&
                firstLineTrimmed.endsWith(':') &&
                restLines.every((l) => l.trim().startsWith('- ') || l.trim().startsWith('* '))
              ) {
                const isShortHeading =
                  firstLineTrimmed.length <= 72 && !/[.!?]\s+/.test(firstLineTrimmed);
                if (isShortHeading) {
                  return (
                    <div key={bIdx} className="space-y-2">
                      <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                        {renderInline(firstLineTrimmed.slice(0, -1))}
                      </div>
                      <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-300">
                        {restLines.map((line, lIdx) => (
                          <li key={lIdx}>{renderInline(line.trim().slice(2))}</li>
                        ))}
                      </ul>
                    </div>
                  );
                }

                const trailingHeadingMatch = firstLineTrimmed.match(
                  /^([\s\S]+?[.!?])\s+([A-Za-z0-9 &/-]{3,60}:)$/
                );
                return (
                  <div key={bIdx} className="space-y-2.5">
                    {trailingHeadingMatch ? (
                      <>
                        <p className="whitespace-pre-line">
                          {renderInline(trailingHeadingMatch[1].trim())}
                        </p>
                        <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 pt-1">
                          {renderInline(trailingHeadingMatch[2].slice(0, -1))}
                        </div>
                      </>
                    ) : (
                      <p className="whitespace-pre-line">
                        {renderInline(firstLineTrimmed)}
                      </p>
                    )}
                    <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-300">
                      {restLines.map((line, lIdx) => (
                        <li key={lIdx}>{renderInline(line.trim().slice(2))}</li>
                      ))}
                    </ul>
                  </div>
                );
              }

              const isBulletList = lines.every(
                (l) => l.trim().startsWith('- ') || l.trim().startsWith('* ')
              );
              if (isBulletList) {
                return (
                  <ul
                    key={bIdx}
                    className="list-disc pl-5 space-y-1.5 text-slate-300"
                  >
                    {lines.map((line, lIdx) => (
                      <li key={lIdx}>{renderInline(line.trim().slice(2))}</li>
                    ))}
                  </ul>
                );
              }

              return (
                <p key={bIdx} className="whitespace-pre-line">
                  {renderInline(block)}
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
  const tokens = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/10 font-mono text-[13px] text-blue-200"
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
    return <Fragment key={i}>{tok}</Fragment>;
  });
}
