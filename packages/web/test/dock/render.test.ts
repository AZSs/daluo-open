import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { DiffView } from '../../src/dock/DiffView.tsx'
import { Dock } from '../../src/dock/Dock.tsx'
import { DockView, type DockViewProps } from '../../src/dock/DockView.tsx'
import { GuideView } from '../../src/dock/GuideView.tsx'
import { GitView } from '../../src/dock/GitView.tsx'
import { SearchRows, TreeRows } from '../../src/dock/FilesView.tsx'
import { PreviewView } from '../../src/dock/PreviewView.tsx'
import { DIFF_EMPTY_NOTE, GIT_CLEAN_NOTE, GIT_NOT_REPO_NOTE } from '../../src/dock/git.ts'
import { GUIDE_ENTRIES, makeTab } from '../../src/dock/model.ts'
import { IMAGE_PREVIEW_NOTE } from '../../src/dock/preview.ts'
import { CHANGED_BAR_TEXT, GONE_BAR_TEXT, changeBarOf } from '../../src/watch/probe.ts'
import type { SearchRow } from '../../src/dock/search.ts'
import type { TreeRow } from '../../src/dock/tree.ts'
import type { DockGitFacts, DockKind } from '../../src/dock/types.ts'

/**
 * 呈现层的结构判据（task-8 要求的组件测试；环境没有 jsdom，所以用 `renderToStaticMarkup`）：
 * 组件必须是**纯呈现**（无 hooks、无 fetch、无随机 id），才可能这样判。判的是：
 * 旧页 class/id 逐字复用（`rightdock` / `docktab` / `frow` / `fsearch` / `dline` / `guideentry`…）、
 * 隐藏语义（`hidden` 属性）、开合/全屏/自动占满的形态、以及各种说明行真的出现。
 */
const noop = (): void => {}

function el(props: DockViewProps): string {
  return renderToStaticMarkup(createElement(DockView, props))
}

/** 从 marker 到它所在标签的 `>`，方便只断言一个元素的属性。 */
function tagOf(html: string, marker: string): string {
  const at = html.indexOf(marker)
  if (at < 0) return ''
  const end = html.indexOf('>', at)
  return end < 0 ? html.slice(at) : html.slice(at, end + 1)
}

function tab(id: string, kind: DockKind, address = '') {
  return makeTab(id, kind, address)
}

const BASE_DOCK_PROPS: DockViewProps = {
  open: true,
  full: false,
  autoFull: false,
  dragging: false,
  tabs: [tab('d1', 'files')],
  current: 'd1',
  menuOpen: false,
  menuPos: { left: 12, top: 20 },
  pages: null,
  onToggleFull: noop,
  onCollapse: noop,
  onToggleAddMenu: noop,
  onTabFocus: noop,
  onTabClose: noop,
  onOpenKind: noop,
  onResizeStart: noop,
  onResizeMove: noop,
  onResizeEnd: noop,
  onResizeKeyDown: noop,
}

function dockProps(over: Partial<DockViewProps> = {}): DockViewProps {
  return { ...BASE_DOCK_PROPS, ...over } as DockViewProps
}

