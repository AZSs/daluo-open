/**
 * **隔离子进程协议**（spec/mods-isolation.md 阶段 1）：stdin/stdout 各一行 JSON。
 *
 * 子进程里跑现有的 loader + sandbox（vm 仍在子进程内）；父进程只持**渲染态镜像**
 * （树/面板/状态行/命令面 + 版本），surface 照旧订阅父进程的 store。
 */
import type { ModPromptRequest } from '../store.ts'
import type { ModTreeNode } from '../tree.ts'

export interface 隔离帧 {
  readonly 装上: readonly string[]
  readonly 坏掉: readonly { 文件: string; 原因: string }[]
  readonly 快照: readonly string[]
  readonly 树s: readonly (readonly [string, ModTreeNode])[]
  readonly 面板s: readonly (readonly [string, ModTreeNode])[]
  readonly 状态s: readonly { id: string; 文本: string }[]
  readonly 命令s: readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]
  readonly 提示s: readonly { id: string; text: string; expires: number }[]
  readonly 打开s: readonly { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[]
  readonly prompt请求s: readonly ModPromptRequest[]
}

export type 父到子 =
  | { readonly id: number; readonly op: '事件'; readonly 名: string; readonly kind: 'press' | 'submit' | 'select'; readonly key: string; readonly value?: unknown }
  | { readonly id: number; readonly op: '运行命令'; readonly modId: string; readonly name: string; readonly args?: string }
  | { readonly id: number; readonly op: '钩子'; readonly 名: string; readonly payload?: unknown }
  | { readonly id: number; readonly op: '取走prompt请求'; readonly seq?: number }
  | { readonly id: number; readonly op: '关闭' }

export type 子到父 =
  | { readonly type: 'ready'; readonly frame: 隔离帧 }
  | { readonly type: 'frame'; readonly frame: 隔离帧 }
  | { readonly id: number; readonly ok: true; readonly result?: unknown; readonly 未支持提示词?: boolean; readonly frame: 隔离帧 }
  | { readonly id: number; readonly ok: false; readonly error: string }
  | { readonly type: 'noun'; readonly 发件: string; readonly 名: string; readonly payload: unknown }
  | { readonly type: 'fatal'; readonly error: string }
