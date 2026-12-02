/**
 * POPO 的**发送面**适配（`spec/channel.md`，`V-05` 首片）：让既有 POPO 通道落在渠道契约上，
 * 契约因此有一个真实现钉住（不是纸上空文）。
 *
 * **只做发送面 + 类型**：`send` 映射到 `PopoApi.sendText`（`receiver` = 平台会话 id，`content` = 文本）。
 * POPO 的 bridge / 命令 / 审批 / 串行 / 状态文件格式本轮**不动**——那些已有判据，迁移只会制造回归面。
 *
 * **跨包依赖是 type-only**（`@daluo/channel` 只 `import type`）：类型擦除后本包运行时依赖面不变
 * （仍只有 `node:` 与包内文件）。`check:module-hygiene` 仍要求把它写进 `dependencies`——类型耦合也是耦合。
 */
import type { ChannelAdapter } from '@daluo/channel'
import type { PopoApi } from './popo-api.ts'

/**
 * `PopoApi` 的**发送子集**：只取 `sendText`。
 *
 * 用子集而不是整类，测试可以传一个只实现 `sendText` 的桩；真装配传 `PopoApi` 实例（结构兼容）。
 */
export type PopoSender = Pick<PopoApi, 'sendText'>

export class PopoChannelAdapter implements ChannelAdapter {
  readonly name = 'popo'
  private readonly api: PopoSender

  constructor(api: PopoSender) {
    this.api = api
  }

  async send(to: { conversationId: string; text: string }): Promise<void> {
    await this.api.sendText({ receiver: to.conversationId, content: to.text })
  }
}