describe('DockView：容器结构与开合/全屏形态', () => {
  it('★ 打开：aside / tablist / 三个控制钮 / 页容器都在，拖宽手柄可见', () => {
    const html = el(dockProps())
    expect(html).toContain('class="rightdock"')
    expect(html).toContain('id="rightdock"')
    expect(html).toContain('aria-label="右侧栏"')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('class="docktab cur"')
    expect(html).toContain('工作区文件')
    expect(html).toContain('class="dockx"')
    expect(html).toContain('id="dock-add"')
    expect(html).toContain('id="dock-full"')
    expect(html).toContain('id="dock-collapse"')
    expect(html).toContain('class="dockpages"')
    expect(tagOf(html, 'class="fresize"')).not.toContain('hidden')
    expect(tagOf(html, 'id="rightdock"'), '打开时 aside 没有 hidden').not.toContain('hidden')
  })

  it('★ 收起：aside 与拖宽手柄都 hidden，页容器仍在（展开后状态还在）', () => {
    const html = el(dockProps({ open: false }))
    expect(tagOf(html, 'id="rightdock"')).toContain('hidden=""')
    expect(tagOf(html, 'class="fresize"')).toContain('hidden=""')
    expect(html).toContain('class="dockpages"')
  })

  it('★ 占满：aside 加 full、全屏钮 aria-pressed、拖宽手柄藏起', () => {
    const html = el(dockProps({ full: true }))
    expect(html).toContain('class="rightdock full"')
    expect(tagOf(html, 'id="dock-full"')).toContain('aria-pressed="true"')
    expect(tagOf(html, 'class="fresize"')).toContain('hidden=""')
  })

  it('★ 窗口装不下（自动占满）：不摆全屏钮（按了也改变不了形态）', () => {
    const html = el(dockProps({ full: true, autoFull: true }))
    expect(html).toContain('class="rightdock full"')
    expect(html).not.toContain('id="dock-full"')
  })

  it('★ 标签条：多枚之间有槽心、引导页单独留着不可关（quiet、没有关闭钮）', () => {
    const multi = el(dockProps({ tabs: [tab('d1', 'files'), tab('d2', 'git')], current: 'd2' }))
    expect(multi).toContain('class="dockslot"')
    expect(multi).toContain('role="tab"')
    expect(multi).toContain('aria-selected="false"')
    expect(multi).toContain('aria-selected="true"')

    const guide = el(dockProps({ tabs: [tab('d1', 'guide')], current: 'd1' }))
    expect(guide).toContain('class="docktab cur quiet"')
    expect(guide).toContain('开始')
    expect(guide).not.toContain('class="dockx"')
  })

  it('★ ＋菜单：默认收起；打开后四条入口（文件/终端/变更/开始，旧页顺序），已开的标 on', () => {
    const closed = el(dockProps())
    expect(tagOf(closed, 'class="appmenu dockmenu"')).toContain('hidden=""')
    const open = el(dockProps({ menuOpen: true }))
    expect(tagOf(open, 'class="appmenu dockmenu"')).not.toContain('hidden')
    expect(open.match(/role="menuitem"/g)).toHaveLength(4)
    expect(open).toContain('终端')
    expect(open).toContain('变更')
    expect(open).toContain('开始')
    expect(open).toContain('class="on"')
    expect(tagOf(open, 'class="appmenu dockmenu"')).toContain('style="left:12px;top:20px;width:180px"')
  })

  it('★ 页容器内容原样挂在 dockpages 里（页组件由 Dock 组装）', () => {
    const pages = createElement('div', { className: 'dockpage', 'data-kind': 'files' }, '页内容')
    const html = el(dockProps({ pages }))
    expect(html).toContain('<div class="dockpages"><div class="dockpage" data-kind="files">页内容</div></div>')
  })
})

describe('Dock（无 props 容器）', () => {
  it('★ SSR 渲染不碰 DOM：默认收起的右栏 + 拖宽手柄', () => {
    const html = renderToStaticMarkup(createElement(Dock))
    expect(html).toContain('id="rightdock"')
    expect(tagOf(html, 'id="rightdock"')).toContain('hidden=""')
    expect(html).toContain('class="fresize"')
    expect(html).toContain('class="dockpages"')
  })
})

describe('GuideView：引导页入口', () => {
  it('★ 两条入口带描述、图标与 data-kind', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { entries: GUIDE_ENTRIES, described: true, onOpen: noop }))
    expect(html).toContain('class="guide"')
    expect(html).toContain('class="guidehero"')
    expect(html).toContain('class="guideentry" data-kind="files"')
    expect(html).toContain('浏览会话工作区的文件')
    expect(html).toContain('class="guideentry" data-kind="git"')
    expect(html).toContain('看这个工作区的 git 变更')
    expect(html).toContain('class="guidetitle"')
    expect(html).toContain('class="guidedesc"')
  })

  it('★ 入口多到不精简（described=false）时不画描述', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { entries: GUIDE_ENTRIES, described: false, onOpen: noop }))
    expect(html).toContain('class="guidetitle"')
    expect(html).not.toContain('class="guidedesc"')
  })
})

