import { Fragment } from 'react';
import { CodeBlock } from './CodeBlock';

interface RichTextProps {
  text: string;
}

/**
 * Lightweight, safe renderer for technical prose containing fenced code blocks,
 * inline code (`...`), bold (**...**), and paragraphs/lists without heavy deps.
 */
export function RichText({ text }: RichTextProps) {
  const segments = text.split(/(```[\s\S]*?```)/g);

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
              const lines = block.split('\n');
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
