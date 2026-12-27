import ReactMarkdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

function safeLink(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

const components: Components = {
  a: ({ node: _node, href, children, title }) => {
    const safe = safeLink(href);
    return safe
      ? <a href={safe} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
      : <span className="assistant-blocked-link" title="只允许打开 http 或 https 链接">{children}</span>;
  },
  img: ({ node: _node, alt, title }) => (
    <span className="assistant-blocked-image" role="note" title={title}>
      图片未自动加载{alt ? `：${alt}` : ''}
    </span>
  ),
  table: ({ node: _node, ...props }) => <div className="assistant-table-wrap"><table {...props} /></div>,
};

/** Render model Markdown as React elements; raw HTML stays inert and images never load. */
export function AssistantMarkdown({ content }: { content: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>{content}</ReactMarkdown>;
}