describe('文件树 / 搜索结果：行结构', () => {
  const rows: TreeRow[] = [
    { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
    { kind: 'entry', path: 'src/b.ts', name: 'b.ts', type: 'file', depth: 1, expanded: false },
    { kind: 'entry', path: 'a.txt', name: 'a.txt', type: 'file', depth: 0, size: 12, expanded: false },
    { kind: 'note', tone: 'note', text: '读取中…', depth: 1 },
    { kind: 'note', tone: 'error', text: '读不到目录：boom', depth: 1 },
  ]

  it('★ 树行：目录 ▾/data-open、文件缩进/大小/选中、说明行走 fnote/ferr', () => {
    const html = renderToStaticMarkup(createElement(TreeRows, { rows, selected: 'a.txt', onToggle: noop, onOpen: noop }))
    const dirTag = tagOf(html, 'class="frow dir"')
    expect(dirTag).toContain('data-path="src"')
    expect(dirTag).toContain('data-open="1"')
    expect(dirTag).toContain('padding-left:10px')
    expect(html).toContain('class="fcaret">▾')
    expect(html).toContain('class="fname">src/')
    expect(html).toContain('class="frow sel"')
    expect(html).toContain('class="fname">a.txt')
    expect(html).toContain('class="fsize">12B')
    expect(html).toContain('padding-left:28px')
    expect(html).toContain('class="fnote">读取中…')
    expect(html).toContain('class="ferr">读不到目录：boom')
  })

  it('★ 搜索行：名字/目录前缀/目录带斜杠/选中态', () => {
    const searchRows: SearchRow[] = [
      { path: 'a/b/c.ts', name: 'c.ts', isDir: false, dirPrefix: 'a/b/', drill: '' },
      { path: 'src', name: 'src/', isDir: true, dirPrefix: '', drill: 'src/' },
    ]
    const html = renderToStaticMarkup(
      createElement(SearchRows, { rows: searchRows, selected: 'a/b/c.ts', onDrill: noop, onOpen: noop }),
    )
    expect(html).toContain('class="fsrow sel"')
    expect(html).toContain('title="a/b/c.ts"')
    expect(html).toContain('class="fspath">a/b/')
    expect(html).toContain('class="fname">c.ts')
    expect(html).toContain('class="fname">src/')
  })
})

describe('预览页：正文档位', () => {
  type PreviewProps = Parameters<typeof PreviewView>[0]
  const basePreview: PreviewProps = {
    path: 'src/a.txt',
    text: 'line1\nline2',
    mode: 'text',
    failure: null,
    status: '12B · 已到第 2 行，还有更多',
    canLoadMore: true,
    change: null,
    onReload: noop,
    onLoadMore: noop,
  }
  function preview(over: Partial<PreviewProps> = {}): string {
    return renderToStaticMarkup(createElement(PreviewView, Object.assign({}, basePreview, over)))
  }

  it('★ 纯文本：路径头拆 dir/name、逐行 fline、状态行、载入更多', () => {
    const html = preview()
    expect(html).toContain('class="fpdir">src/')
    expect(html).toContain('class="fpname">a.txt')
    expect(html).toContain('class="ftext"')
    expect(html).toContain('class="fline">line1\n')
    expect(html).toContain('class="fnote">12B · 已到第 2 行，还有更多')
    expect(tagOf(html, 'class="btn"')).not.toContain('hidden')
    expect(html).toContain('载入更多行')
  })

  it('★ markdown：走 Markdown 组件（.md），不画 ftext', () => {
    const html = preview({ path: 'README.md', text: '# 标题', mode: 'markdown' })
    expect(html).toContain('class="md"')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).not.toContain('class="ftext"')
  })

  it('★ 图片：出「没有字节端点」的说明，不发请求也不画 img', () => {
    const html = preview({ path: 'img/logo.png', mode: 'image', text: '', status: '' })
    expect(html).toContain(IMAGE_PREVIEW_NOTE)
    expect(html).not.toContain('<img')
    expect(html).toContain('class="fnote"')
  })

  it('★ 二进制兜底：软失败走 fnote（不是红色 ferr），文案带 not-text', () => {
    const html = preview({ mode: 'binary', failure: '读不到：不是 UTF-8（not-text）——二进制或非 UTF-8 文本，预览不替换字节。', status: '' })
    expect(html).toContain('class="fnote">读不到：不是 UTF-8（not-text）')
    expect(html).not.toContain('class="ferr"')
  })

  it('★ 载入更多失败：已读正文留着，错误另起一行（旧页 ctx.text 不清）', () => {
    const html = preview({ failure: '读不到：第 100 行读不了（bad-request）', status: '' })
    expect(html).toContain('class="fline">line1')
    expect(html).toContain('class="ferr">读不到：第 100 行读不了')
  })

  it('★ 读失败：普通错误走 ferr；没有更多时按钮 hidden', () => {
    const html = preview({ failure: '读不到：boom', status: '', canLoadMore: false })
    expect(html).toContain('class="ferr">读不到：boom')
    expect(tagOf(html, 'class="btn"')).toContain('hidden=""')
  })
})

