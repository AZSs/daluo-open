/**
 * 窗口状态记忆（`spec/web-desktop-shell.md` 决策 9，`D-04`）：记住尺寸/位置/最大化，下次原样还原。
 *
 * **为什么要单独成模块并且是纯函数**：这里最容易出的不是「记不住」，而是**记住了一个坏状态**——
 * 外接屏拔掉之后还原到 `x=3200`，窗口就在屏幕外，用户在 macOS 上只能靠「窗口 → 移到屏幕」抢救。
 * 这类 bug 只在「改了显示器布局」时出现，人工测不到。所以把「把状态收敛到某块可见屏」做成
 * 不依赖 Electron 的纯函数，判据直接喂屏幕矩形。
 *
 * 落点：**应用数据目录**（不是 cwd）——cwd 会随每次从哪个目录启动而变，状态就散了。
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface 窗口状态 {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

export interface 屏幕矩形 {
  x: number
  y: number
  width: number
  height: number
}

/** 尺寸下限：再小就剩一条线，macOS 上拖不回来。 */
const 最小宽 = 400
const 最小高 = 300
/** 读不到屏幕时的安全缺省（比任何常见屏都小，保证装得下）。 */
const 缺省 = { width: 1280, height: 800 } as const

/** 状态文件：应用数据目录下的固定名字。 */
export function 窗口状态文件(应用数据目录: string): string {
  return join(应用数据目录, 'window-state.json')
}

const 是有限数 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * 解析持久化的状态。**读不懂就当没有**（返回 `undefined`），不许拿半个状态去摆窗口 ——
 * 半个状态会退化成「宽高都在、位置是 NaN」，Electron 会把它当 (0,0) 或直接不显示。
 */
export function 解析窗口状态(raw: string | undefined): 窗口状态 | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  if (!是有限数(o['x']) || !是有限数(o['y'])) return undefined
  if (!是有限数(o['width']) || !是有限数(o['height'])) return undefined
  // 下限：0 / 负数意味着「窗口缩成一条线」——那是坏状态，不是用户的意图
  if (o['width'] < 最小宽 || o['height'] < 最小高) return undefined
  return { x: o['x'], y: o['y'], width: o['width'], height: o['height'], maximized: o['maximized'] === true }
}

export function 序列化窗口状态(状态: 窗口状态): string {
  return `${JSON.stringify(状态, null, 2)}\n`
}

/**
 * 把状态**收敛到某块可见屏**里。
 *
 * 三条规则，顺序有讲究：
 * 1. 比屏幕还大 ⇒ 收到屏幕大小（否则标题栏在屏幕外，拖不动）；
 * 2. 部分在外 ⇒ **只平移、不缩尺寸**（缩了等于替他改窗口大小）；
 * 3. 完全在外 ⇒ 摆到该屏左上并居中（外接屏拔掉的典型形态）。
 *
 * **一块屏都读不到**（headless / 显示器全拔）⇒ 返回安全缺省，而不是抛异常：
 * 这是「记不住」级别的降级，不该让应用起不来。
 */
export function 收敛到可见屏(状态: 窗口状态, 屏幕们: readonly 屏幕矩形[]): 窗口状态 {
  if (屏幕们.length === 0) return { x: 0, y: 0, ...缺省, maximized: 状态.maximized }
  // 选与窗口重叠最多的那块屏；一个都不重叠就取第一块（macOS 的主屏）
  const 交面积 = (s: 屏幕矩形): number => {
    const 左 = Math.max(状态.x, s.x)
    const 上 = Math.max(状态.y, s.y)
    const 右 = Math.min(状态.x + 状态.width, s.x + s.width)
    const 下 = Math.min(状态.y + 状态.height, s.y + s.height)
    return 右 > 左 && 下 > 上 ? (右 - 左) * (下 - 上) : 0
  }
  let 目标 = 屏幕们[0]!
  let 最大 = 0
  for (const s of 屏幕们) {
    const a = 交面积(s)
    if (a > 最大) { 最大 = a; 目标 = s }
  }
  const width = Math.min(状态.width, 目标.width)
  const height = Math.min(状态.height, 目标.height)
  if (最大 === 0) {
    // 完全在外 ⇒ 居中摆到目标屏
    return {
      x: Math.round(目标.x + (目标.width - width) / 2),
      y: Math.round(目标.y + (目标.height - height) / 2),
      width,
      height,
      maximized: 状态.maximized,
    }
  }
  // 有重叠 ⇒ 只平移，保证整块落在屏内
  const x = Math.min(Math.max(状态.x, 目标.x), 目标.x + 目标.width - width)
  const y = Math.min(Math.max(状态.y, 目标.y), 目标.y + 目标.height - height)
  return { x, y, width, height, maximized: 状态.maximized }
}

/** 读状态（读不到 / 读坏都返回 `undefined`，不抛）。 */
export function 读窗口状态(应用数据目录: string): 窗口状态 | undefined {
  const p = 窗口状态文件(应用数据目录)
  if (!existsSync(p)) return undefined
  try {
    return 解析窗口状态(readFileSync(p, 'utf8'))
  } catch {
    return undefined
  }
}

/** 写状态（**尽力而为**：记不住窗口大小不该打断退出）。 */
export function 写窗口状态(应用数据目录: string, 状态: 窗口状态): void {
  const p = 窗口状态文件(应用数据目录)
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, 序列化窗口状态(状态))
  } catch {
    // 静默：这是体验细节，不是数据
  }
}
