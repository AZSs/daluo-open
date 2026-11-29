/**
 * 直跑注册流程的**退出码判据**（spec/workflow.md 演进「流程注册表」）：node 失败是编排的**结果**
 * 而非异常（工具照常返回汇总），脚本靠退出码分支 ⇒ 从**日志真相**机械判。
 *
 * S11/D3 起 `unverified`（取不到证据）也是「未完成」——不能因为它不是 `failed` 就退出 0。
 */
import type { SessionEvent } from '@daluo/core'

/** 最后一条 `workflow/end` 里未完成（failed / unverified）的 node id。 */
export function 直跑失败节点(events: readonly SessionEvent[]): string[] {
  const 末 = [...events].reverse().find((e) => e.type === 'workflow/end')
  if (末 === undefined || 末.type !== 'workflow/end') return []
  return 末.results.filter((r) => r.status === 'failed' || r.status === 'unverified').map((r) => r.nodeId)
}