describe('预览页：变更条（/watch + /file-version 探针的呈现）', () => {
  type PreviewProps = Parameters<typeof PreviewView>[0]
  const basePreview: PreviewProps = {
    path: 'src/a.ts',
    text: 'line1\nline2',
    mode: 'text',
    failure: null,
    status: '12B · 已到第 2 行，还有更多',
    canLoadMore: true,
    change: null,
    onReload: noop,
    onLoadMore: noop,
  }
  const preview = (over: Partial<PreviewProps> = {}): string =>
    renderToStaticMarkup(createElement(PreviewView, Object.assign({}, basePreview, over)))

  it('★ 没变更（change=null）⇒ 不画条（不误报）', () => {
    expect(preview()).not.toContain('class="fchanged"')
  })

  it('★ changed：条在**最上面**（先于路径头），文案逐字旧页，带「重新载入」', () => {
    const html = preview({ change: changeBarOf('changed') })
    expect(html).toContain('class="fchanged"')
    expect(html).toContain(CHANGED_BAR_TEXT)
    expect(html).toContain('重新载入')
    // 变更条必须压在路径头之上（旧页 showChanged 是 `.fview` 的首个子元素）
    expect(html.indexOf('class="fchanged"')).toBeLessThan(html.indexOf('class="fpath2"'))
    // 正文照旧在（announce 不 apply：读者看的那份不动）
    expect(html).toContain('class="fline">line1')
  })

  it('★ gone：文案说明「下面还是你打开时的那份」，带「重新载入」', () => {
    const html = preview({ change: changeBarOf('gone') })
    expect(html).toContain(GONE_BAR_TEXT)
    expect(html).toContain('重新载入')
    expect(html).toContain('class="fline">line1')
  })

  it('★ unknown（探针失败）：画「无法判断」+ 原因，**不给重载按钮**', () => {
    const html = preview({ change: changeBarOf('unknown', 'HTTP 500：探不了盘（internal）') })
    expect(html).toContain('class="fchanged"')
    expect(html).toContain('无法判断文件是否变了：HTTP 500：探不了盘（internal）')
    expect(html).not.toContain('重新载入')
  })

  it('★ same：不画条（探针判定「没变」时不吓人）', () => {
    expect(preview({ change: changeBarOf('same') })).not.toContain('class="fchanged"')
  })
})

describe('变更 / 改动页：行与说明', () => {
  const facts: DockGitFacts = {
    isRepo: true,
    branch: 'main',
    upstream: 'origin/main',
    ahead: 1,
    behind: 2,
    truncated: true,
    error: 'partial',
    changed: [
      { path: 'b.ts', index: ' ', worktree: 'M' },
      { path: 'a.ts', index: 'A', worktree: ' ' },
    ],
  }
  type GitProps = Parameters<typeof GitView>[0]
  const baseGit: GitProps = { facts, failure: null, onRefresh: noop, onOpenDiff: noop }
  const view = (over: Partial<GitProps> = {}): string =>
    renderToStaticMarkup(createElement(GitView, Object.assign({}, baseGit, over)))

  it('★ 有变更：分支/上游箭头/变更行 data-state/截断/读不全都说出来', () => {
    const html = view()
    expect(html).toContain('class="gbranch">main')
    expect(html).toContain('origin/main · ↑1 ↓2')
    expect(html).toContain('class="grow" type="button" data-state="changed"')
    expect(html).toContain('class="grow" type="button" data-state="added"')
    expect(html).toContain('class="gstat">已改')
    expect(html).toContain('class="gpath">b.ts')
    expect(html).toContain('变更太多：只列了前 2 条')
    expect(html).toContain('class="ferr">git 读不全：partial')
  })

  it('★ 干净 / 非仓库 / 读失败 / 读取中各有自己的话', () => {
    const clean = view({ facts: { isRepo: true, branch: 'main', changed: [] } })
    expect(clean).toContain(GIT_CLEAN_NOTE)
    const notRepo = view({ facts: { isRepo: false } })
    expect(notRepo).toContain(GIT_NOT_REPO_NOTE)
    expect(notRepo).toContain('不是 git 仓库')
    const failed = view({ facts: null, failure: '读不到 git 状态：boom' })
    expect(failed).toContain('class="gbranch">读不到')
    expect(failed).toContain('class="ferr">读不到 git 状态：boom')
    const loading = view({ facts: null, failure: null })
    expect(loading).toContain('读取中…')
  })

  it('★ 改动页：文件头 + 统计 + 逐行 data-role；空 diff 与失败各有正文', () => {
    const html = renderToStaticMarkup(
      createElement(DiffView, { path: 'a.ts', diff: '+new\n-old\n ctx', failure: null, truncated: false, loading: false }),
    )
    expect(html).toContain('class="dpath" title="a.ts">a.ts')
    expect(html).toContain('class="dstat">+1 −1')
    expect(html).toContain('data-role="add"')
    expect(html).toContain('data-role="del"')
    expect(html).toContain('data-role="context"')

    const empty = renderToStaticMarkup(createElement(DiffView, { path: 'a.ts', diff: '', failure: null, truncated: false, loading: false }))
    expect(empty).toContain('class="dstat">没有差异')
    expect(empty).toContain(DIFF_EMPTY_NOTE)

    const failed = renderToStaticMarkup(
      createElement(DiffView, { path: 'a.ts', diff: '', failure: '读不到：boom', truncated: false, loading: false }),
    )
    expect(failed).toContain('class="dstat"></span>')
    expect(failed).toContain('读不到：boom')
  })
})
