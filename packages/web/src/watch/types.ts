/**
 * `/watch`（工作区文件变更订阅）的帧形状，**以服务端为唯一真相**
 * （`packages/server/src/server.ts:2424-2507` 的 `/watch` 路由 + `packages/core/src/workspace/watch.ts`
 * 的 `文件变更`；`spec/file-watch.md` 决策 6）。
 *
 * 只有三种 `data:` 帧（第四种是 SSE 注释心跳，EventSource 不会把它交成 message）：
 * - `ready`：水位 / 监听模式，`truncated` 要如实说一声；
 * - `change`：一条变更（`path === ''` = 平台给不出名字，消费方走最保守的那档）；
 * - `gap`：起点滑出保留窗口 / 跨订阅的旧游标 ⇒ **整块重取**，不许当成「只差这几条」。
 */
export interface WatchEvent {
  /** 订阅内单调递增（`id:` 就是它）。 */
  seq: number
  /** 隔离键（本仓用会话名），原样带回。 */
  taskId: string
  /** 相对工作区根的 posix 路径；`''` = 根上有事但平台没给出名字。 */
  path: string
  /** 磁盘上**现在**是这样：`change` = 在（新出现也算）；`unlink` = 不在了。 */
  kind: 'change' | 'unlink'
  at: number
}

export interface WatchReadyFrame {
  kind: 'ready'
  seq: number
  taskId: string
  /** `递归` = 一条 OS 监听盖住整棵树；`逐目录` = 递归不可用时的兜底。 */
  mode: string
  /** 实际挂了几条 OS 监听（逐目录模式下 = 目录数）。 */
  dirs: number
  /** 逐目录模式撞上目录数上限 ⇒ `true`：那部分子树的变更**收不到**。 */
  truncated: boolean
  ignores: readonly string[]
}

export interface WatchChangeFrame {
  kind: 'change'
  event: WatchEvent
}

export interface WatchGapFrame {
  kind: 'gap'
  seq: number
}

export type WatchFrame = WatchReadyFrame | WatchChangeFrame | WatchGapFrame

/** 页面上要「落到视图」的帧：`ready` 由订阅层消费，不下发。 */
export type WatchObservedFrame = WatchChangeFrame | WatchGapFrame

/** 订阅入口（dock 里的各页拿它接变更；身份稳定，可放进 effect 依赖）。 */
export type WatchSubscribe = (listener: (frame: WatchObservedFrame) => void) => () => void
