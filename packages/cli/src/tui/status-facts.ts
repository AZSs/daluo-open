/**
 * 状态栏 / `/status` 面板共用的**素材装配**（刀43 起就在 `app.ts` 里；刀64 搬到这里）。
 *
 * 为什么搬：`app.ts` 顶在源码预算红线（800 行）上，而这一段是**纯装配**——从会话里现成的几份读数
 * 拼出一份 `StatusInput`，不碰 React、不碰 IO、不碰渲染。它留下的那一行「`.length` 之外什么都不做」
 * 正是可以独立成模块的判据。搬出来之后 `/allow-dir` 那几条接线才有了地方（同一条纪律：
 * 加能力前先腾地方，而不是把文件顶过红线再登记）。
 *
 * 口径仍旧只有一处：状态栏（`statusLine`）与 `/status` 面板（`statusItems`）读**同一份素材**，
 * 两处各采一份等于给同一个读数留两条口径（刀43 的验收就是这条）。
 */
import type { GitFacts } from '@daluo/core'

import type { StatusInput } from './status-bar.ts'
import type { VimMode } from './vim.ts'

/** 装配素材：每项都是**壳侧已经量到的事实**（量不到就不给字段，不拿 `0` 顶替）。 */
export interface 状态事实 {
  model: string
  /** vim 档（刀24）：只放**当前模式**——状态栏只要那几个字，寄存器/`.` 的记录不是给人看的状态。 */
  vim?: VimMode
  /** 危险模式（刀62）：装配方那份可变状态，调用方**现读**再传（它不是 React state）。 */
  danger: boolean
  plan: string
  busy: boolean
  interrupted: boolean
  /** 上一轮实测的 `promptTokens`（水位分子；没跑过就不给 ⇒ 整段不出现）。 */
  lastPrompt?: number
  /** 配置声明的窗口（水位分母）。 */
  window: number
  tokens: { prompt: number; completion: number }
  lastMs?: number
  git: GitFacts | null
  cost?: { total: number; currency: string }
  /**
   * 后台还在跑的子代理（刀73b）。**不给就是没有**：空数组与不传同义（状态栏那段不出现），
   * 因为「0 个在跑」不该在屏上占一个字（见 `StatusInput.background`）。
   */
  background?: readonly { id: string; label?: string }[]
  /**
   * 消息区滚到哪儿了（刀80）。**不给就是在底部**：吸底是常态，那一格不该常驻。
   * 三个数都是渲染行（口径见 `StatusInput.scroll`）——壳侧现算，别在这里另算一遍。
   */
  scroll?: { top: number; height: number; total: number; 新?: number }
  /**
   * 正在跑的那个工具（刀85）。**不给就是没有 running 工具**——这一格要的是「在跑什么、多久了」，
   * 没有就不该占一个字（它答的是「它卡住了吗」，空闲的会话里这个问题不存在）。
   *
   * ⚠️ 这个字段是**必须显式透传**的：`状态素材` 的返回是一份逐个挑出来的对象，装配方多传的键
   * 会被静默丢掉（刀85 第一版就这么丢了——`...(cond ? { running } : {})` 这种 spread 写法还绕过
   * TypeScript 的多余属性检查，`typecheck` 与单测全绿、屏上什么都没有）。所以下面还有一条
   * 单测专门判「透传」，不靠类型。
   */
  running?: { name: string; ms: number; count: number }
  /** 本轮已跑多久（刀86）：只在忙时给。**同样必须显式透传**（见上面 `running` 那段）。 */
  elapsed?: number
}

export function 状态素材(f: 状态事实): StatusInput {
  // 水位的分母是**配置声明的窗口**（装配方给），分子是上一轮实测的 promptTokens
  const 上下文 = f.lastPrompt !== undefined ? { context: { used: f.lastPrompt, window: f.window } } : {}
  // 分支段只在**真仓库且有分支**时给：`readGitFacts` 把「不是仓库」当正常（`isRepo:false`），
  // 那时给 `⎇ ` 一个空串是把「没有」画成「有但未知」
  const 分支 = f.git !== null && f.git.isRepo && f.git.branch !== undefined
    ? { branch: { name: f.git.branch, changed: f.git.changed.length, detached: f.git.detached === true } }
    : {}
  return {
    model: f.model,
    ...(f.vim !== undefined ? { vim: f.vim } : {}),
    ...(f.danger ? { danger: true } : {}),
    plan: f.plan,
    busy: f.busy,
    interrupted: f.interrupted,
    ...上下文,
    tokens: f.tokens,
    ...(f.lastMs !== undefined ? { lastMs: f.lastMs } : {}),
    ...分支,
    ...(f.cost !== undefined ? { cost: f.cost } : {}),
    ...(f.background !== undefined && f.background.length > 0 ? { background: f.background } : {}),
    ...(f.scroll !== undefined ? { scroll: f.scroll } : {}),
    ...(f.running !== undefined ? { running: f.running } : {}),
    ...(f.elapsed !== undefined ? { elapsed: f.elapsed } : {}),
  }
}
