/**
 * 飞书渠道插件（`L-01` 首片）：长连接收消息 → `ChannelInbound` → 大罗 `/chat` → 回复发回飞书。
 *
 * 首片边界（`spec/im-channels.md`）：
 * - **只做文本**；不依赖 @ 判定（`mentions` 的「是否 @ 到我」未取到可靠证据）；
 * - `allowFrom` 白名单（首次引入的访问控制），非白名单**不进会话**并回投原因；
 * - 需要审批的操作 **fail-closed**，并新写一条「需在本机批准」回投；
 * - 长连接走官方 `@larksuiteoapi/node-sdk`（长连接不是公开协议），本仓**唯一外部运行时依赖**。
 */
export { defaultConfigDir, 解析飞书配置, type 飞书id类型, type 飞书配置, type 群触发方式, type 配置解析 } from './config.ts'
export { 转ChannelInbound, 去at标签, type 映射选项, type 转换结果 } from './event.ts'
export { 大罗客户端, 大罗调用错误, type 客户端接口, type 回合结果 } from './daluo-client.ts'
export { 创建飞书发送器, 切片, 单条上限字节, 飞书发送错误, type 发送器, type 发送器选项 } from './sender.ts'
export { apply, PLUGIN_NAME, type 飞书插件宿主, type 飞书插件依赖, type 飞书插件状态 } from './plugin.ts'
export { 失败文案, 审批文案, 飞书桥, 拒绝文案, type 处理结果, type 桥依赖 } from './bridge.ts'
export {
  建长连接,
  官方Sdk依赖,
  接收消息事件,
  type 事件处理,
  type 长连接客户端,
  type 长连接依赖,
} from './long-connection.ts'
export {
  列全部,
  文件绑定存储,
  绑定目录,
  绑定目录名,
  最多会话,
  写一条,
  删一条,
  键文件名,
  读一条,
  解析一条,
} from './bindings.ts'

/** 插件对象（与 `plugin-popo-channel` 同形：宿主按 `apply` 装配）。 */
import { apply as 装配 } from './plugin.ts'
export const plugin = {
  name: 'feishu-channel',
  // cordis 的服务访问必须先 inject（与 plugin-popo-channel 同形）
  inject: ['pluginPage'],
  apply: 装配,
}
export default plugin
