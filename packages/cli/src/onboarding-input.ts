/**
 * **引导输入的当场校验**（`D-20`，来自用户真机踩到的一次）。
 *
 * ## 真实现场
 *
 * 用户在 `daluo config` 里把 **API Key 粘进了「API 地址」那一栏**（两行都是 `sk-…`），引导**照单全收并保存**，
 * 直到 `daluo serve` 才炸一句「配置有误：非法值 DALUO_LLM_BASE_URL」。
 *
 * 那一句错得没错（`DALUO_LLM_BASE_URL` 确实要求是 URL），但**报错的位置错了两步**：
 * ① 输入当场就该拒（用户还在那个问题前面，一眼能看出自己粘错栏）；
 * ② 等 serve 才炸，用户会以为是"配置坏了"，而不是"我填错了一个字段"。
 *
 * ## 为什么单独成模块
 *
 * 引导是交互式的（要起 readline），而**判据不该起终端**。校验规则抽成纯函数，
 * 判据直接喂「用户会真的粘进来的那些垃圾」。
 */
import { z } from 'zod'

import { 是回环地址 } from '@daluo/core/internal'

export type 引导字段 = 'baseUrl' | 'apiKey' | 'model'

/** 三个字段与 `llm/env.ts` 的 zod 口径**同源**（同一份规则，不许两处各写一套）。 */
const 规则 = {
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  model: z.string().min(1),
} as const

/**
 * 校验一个输入值。返回 `ok` 或一句**能照着改**的话。
 *
 * 两个"粘错栏"的典型形态单独给话（这是真实现场）：
 * - API 地址里出现 `sk-` 开头 ⇒ 明确说「这看起来是 API Key」；
 * - API Key 里出现 `http://`/`https://` ⇒ 明确说「这看起来是地址」。
 */
export function 校验引导输入(
  字段: 引导字段,
  值: string,
  /** 同一份向导里已填的地址（`apiKey` 是否可空要按它判定：本机回环端点可以没有 key）。 */
  上下文: { baseUrl?: string } = {},
): { ok: true } | { ok: false; 原因: string } {
  const 值去空 = 值.trim()
  if (字段 === 'baseUrl') {
    if (值去空 === '') return { ok: false, 原因: '地址不能为空' }
    if (/^sk-/u.test(值去空)) {
      return { ok: false, 原因: '这看起来是 **API Key**，不是地址 —— 地址应是 https://api.deepseek.com/v1 这种；Key 填在下一行' }
    }
    if (!/^https?:\/\//iu.test(值去空)) {
      return { ok: false, 原因: '地址必须以 http:// 或 https:// 开头（例如 https://api.deepseek.com/v1）' }
    }
    if (!规则.baseUrl.safeParse(值去空).success) return { ok: false, 原因: `这不是一个合法 URL：${值去空}` }
    return { ok: true }
  }
  if (值去空 === '') {
    if (字段 !== 'apiKey') return { ok: false, 原因: '模型名不能为空' }
    // `V-03`：本机 endpoint（Ollama 等）可不填 key；其它地址仍必填。
    const 地址 = (上下文.baseUrl ?? '').trim()
    if (地址 !== '' && 是回环地址(地址)) return { ok: true }
    return { ok: false, 原因: 'API Key 不能为空（只有本机 endpoint 如 Ollama 可留空）' }
  }
  if (字段 === 'apiKey' && /^https?:\/\//iu.test(值去空)) {
    return { ok: false, 原因: '这看起来是**地址**，不是 API Key —— 地址填在上一行' }
  }
  return { ok: true }
}
