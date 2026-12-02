/**
 * 飞书 → 大罗的桥（`L-01` 首片）：白名单 → `/chat` 跑一轮 → 回复回投。
 *
 * 三条纪律：
 * 1. **非白名单不进会话**（连绑定都不建）：拒掉并回投原因，不许静默。
 * 2. **审批 fail-closed 要回投**：服务端把「无通道被拒」的次数放在 `deniedWithoutChannel`，
 *    这里据此发一条「需在本机批准」——否则群里只看到模型说「请批准」，分不清是真的被拒了还是它在说教。
 * 3. **失败也要回投**：连不上/非 2xx 一律把原因发回群，不吞（用户会以为是模型没回）。
 */
import { DedupeWindow, SerialQueues, chatKeyOf, type BindingStore, type ChannelAdapter, type ChannelInbound } from '@daluo/channel'

import type { 飞书配置 } from './config.ts'
import type { 客户端接口 } from './daluo-client.ts'

export type 处理结果 =
  | { readonly kind: '已回复'; readonly reply: string; readonly 审批未达: number }
  | { readonly kind: '已拒绝'; readonly 原因: '不在白名单' }
  | { readonly kind: '已忽略重复' }

export interface 桥依赖 {
  readonly 配置: 飞书配置
  readonly 客户端: 客户端接口
  readonly 适配器: Pick<ChannelAdapter, 'send'>
  readonly 绑定: BindingStore
  readonly 现在?: () => number
  readonly 日志?: (line: string) => void
}

/** 群里看到这些文案——写给用户，不是给日志。 */
/**
 * 白名单拒绝文案。**不回显 senderId**：群里贴出谁的 id 既没必要也可被用来刷屏；
 * 具体是谁被拒只进日志。
 */
export const 拒绝文案 = (): string =>
  '⛔ 你不在本机器人的白名单里，不能触发它。管理员在飞书渠道配置的 allowFrom 里加人。'

export const 审批文案 = (次数: number): string =>
  `⚠ 这一轮有 ${String(次数)} 次操作需要在本机批准（IM 渠道没有审批按钮，已按拒绝收尾）。请在本机的大罗里重跑并确认。`

export const 失败文案 = (原因: string): string => `大罗出错了：${原因}`

export class 飞书桥 {
  private readonly 依赖: 桥依赖
  private readonly 现在: () => number
  /**
   * **按会话串行**：同一个群的两条消息若并发进桥，两次都读到「没有绑定」⇒ 各 `/chat` 一次
   * ⇒ 建出两个会话并互相覆盖绑定。队列把同一 `chatKey` 的处理排成一条线，
   * 第二条一定看到第一条写下的 `logFile`。（服务端一轮只能跑一个，并发也只会撞 409 busy。）
   */
  private readonly 队列 = new SerialQueues()
  /** 飞书会重推同一 `event_id`；没 id 的消息不去重（契约语义：平台不给就不假装幂等）。 */
  private readonly 去重 = new DedupeWindow(512)

  constructor(依赖: 桥依赖) {
    this.依赖 = 依赖
    this.现在 = 依赖.现在 ?? Date.now
  }

  /** 处理一条入站。返回结果供调用方记日志（不回投的内容都在这里体现）。 */
 处理(inbound: ChannelInbound, 去重键: string | undefined = inbound.messageId): Promise<处理结果> {
    // 重推先去重（在入队之前：重推没必要排在一轮 10 分钟对话后面）。
    // 键优先用**事件 id**（飞书重推沿用同一 event_id），没有才回落到消息 id。
    if (this.去重.seen(去重键)) return Promise.resolve({ kind: '已忽略重复' })
    const chatKey = chatKeyOf(inbound.conversationType, inbound.conversationId)
    return this.队列.run(chatKey, () => this.处理一条(inbound, chatKey))
  }

  private async 处理一条(inbound: ChannelInbound, chatKey: string): Promise<处理结果> {
    const { 配置, 客户端, 适配器, 绑定 } = this.依赖
    const 会话id = inbound.conversationId

    if (!配置.allowFrom.includes(inbound.senderId)) {
      this.依赖.日志?.(`飞书桥：拒绝非白名单成员 ${inbound.senderId}（chat=${inbound.conversationId}）`)
      await 适配器.send({ conversationId: 会话id, text: 拒绝文案() })
      return { kind: '已拒绝', 原因: '不在白名单' }
    }

    const 已有 = await 绑定.get(chatKey)
    let 结果
    try {
      结果 = await 客户端.跑一轮(inbound.text, 已有?.sessionFile)
    } catch (error) {
      const 原因 = error instanceof Error ? error.message : String(error)
      this.依赖.日志?.(`飞书桥：/chat 失败——${原因}`)
      await 适配器.send({ conversationId: 会话id, text: 失败文案(原因) })
      throw error
    }

    // 绑定先落盘再回投：回复发出去之后进程挂掉，下一轮仍能续上同一个会话。
    // 落盘失败**不能吞**：续跑键丢了意味着用户没说出的话被判成"没问"——回投失败文案并上抛。
    try {
      await 绑定.put(chatKey, { sessionFile: 结果.logFile, lastUsedAt: new Date(this.现在()).toISOString() })
    } catch (error) {
      const 原因 = `绑定落盘失败（${error instanceof Error ? error.message : String(error)}）——这一轮不会续跑`
      this.依赖.日志?.(`飞书桥：${原因}`)
      await 适配器.send({ conversationId: 会话id, text: 失败文案(原因) }).catch(() => undefined)
      throw error
    }

    if (结果.deniedWithoutChannel > 0) {
      await 适配器.send({ conversationId: 会话id, text: 审批文案(结果.deniedWithoutChannel) }).catch((error: unknown) => {
        this.依赖.日志?.(`飞书桥：审批提示发送失败——${error instanceof Error ? error.message : String(error)}`)
      })
    }
    const 回投 = async (text: string): Promise<void> => {
      try {
        await 适配器.send({ conversationId: 会话id, text })
      } catch (error) {
        // 投递失败时没有第二条路可走（回投本身也发不出去）：记日志并上抛，别当成"已回复"
        const 原因 = error instanceof Error ? error.message : String(error)
        this.依赖.日志?.(`飞书桥：回复发送失败——${原因}`)
        throw error
      }
    }
    if (结果.reply.trim() === '') {
      await 回投(
        结果.interrupted ? '（这一轮被中断了，没有文本回复）' : '（这一轮没有文本回复：只调了工具）',
      )
      return { kind: '已回复', reply: '', 审批未达: 结果.deniedWithoutChannel }
    }
    await 回投(结果.reply)
    return { kind: '已回复', reply: 结果.reply, 审批未达: 结果.deniedWithoutChannel }
  }
}
