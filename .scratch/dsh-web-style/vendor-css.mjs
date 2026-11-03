/**
 * 从 dsh 开源 rc.5 源码里**逐字搬运** CSS（只改两类 token：类名加前缀、变量前缀换成本仓的）。
 *
 * 用法（先把参考树抽出来）：
 *   git -C /Users/zhangzhi/Documents/myproject/deepseek-harness \
 *     archive dsh-v0.2.1-rc.5 packages/client | tar -x -C /tmp/dsh-src-rc5
 *   node .scratch/dsh-web-style/vendor-css.mjs
 *
 * 产物：`packages/web/src/dsh-ui/styles/*.css`（提交进仓，供 React 组件 `import`）。
 *
 * **只做机械替换，不改声明**（这是「复刻 UI」的取证纪律：视觉真相 = 声明逐条一致）：
 *   · 类选择器：`.root` → `.dsh-think-root`（模块前缀见 FILES[].prefix，避免全局撞名）；
 *   · 变量：`--dsw-` → `--daluo-`、`--dsh-` → `--daluo-`、`--ds-ease-in-out` → `--daluo-ease-in-out`
 *     （本仓 token 层就是按这个前缀映射的，见 page.css 顶部注释）。
 * 若上游改了声明，重跑本脚本即得到新版本；diff 就是「它改了什么」。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = process.env.DSH_SRC_TREE ?? '/tmp/dsh-src-rc5/packages/client'
const OUT = 'packages/web/src/dsh-ui/styles'

const FILES = [
  {
    src: 'ui-primitives/src/TextShimmer.module.css',
    out: 'text-shimmer.css',
    prefix: 'dsh-shimmer',
    classes: ['root', 'content', 'text', 'decoration', 'sweep', 'highlight'],
  },
  {
    src: 'ui-primitives/src/DisclosureRow.module.css',
    out: 'disclosure-row.css',
    prefix: 'dsh-dr',
    classes: ['root', 'header', 'row', 'leading', 'iconIdle', 'chevronHover', 'title'],
  },
  {
    src: 'ui-chat/src/client/chat/ReasoningRow.module.css',
    out: 'reasoning-row.css',
    prefix: 'dsh-think',
    classes: ['root', 'row', 'leading', 'title', 'separator', 'summary', 'summaryText', 'thinkBody'],
  },
  {
    src: 'ui-chat/src/client/chat/TurnProcessNodeView.module.css',
    out: 'turn-process.css',
    prefix: 'dsh-tp',
    classes: ['root', 'label', 'durationNumber', 'chevron'],
  },
  {
    src: 'ui-chat/src/client/chat/MessageIconActions.module.css',
    out: 'message-actions.css',
    prefix: 'dsh-ma',
    classes: ['actions', 'timeStart', 'timeEnd', 'endInfo', 'action', 'visuallyHidden'],
  },
  {
    src: 'ui-chat/src/client/chat/TurnTailNodeView.module.css',
    out: 'turn-tail.css',
    prefix: 'dsh-tt',
    classes: ['root', 'actions'],
  },
  {
    // dsh 的 markdown 排印表（根类沿用本仓的 `.md`：m 组件根 + 测试都按 `class="md"` 认，
    // 其余辅助类加 dsh-md- 前缀；`:global(.md-table-wide)` / `:global(.md-code-block)` 是
    // renderer 的稳定 hook 名，保持原样）。
    src: 'ui-primitives/src/markdown/MarkdownText.module.css',
    out: 'markdown.css',
    prefix: 'dsh-md',
    classes: [
      'markdown',
      'compact',
      'fileLink',
      'fileMention',
      'image',
      'imageAlt',
      'imageButton',
      'linkIcon',
      'previewName',
      'tableFill',
      'tableScroll',
    ],
  },
  {
    // 工具行（dsh `ui-tool/src/client/tool/components/ToolRow.module.css`）：24px 单行摘要 +
    // 通用 ioCard 详情（本批不用它的终端/文件/图片专属视图，详见 spec 边界）。
    src: 'ui-tool/src/client/tool/components/ToolRow.module.css',
    out: 'tool-row.css',
    prefix: 'dsh-tool',
    classes: [
      'root', 'row', 'leading', 'title', 'sep', 'summary', 'summarySuffix', 'errorSummary',
      'stoppedSummary', 'diffStat', 'diffAdded', 'diffRemoved', 'fileLink', 'bodyWrap',
      'detailsBodyWrap', 'inspectButton', 'terminalBody', 'diffBody', 'readBody', 'imageBody',
      'imageMeta', 'imageExtra', 'searchBody', 'searchRecovery', 'webBody', 'codeBody',
      'bodyScroll', 'ioCard', 'ioSection', 'ioLabel', 'ioText', 'ioDivider', 'visuallyHidden',
    ],
  },
  {
    // composer 统计 pills（dsh `ui-chat/src/client/chat/StatsPills.module.css`）。
    src: 'ui-chat/src/client/chat/StatsPills.module.css',
    out: 'stats-pills.css',
    prefix: 'dsh-stat',
    classes: ['anchor', 'pill', 'label', 'sep'],
  },
  {
    src: 'ui-tool/src/client/tool/components/ExitCodeBadge.module.css',
    out: 'exit-code-badge.css',
    prefix: 'dsh-exit',
    classes: ['badge', 'dot'],
  },
]

function transform(css, { prefix, classes }) {
  let out = css
  // 变量前缀（先做，避免类名替换后误伤）
  out = out.replaceAll('--dsw-', '--daluo-')
  out = out.replaceAll('--dsh-', '--daluo-')
  out = out.replaceAll('--ds-ease-in-out', '--daluo-ease-in-out')
  // 两个 dsh 全局 token（不属于 --dsw-/--dsh- 命名空间）在本仓的等价名：
  out = out.replaceAll('--ds-font-family-code', '--daluo-font-family-code')
  out = out.replaceAll('--ds-transition-duration', '--daluo-transition-duration')
  // CSS Modules 的 `:global(X)` 在普通 CSS 里是非法选择器（整条规则会被浏览器丢掉）——
  // 机械展开成 `X`：`:global(.md-code-block)` → `.md-code-block`（都是简单类选择器，无嵌套括号）。
  out = out.replace(/:global\(([^()]*)\)/g, '$1')
  // `.markdown` 根是本仓既有的 `.md`（m 组件根 + 测试都按 class="md" 认）——其余类加前缀。
  if (classes.includes('markdown')) {
    out = out.replace(/\.markdown(?![\w-])/g, '.md')
  }
  // 类选择器：只替换本模块登记过的类名 token（按 CSS 标识符边界）
  for (const cls of classes) {
    if (cls === 'markdown') continue
    const re = new RegExp(`\\.${cls}(?![\\w-])`, 'g')
    out = out.replace(re, `.${prefix}-${cls}`)
  }
  return out
}

mkdirSync(OUT, { recursive: true })
for (const f of FILES) {
  const css = readFileSync(join(SRC, f.src), 'utf8')
  const banner = `/* 逐字搬运自 dsh @ dsh-v0.2.1-rc.5（MIT）：packages/client/${f.src}\n`
    + `   机械替换：类名 ${f.classes.join('/')} 加 .${f.prefix}- 前缀；--dsw-/--dsh- → --daluo-。\n`
    + `   生成脚本：.scratch/dsh-web-style/vendor-css.mjs（重跑即与上游同步）。 */\n`
  writeFileSync(join(OUT, f.out), banner + transform(css, f))
  console.log('wrote', join(OUT, f.out))
}
