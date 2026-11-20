/**
 * 旁路对话（SideChat，P1-73）的纯状态：一条独立于主会话的小对话。
 *
 * **语义**：旁路对话**不写主会话日志**——它首次发送时让服务端建一条**新会话**（独立日志），
 * 创建后立即归档（不在侧栏主列表里碍眼）；主会话与旁路互不污染。
 */
export interface SideMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly at: number
}

/** 追加一条用户消息（纯函数；同一时刻的重复文本不去重——用户就是可以问两遍）。 */
export function 追加用户(list: readonly SideMessage[], text: string, now: number = Date.now()): SideMessage[] {
  const 文 = text.trim()
  if (文 === '') return [...list]
  return [...list, { role: 'user', text: 文, at: now }]
}

/** 追加一条助手消息（回复正文为空时给一句如实占位，不假装说了话）。 */
export function 追加助手(list: readonly SideMessage[], reply: string | undefined, now: number = Date.now()): SideMessage[] {
  const 文 = (reply ?? '').trim()
  return [...list, { role: 'assistant', text: 文 === '' ? '（模型没有返回正文）' : 文, at: now }]
}

/** 面板标题：带上主会话标题，避免两个旁路面板混淆（过长截断）。 */
export function 旁路标题(mainTitle: string | undefined, max = 18): string {
  const 名 = (mainTitle ?? '').trim()
  if (名 === '') return '旁路对话'
  return 名.length > max ? `旁路 · ${名.slice(0, max)}…` : `旁路 · ${名}`
}
