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
  scroll?: { top: number; height: number; total: number }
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
  }
}
