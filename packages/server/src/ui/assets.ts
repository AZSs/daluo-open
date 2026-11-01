/**
 * 页面两段**真资源文件**的读取口（`page.css` / `page.js`）——2026-09-21。
 *
 * **为什么不再是模板字面量**：这两段此前装在 TS 模板字面量里（`UI_CSS` / `UI_JS`），而模板体里
 * 每一个反引号都得写成 `` \` ``、每一个 `${` 都得写成 `\${`——切分前那一份是 **67 处**
 * （CSS 13 + 页面 JS 54，另有 4 处 `\${`）。少转义一个的后果是模板当场提前闭合（轻则 tsc 在几百行外
 * 报语法错，仓里为此栽过 9 次），于是专门养了一道闸（`check:templates`）来看住它。
 * 改成真文件之后：反引号就是反引号、`${` 就是 `${`，**书写税与它的那半道闸一起消失**。
 *
 * 红线的状态（spec/web-ui.md 决策 1）：**页面**那三条一个都没动——单文件（一个页面文档）、
 * 零构建（页面自己没有工具链）、零外部请求（CSP `script-src 'self'`，不引 CDN）。变的只是
 * 「服务端怎么把这段文本拿出来」：从模板字面量改成读文件。`spec/web-static.md` 早就记过
 * 「`ui.ts` 已 8000+ 行单文件，基座自己的 UI 也迟早构建化」。
 *
 * **代价如实记（新增的失效面）**：文本改成运行时读盘 ⇒ 分发物不再只有 `dist/run.js` 一个文件，
 * `dist/page.{css,js}` 得跟着走。三道闸兜它——①读不到时**报清缺哪个、以及最可能的原因**
 * （绝不允许退化成空白页）；②`scripts/build.ts` 拷完断言与源逐字节相同；③`verify-install` 断言
 * tarball 里真有这两个文件。
 *
 * **路径基准（踩过一次，写清楚）**：资源就是**与本模块同目录**（源码里 = `packages/server/src/ui/`，
 * 产物里 = `packages/cli/dist/`）。**不能写成 `./ui/…`**：esbuild 打包会把目录结构**拍平**，
 * bundled 之后 `import.meta.url` 是 `dist/run.js`，「同目录」= `dist/`。所以 `scripts/build.ts`
 * 是把两个文件**平铺**拷到 `dist/`（与 `run.js` 同级），而不是拷进 `dist/ui/`。
 * 这条不变式破了的症状是启动就报「页面资源读不到」（写这段时真踩到：当时拷进了 `dist/ui/`，
 * 真起一次 serve 当场报错——那条 fail-loud 就是为这种时刻写的）。
 */
import { readFileSync } from 'node:fs'

import { BRAND_MARK_BOX, BRAND_MARK_PATH } from '../brand.ts'

/** 品牌记号的两处占位符（`page.js` 里唯一需要注入的东西；真值来自 `brand.ts`，单一来源）。 */
export const BRAND_MARK_BOX_PLACEHOLDER = '__DALUO_BRAND_MARK_BOX__'
export const BRAND_MARK_PATH_PLACEHOLDER = '__DALUO_BRAND_MARK_PATH__'

/** 读一个资源。缺了就**说清缺哪个 + 最可能的原因**（失败不许静默）。
 *
 * 行尾归一化（2026-11-01）：Windows 上 `core.autocrlf=true` 的检出是 CRLF，而判据里的片段按 LF 写。
 * 归一化**不改文件本身**（`scripts/build.ts` 的逐字节断言比的是拷贝后的文件），只改内存里的文本；
 * 服务端发出去的就是归一化后的文本，`expect(js).toBe(UI_JS)` 仍两侧同源。
 */
function readAsset(name: string): string {
  const url = new URL(`./${name}`, import.meta.url)
  try {
    return readFileSync(url, 'utf8').replace(/\r\n/g, '\n')
  } catch (error) {
    throw new Error(
      `页面资源读不到：${url.pathname}（${(error as Error).message}）。`
      + '分发形态下这通常意味着 dist/ui/ 没跟着产物走 —— 跑一次 `npm run build`。',
    )
  }
}

/** 页面样式（`page.css` 逐字）。 */
export const UI_CSS = readAsset('page.css')

/** 页面脚本（`page.js` 逐字；两处品牌记号占位符在这里换成真值，产物与占位符都受判据钉住）。 */
export const UI_JS = readAsset('page.js')
  .replace(BRAND_MARK_BOX_PLACEHOLDER, String(BRAND_MARK_BOX))
  .replace(BRAND_MARK_PATH_PLACEHOLDER, BRAND_MARK_PATH)
