import {
  Children,
  createContext,
  isValidElement,
  memo,
  useContext,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from '@/components/CodeBlock';
import { normalizeLanguage } from '@/lib/language';
import { noteStreamDebugRender } from '@/lib/streamDebug';

function flattenText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return flattenText(node.props.children);
  return '';
}

const StreamingContext = createContext(false);

function MarkdownPre({ children }: { children?: ReactNode }) {
  const streaming = useContext(StreamingContext);
  const first = Children.toArray(children)[0];
  if (isValidElement<{ className?: string; children?: ReactNode }>(first)) {
    const language = normalizeLanguage(
      /language-([^\s]+)/.exec(first.props.className ?? '')?.[1],
    );
    const code = flattenText(first.props.children).replace(/\n$/, '');
    return (
      <CodeBlock
        code={code}
        language={language}
        maxHeightClass="max-h-[26rem]"
        className="my-4"
        deferHighlight={streaming}
      />
    );
  }

  return (
    <pre className="my-4 overflow-x-auto rounded-lg border border-border bg-[#171717] p-4 font-mono text-[13px] leading-6">
      {children}
    </pre>
  );
}

const components: Components = {
  pre: MarkdownPre,
  h1({ children }) {
    return <h1 className="mt-7 mb-3 text-xl font-semibold tracking-tight first:mt-0">{children}</h1>;
  },
  h2({ children }) {
    return <h2 className="mt-6 mb-2.5 text-lg font-semibold tracking-tight first:mt-0">{children}</h2>;
  },
  h3({ children }) {
    return <h3 className="mt-5 mb-2 text-base font-semibold first:mt-0">{children}</h3>;
  },
  h4({ children }) {
    return <h4 className="mt-4 mb-1.5 text-sm font-semibold first:mt-0">{children}</h4>;
  },
  h5({ children }) {
    return <h5 className="mt-4 mb-1.5 text-sm font-medium first:mt-0">{children}</h5>;
  },
  h6({ children }) {
    return <h6 className="mt-4 mb-1.5 text-sm font-medium text-muted-foreground first:mt-0">{children}</h6>;
  },
  p({ children }) {
    return <p className="my-3 leading-7 first:mt-0 last:mb-0">{children}</p>;
  },
  ul({ children }) {
    return <ul className="my-3 list-disc space-y-1 pl-5 marker:text-muted-foreground">{children}</ul>;
  },
  ol({ children }) {
    return <ol className="my-3 list-decimal space-y-1 pl-5 marker:text-muted-foreground">{children}</ol>;
  },
  li({ children }) {
    return <li className="pl-0.5 leading-7 [&>p]:my-1">{children}</li>;
  },
  a({ href, title, children }) {
    return (
      <a
        href={href}
        title={title}
        target="_blank"
        rel="noreferrer noopener"
        className="font-medium underline decoration-muted-foreground/50 underline-offset-4 transition-colors hover:decoration-foreground"
      >
        {children}
      </a>
    );
  },
  blockquote({ children }) {
    return (
      <blockquote className="my-4 border-l-2 border-border pl-4 text-muted-foreground italic">
        {children}
      </blockquote>
    );
  },
  hr() {
    return <hr className="my-6 border-border" />;
  },
  table({ children }) {
    return (
      <div className="scrollbar-subtle my-4 w-full overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-left text-sm">{children}</table>
      </div>
    );
  },
  thead({ children }) {
    return <thead className="bg-muted/40">{children}</thead>;
  },
  th({ children }) {
    return (
      <th className="border-b border-border px-3 py-2 text-left text-xs font-medium text-muted-foreground">
        {children}
      </th>
    );
  },
  td({ children }) {
    return <td className="border-b border-border px-3 py-2 align-top leading-6">{children}</td>;
  },
  tr({ children }) {
    return <tr className="[&:last-child>td]:border-b-0">{children}</tr>;
  },
  strong({ children }) {
    return <strong className="font-semibold text-foreground">{children}</strong>;
  },
  em({ children }) {
    return <em className="italic">{children}</em>;
  },
  del({ children }) {
    return <del className="text-muted-foreground line-through">{children}</del>;
  },
  img({ src, alt, title }) {
    return (
      <img
        src={typeof src === 'string' ? src : undefined}
        alt={alt ?? ''}
        title={title}
        loading="lazy"
        className="my-4 max-w-full rounded-lg border border-border"
      />
    );
  },
  input({ type, checked, disabled }) {
    return (
      <input
        type={type}
        checked={checked}
        disabled={disabled}
        readOnly
        className="mr-1.5 size-3.5 translate-y-[-1px] accent-foreground"
      />
    );
  },
};

export const MARKDOWN_SURFACE_CLASS = 'markdown-content text-[14px] leading-7 text-[#e0e0e0]';

export const MarkdownBlock = memo(function MarkdownBlock({
  source,
  streaming = false,
}: {
  source: string;
  streaming?: boolean;
}) {
  noteStreamDebugRender('MarkdownBlock');
  return (
    <StreamingContext.Provider value={streaming}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </StreamingContext.Provider>
  );
});

export const Markdown = memo(function Markdown({
  children,
  streaming = false,
}: {
  children: string;
  streaming?: boolean;
}) {
  noteStreamDebugRender('Markdown');
  return (
    <div className={MARKDOWN_SURFACE_CLASS}>
      <MarkdownBlock source={children} streaming={streaming} />
    </div>
  );
});
