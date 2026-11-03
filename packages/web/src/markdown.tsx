import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ComponentProps } from 'react'

/**
 * 助手正文的 markdown 渲染：用 `react-markdown` + `remark-gfm`（支持表格/删除线/自动链接）。
 *
 * 为什么用库而不是自研（2026-11-03 用户定稿）：「可以引入，自研更麻烦」。选它的两个硬条件：
 * ①**默认不执行原始 HTML**（`skipHtml` 缺省 false 但 ReactMarkdown 不解析 HTML 标签，输出走 React 节点），
 *    所以模型输出里的 `<script>` 只会显示成文本，不需要再加一层 sanitizer；
 * ②它按 React 节点输出（不是 HTML 字符串），不碰 `dangerouslySetInnerHTML`。
 *
 * 这里只做「皮肤」：外链统一新窗口 + 图标，代码块/表格加自己的 class（样式在 app.css 的 `.md` 段）。
 */
export function renderMarkdown(source: string): React.ReactNode {
  if (source.trim() === '') return null
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }: ComponentProps<'a'>) => {
            const safe = typeof href === 'string' && /^(https?:|mailto:)/i.test(href) ? href : undefined
            if (safe === undefined) return <span>{children}</span>
            return (
              <a href={safe} target="_blank" rel="noreferrer noopener" className="md-link">
                <span className="md-link-icon" aria-hidden="true">🌐</span>
                {children}
              </a>
            )
          },
          pre: ({ children }: ComponentProps<'pre'>) => <pre className="md-pre">{children}</pre>,
          table: ({ children }: ComponentProps<'table'>) => (
            <div className="md-table-wrap">
              <table>{children}</table>
            </div>
          ),
          input: ({ checked }: ComponentProps<'input'>) => (
            <input type="checkbox" checked={checked === true} readOnly className="md-task" />
          ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
