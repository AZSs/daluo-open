/**
 * 飞书渠道插件入口（`L-01` 首片）。
 *
 * 只做装配：读配置 → 建发送器/客户端/绑定 → 把长连接事件交给桥。所有重活都有各自的模块与判据，
 * 这里**不重复实现**任何一条纪律（重连、去重、串行、审批口径都在下面那几层）。
 *
 * 依赖全部可注入（`飞书插件依赖`）：测试不碰网络、不碰真飞书、不碰 SDK。
 */
import type { BindingStore, ChannelBinding } from '@daluo/channel'

import { defaultConfigDir, 解析飞书配置, type 飞书配置 } from './config.ts'
import { 文件绑定存储 } from './bindings.ts'
import { 飞书桥 } from './bridge.ts'
import { 大罗客户端, type 客户端接口 } from './daluo-client.ts'
import { 转ChannelInbound } from './event.ts'
import { 建长连接, 官方Sdk依赖, type 长连接回调, type 长连接依赖 } from './long-connection.ts'
import { 创建飞书发送器, type 发送器 } from './sender.ts'

export const PLUGIN_NAME = 'feishu-channel'

export interface 飞书插件宿主 {
  readonly logger?: {
    info?(line: string): void
    warn?(line: string): void
    debug?(line: string): void
  }
  /** 状态页接缝（可选：没有就只是少一页状态）。 */
  readonly pluginPage?: {
    json(entry: { id: string; name: string; get: () => unknown }): () => void
  }
}

export interface 飞书插件依赖 {
  readonly 发送器?: 发送器
  readonly 长连接?: 长连接依赖
  /** 长连接工厂（默认 `官方Sdk依赖`；测试用它注入 onReady/onError 的触发点）。 */
  readonly sdk?: (回调: 长连接回调) => 长连接依赖
  readonly 客户端?: 客户端接口
  readonly 绑定?: BindingStore
  readonly 配置目录?: string
  readonly 现在?: () => number
}

/** 连接态：`start()` 只代表"已发起"，**连上与否**必须单独报（否则状态页永远"已启用"）。 */
export type 飞书连接态 = '未启动' | '连接中' | '就绪' | '错误'

export interface 飞书插件状态 {
  readonly 通道: 'feishu'
  /** 展示名（页面标题用；URL 段名在注册处另给）。 */
  readonly 名称?: string
  readonly 已启用: boolean
  readonly 连接态: 飞书连接态
  readonly 最后错误?: string
  readonly appId: string
  readonly 白名单人数: number
  readonly 群触发: 飞书配置['groupTrigger']
  /** 绑定快照的读取态：首屏还没读完时是「读取中」，失败时「失败」+ 原因（不许静默当空）。 */
  readonly 绑定读取态: '未读取' | '读取中' | '就绪' | '失败'
  readonly 绑定读取错误?: string
  readonly 绑定: Readonly<Record<string, ChannelBinding>>
  /** 事件计数：静默丢弃是事故，不是"没发生"（2026-11-30 真机：post 消息被忽略后用户只觉得"发了没回复"）。 */
  readonly 计数: { readonly 收到: number; readonly 忽略: number; readonly 失败: number; readonly 回复: number; readonly 重复: number }
  /** 配置错误（坏配置不再炸整机装配，而是**在这里可见**）。 */
  readonly 配置错误?: string
}

/**
 * 装配。坏配置**直接抛**（fail loud）：通道没配好就不该"看起来在跑"。
 * 返回 dispose（关连接、注销状态页），幂等。
 */
