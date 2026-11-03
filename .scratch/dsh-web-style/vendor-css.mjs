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
]

function transform(css, { prefix, classes }) {
  let out = css
  // 变量前缀（先做，避免类名替换后误伤）
  out = out.replaceAll('--dsw-', '--daluo-')
  out = out.replaceAll('--dsh-', '--daluo-')
  out = out.replaceAll('--ds-ease-in-out', '--daluo-ease-in-out')
  // 类选择器：只替换本模块登记过的类名 token（按 CSS 标识符边界）
  for (const cls of classes) {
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
