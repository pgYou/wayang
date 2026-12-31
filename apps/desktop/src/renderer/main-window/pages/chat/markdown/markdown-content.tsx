import { memo, useMemo, useState } from 'react';
import { XMarkdown, type ComponentProps, type Tokens, type XMarkdownProps } from '@ant-design/x-markdown';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import { cn } from '@/renderer/shared/lib/cn';
// 第三方基础样式与主题随模块引入，不再堆进 globals.css。
import '@ant-design/x-markdown/dist/x-markdown.css';
import '@ant-design/x-markdown/themes/light.css';
import './x-markdown-tiny.scss';

/**
 * 裸链接遇到第一个中文/全角标点就断开。
 * marked 内建的 GFM url 规则用 `[^\s<]*` 一路吃到空白，`_backpedal` 只回退 ASCII 标点，
 * 所以 `https://a.com/x（注）` 会把全角括号及其后文字整段吞进 href。
 * 只列标点、不列汉字：URL 里的中文路径（`/中文页面`）要保持完整。
 */
const AUTOLINK_BREAK =
  /[\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\u2014\u2026\u201C\u201D\u2018\u2019\u00B7]/;
// 与 marked 内建 GFM url 规则逐字对齐：协议 `[hH][tT][tT][pP][sS]?` 大小写不敏感，
// `www\.` 只认小写；scheme 后必须跟同样的主机段，否则 `https://（注）` 这类裸前缀 marked 视为纯文本，这里也不做链接。
const AUTOLINK_START = /^(?:[hH][tT][tT][pP][sS]?:\/\/|www\.)(?:[a-zA-Z0-9-]+\.?)+[^\s<]*/;

/**
 * 对齐 marked 的 `_backpedal`（gfm inline 规则）：URL 主体不吃结尾的半角标点——不成对的 `(`/`)`，
 * 以及 `?!.,:;*_'"~`——这些要留在正文里。内建 url tokenizer 匹配后会反复用它回退到稳定，
 * 而我们在 CJK/全角标点处直接 slice 构造 token，绕过了那一步，所以 `https://a.com/x)，见下文`
 * 的 `)` 会被带进 href。正则与「循环到不再变化」都逐字取自 marked 的 url tokenizer。
 */
const MARKED_BACKPEDAL = /(?:[^?!.,:;*_'"~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*_'"~)]+(?!$))+/;
function backpedalLikeMarked(candidate: string): string {
  let text = candidate;
  for (;;) {
    const next = MARKED_BACKPEDAL.exec(text)?.[0] ?? '';
    if (next === text) return text;
    text = next;
  }
}

/**
 * 覆盖 marked 的裸链接切分：命中 AUTOLINK_BREAK 就在它前面截断，剩余文字交给 marked 继续按文本处理。
 * 不带 renderer，渲染仍走 x-markdown 的链接渲染器。
 * 没命中标点就返回 undefined，让 marked 原逻辑（`_backpedal` 回退半角括号/句号等）照常生效。
 */
const autolinkConfig: NonNullable<XMarkdownProps['config']> = {
  extensions: [
    {
      name: 'link',
      level: 'inline',
      start: (src) => src.search(/[hH][tT][tT][pP][sS]?:\/\/|www\./),
      tokenizer(src): Tokens.Link | undefined {
        // 已在 `[text](url)` 的链接文字里时不再切，避免 `<a>` 嵌套。
        if (this.lexer.state.inLink) return undefined;
        const match = AUTOLINK_START.exec(src);
        if (!match) return undefined;
        const idx = match[0].search(AUTOLINK_BREAK);
        if (idx < 0) return undefined;
        // 截断后沿用 marked 的半角标点回退；raw 必须等于实际消费长度，
        // marked 按 raw.length 继续切剩余文本，回退出去的标点才会留在正文里。
        const raw = backpedalLikeMarked(match[0].slice(0, idx));
        // `www.` 开头时 marked 会补上 `http://`，这里保持一致。
        const href = raw.startsWith('www.') ? `http://${raw}` : raw;
        return { type: 'link', raw, href, text: raw, tokens: [{ type: 'text', raw, text: raw }] };
      },
    },
  ],
};

interface MarkdownContentProps {
  content: string;
  /** 流式输出中：x-markdown 会按未闭合 token 做缓存，避免半截语法闪烁。 */
  streaming?: boolean;
  className?: string;
}

/** 围栏代码块：语言头 + 一键复制。注入 x-markdown 的 `code` 组件槽。 */
function CodeBlock({ block, lang, children, className }: ComponentProps) {
  const [copied, setCopied] = useState(false);

  // 行内代码（非 block）沿用 x-markdown 默认渲染，样式由 x-markdown-tiny 控制。
  if (!block) return <code className={className}>{children}</code>;

  const text = typeof children === 'string' ? children : String(children ?? '');
  const onCopy = (): void => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    // 与外界的间距来自 x-markdown 包在外面的那层 <pre>（主题的 --margin-pre），
    // 组件自己不再带上下的外边距；样式钩子在 x-markdown-tiny.scss。
    <div className="wayang-code-block overflow-hidden rounded-lg border border-border bg-grey-2">
      <div className="flex items-center justify-between border-b border-border px-3 py-1 text-xs text-muted-foreground">
        <span className="font-mono">{lang || 'text'}</span>
        <Button
          variant="ghost"
          size="xs"
          onClick={onCopy}
          title="复制代码"
          className="gap-1 py-1"
        >
          {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
          <span>{copied ? '已复制' : '复制'}</span>
        </Button>
      </div>
      <pre className="m-0 overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{text}</code>
      </pre>
    </div>
  );
}

/**
 * AI 输出文本渲染：x-markdown + x-markdown-tiny 主题，紧凑易读。
 */
export const MarkdownContent = memo(function MarkdownContent({
  content,
  streaming = false,
  className,
}: MarkdownContentProps) {
  const components = useMemo(() => ({ code: CodeBlock }), []);

  return (
    <XMarkdown
      openLinksInNewTab
      config={autolinkConfig}
      streaming={streaming ? { hasNextChunk: true } : undefined}
      components={components}
      className={cn('x-markdown-light x-markdown-tiny', className)}
    >
      {content}
    </XMarkdown>
  );
});