export function apply(ctx: 飞书插件宿主, rawConfig: unknown = {}, 依赖: 飞书插件依赖 = {}): () => void {
  const 解析 = 解析飞书配置(rawConfig)
  const 日志 = (line: string): void => {
    ctx.logger?.info?.(`[feishu] ${line}`)
  }

  /**
   * **坏配置不炸整机**（`adv-feishu-r3` P1-1）：插件加载器是「任一失败 ⇒ 抛 PluginLoadError」，
   * 装配层不吞 ⇒ 一个 IM 渠道写错 appId 会让所有 `/chat` 与 CLI 启动失败。用户预期是「这个渠道没起来」。
   * 所以这里降级为：**状态页可见的配置错误 + no-op dispose**（不建连、不收消息）。
   */
  if ('错误' in 解析) {
    const 错误 = 解析.错误
    ctx.logger?.warn?.(`[feishu] 配置不合法，通道未启动：${错误}`)
    const 注销 = ctx.pluginPage?.json({
      id: PLUGIN_NAME,
      // `name` 是 URL 段名（`GET /plugin-data/<id>/<name>`），不是展示名
      name: 'status.json',
      get: (): 飞书插件状态 => ({
        通道: 'feishu',
        已启用: false,
        连接态: '未启动',
        配置错误: 错误,
        appId: '',
        白名单人数: 0,
        群触发: 'prefix',
        绑定读取态: '未读取',
        绑定: {},
        计数: { 收到: 0, 忽略: 0, 失败: 0, 回复: 0, 重复: 0 },
      }),
    })
    return () => {
      注销?.()
    }
  }
  const 配置 = 解析.配置
  if (!配置.enabled) {
    // 关掉的通道也要在状态页出现（否则"没这个插件"与"关掉了"分不清）
    const 注销 = ctx.pluginPage?.json({
      id: PLUGIN_NAME,
      // `name` 是 URL 段名（`GET /plugin-data/<id>/<name>`），不是展示名
      name: 'status.json',
      get: (): 飞书插件状态 => ({
        通道: 'feishu',
        已启用: false,
        连接态: '未启动',
        appId: 配置.appId,
        白名单人数: 配置.allowFrom.length,
        群触发: 配置.groupTrigger,
        绑定读取态: '未读取',
        绑定: {},
        计数: { 收到: 0, 忽略: 0, 失败: 0, 回复: 0, 重复: 0 },
      }),
    })
    日志('通道已关闭（enabled:false），不建连接')
    return () => {
      注销?.()
    }
  }

  const 绑定 = 依赖.绑定 ?? 文件绑定存储.打开(依赖.配置目录 ?? defaultConfigDir())
  const 发送器 = 依赖.发送器 ?? 创建飞书发送器({ appId: 配置.appId, appSecret: 配置.appSecret })
  const 客户端 =
    依赖.客户端 ??
    new 大罗客户端({ baseUrl: 配置.daluoBaseUrl, token: 配置.daluoToken, noApprovalChannel: true })
  const 桥 = new 飞书桥({
    配置,
    客户端,
    适配器: 发送器,
    绑定,
    日志: (line) => {
      ctx.logger?.warn?.(`[feishu] ${line}`)
    },
    ...(依赖.现在 === undefined ? {} : { 现在: 依赖.现在 }),
  })

  // 状态页：绑定目录可能很大，页面 get 是同步的 ⇒ 维护一份"最近一次看到的快照"，
  // 并把**读取态**一起报出去（首屏为空与"读取失败"不能让用户分不清）
  let 绑定快照: Readonly<Record<string, ChannelBinding>> = {}
  let 绑定读取态: '未读取' | '读取中' | '就绪' | '失败' = '读取中'
  const 计数 = { 收到: 0, 忽略: 0, 失败: 0, 回复: 0, 重复: 0 }
  let 绑定读取错误: string | undefined
  const 刷新快照 = (): void => {
    const 带全部 = 绑定 as BindingStore & { 全部?(): Promise<Record<string, ChannelBinding>> }
    带全部.全部?.().then(
      (全部) => {
        绑定快照 = 全部
        绑定读取态 = '就绪'
        绑定读取错误 = undefined
      },
      (error: unknown) => {
        绑定读取态 = '失败'
        绑定读取错误 = error instanceof Error ? error.message : String(error)
      },
    )
  }
  if ((绑定 as BindingStore & { 全部?: unknown }).全部 === undefined) {
    绑定读取态 = '失败'
    绑定读取错误 = '绑定存储没有枚举能力（状态页无法列出会话）'
  } else {
    刷新快照()
  }

  const 处理 = (data: unknown): void => {
    计数.收到++
    const 转换 = 转ChannelInbound(data, {
      allowFromIdType: 配置.allowFromIdType,
      groupTrigger: 配置.groupTrigger,
      triggerPrefix: 配置.triggerPrefix,
      botOpenId: 配置.botOpenId,
    })
    if (转换.inbound === undefined) {
      // 忽略原因必须落日志：静默丢事件等于"消息石沉大海"
      计数.忽略++
      ctx.logger?.warn?.(`[feishu] 忽略事件：${转换.忽略原因 ?? '未说明'}`)
      return
    }
    void 桥
      .处理(转换.inbound, 转换.eventId ?? 转换.inbound.messageId)
      .then((结果) => {
        // **穷尽结果 kind**：resolve ≠ 成功回复。重复单独计；白名单拒绝记忽略；只有已回复才算回复。
        switch (结果.kind) {
          case '已回复':
            计数.回复++
            刷新快照()
            break
          case '已拒绝':
            计数.忽略++
            break
          case '已忽略重复':
            计数.重复++
            break
          default: {
            const 不可能: never = 结果
            void 不可能
          }
        }
      })
      .catch((error: unknown) => {
        计数.失败++
        ctx.logger?.warn?.(`[feishu] 处理失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  let 连接态: 飞书连接态 = '连接中'
  let 最后错误: string | undefined
  const 连接 = 建长连接(
    依赖.长连接 ??
      (依赖.sdk ?? 官方Sdk依赖)({
        onReady: () => {
          连接态 = '就绪'
          最后错误 = undefined
          日志('长连接已就绪')
        },
        onError: (error) => {
          连接态 = '错误'
          最后错误 = error.message
          ctx.logger?.warn?.(`[feishu] 长连接错误：${error.message}`)
        },
      }),
    配置,
    处理,
    {
      onError: (error) => {
        连接态 = '错误'
        最后错误 = error.message
        ctx.logger?.warn?.(`[feishu] ${error.message}`)
      },
    },
  )
  连接.start()
  日志(`通道已启动（appId=${配置.appId}，白名单 ${String(配置.allowFrom.length)} 人，群触发=${配置.groupTrigger}）`)

  const 注销页面 = ctx.pluginPage?.json({
    id: PLUGIN_NAME,
    name: 'status.json',
    get: (): 飞书插件状态 => ({
      通道: 'feishu',
      名称: '飞书渠道',
      已启用: true,
      连接态,
      ...(最后错误 === undefined ? {} : { 最后错误 }),
      appId: 配置.appId,
      白名单人数: 配置.allowFrom.length,
      群触发: 配置.groupTrigger,
      绑定读取态,
      ...(绑定读取错误 === undefined ? {} : { 绑定读取错误 }),
      绑定: 绑定快照,
      计数: { ...计数 },
    }),
  })

  let 已释放 = false
  return () => {
    if (已释放) return
    已释放 = true
    连接.close()
    注销页面?.()
    日志('通道已停止')
  }
}
