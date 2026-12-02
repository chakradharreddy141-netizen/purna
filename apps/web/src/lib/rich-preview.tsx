'use client';

import type { ReactNode } from 'react';

const ALLOWED_HTML_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'div',
  'section',
  'article',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'strong',
  'b',
  'em',
  'i',
  'a',
  'hr',
  'br',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'span',
]);

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let n = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    const token = match[0]!;
    const key = `${keyPrefix}-${n++}`;
    if (token.startsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      parts.push(
        <code
          key={key}
          className="rounded px-1 py-0.5 font-mono text-[11px]"
          style={{ backgroundColor: 'var(--bg-muted)' }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  return parts;
}

/** Render simple Markdown safely into themed React nodes without runtime script evaluation. */
export function MarkdownRichPreview({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="overflow-x-auto rounded-md border p-3 font-mono text-xs leading-relaxed"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = renderInlineMarkdown(headingMatch[2]!, `h-${i}`);
      const sizeClass =
        level === 1
          ? 'text-xl font-bold'
          : level === 2
            ? 'text-lg font-semibold'
            : level === 3
              ? 'text-base font-semibold'
              : 'text-sm font-semibold';
      blocks.push(
        <div key={`h-${i}`} className={`font-display pt-2 ${sizeClass}`} style={{ color: 'var(--ink-primary)' }}>
          {content}
        </div>,
      );
      i += 1;
      continue;
    }

    if (/^[-*_]{3,}$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} className="my-2" style={{ borderColor: 'var(--border)' }} />);
      i += 1;
      continue;
    }

    if (line.startsWith('> ')) {
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="border-l-2 pl-3 text-sm italic"
          style={{ borderColor: 'var(--accent)', color: 'var(--ink-secondary)' }}
        >
          {renderInlineMarkdown(line.slice(2), `bq-${i}`)}
        </blockquote>,
      );
      i += 1;
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc space-y-1 pl-5 text-sm">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `li-${i}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal space-y-1 pl-5 text-sm">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `oli-${i}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^(#{1,6}\s|```|>\s|[-*+]\s|\d+\.\s|[-*_]{3,}$)/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="text-sm leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
        {renderInlineMarkdown(paraLines.join(' '), `p-${i}`)}
      </p>,
    );
  }

  return <div className="space-y-3">{blocks}</div>;
}

function domNodeToReact(node: ChildNode, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object') {
    return null;
  }
  const children = Array.from(el.childNodes).map((c, idx) => domNodeToReact(c, `${key}-${idx}`));
  if (!ALLOWED_HTML_TAGS.has(tag)) {
    return <span key={key}>{children}</span>;
  }
  if (tag === 'br') return <br key={key} />;
  if (tag === 'hr') return <hr key={key} className="my-3" style={{ borderColor: 'var(--border)' }} />;
  if (tag === 'a') {
    const rawHref = el.getAttribute('href') ?? '';
    const safeHref = /^https?:\/\//i.test(rawHref) ? rawHref : '#';
    return (
      <a
        key={key}
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="underline"
        style={{ color: 'var(--accent)' }}
      >
        {children}
      </a>
    );
  }
  if (tag === 'pre') {
    return (
      <pre
        key={key}
        className="overflow-x-auto rounded-md border p-3 font-mono text-xs"
        style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
      >
        {children}
      </pre>
    );
  }
  if (tag === 'code') {
    return (
      <code key={key} className="rounded px-1 py-0.5 font-mono text-[11px]" style={{ backgroundColor: 'var(--bg-muted)' }}>
        {children}
      </code>
    );
  }
  if (tag === 'table') {
    return (
      <div key={key} className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">{children}</table>
      </div>
    );
  }
  if (tag === 'th' || tag === 'td') {
    const Cell = tag;
    return (
      <Cell key={key} className="border px-2.5 py-1.5" style={{ borderColor: 'var(--border)' }}>
        {children}
      </Cell>
    );
  }
  if (tag === 'h1') return <h1 key={key} className="font-display text-xl font-bold pt-2">{children}</h1>;
  if (tag === 'h2') return <h2 key={key} className="font-display text-lg font-semibold pt-2">{children}</h2>;
  if (tag === 'h3') return <h3 key={key} className="font-display text-base font-semibold pt-1.5">{children}</h3>;
  if (tag === 'ul') return <ul key={key} className="list-disc space-y-1 pl-5 text-sm">{children}</ul>;
  if (tag === 'ol') return <ol key={key} className="list-decimal space-y-1 pl-5 text-sm">{children}</ol>;
  if (tag === 'blockquote') {
    return (
      <blockquote
        key={key}
        className="border-l-2 pl-3 text-sm italic"
        style={{ borderColor: 'var(--accent)', color: 'var(--ink-secondary)' }}
      >
        {children}
      </blockquote>
    );
  }
  if (tag === 'p') return <p key={key} className="text-sm leading-relaxed">{children}</p>;
  const Tag = tag as 'div' | 'section' | 'article' | 'strong' | 'b' | 'em' | 'i' | 'li' | 'thead' | 'tbody' | 'tr' | 'span' | 'h4' | 'h5' | 'h6';
  return <Tag key={key}>{children}</Tag>;
}

/** Parse HTML markup in-browser with DOMParser and render strictly allowlisted semantic JSX nodes. */
export function HtmlRichPreview({ html }: { html: string }) {
  if (typeof DOMParser === 'undefined') {
    return <pre className="font-mono text-xs">{html}</pre>;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = Array.from(doc.body.childNodes).map((c, idx) => domNodeToReact(c, `html-${idx}`));
  return <div className="space-y-3" style={{ color: 'var(--ink-primary)' }}>{nodes}</div>;
}
