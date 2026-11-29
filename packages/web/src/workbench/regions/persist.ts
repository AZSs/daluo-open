/**
 * 工作台布局持久化：**单文档**，不做旧键兼容。
 *
 * **设计参考**：载荷形状与失败语义照 `the-snowpear/omp-studio` v0.2.12 的
 * `apps/renderer/src/dock/store.ts` 写（照设计写，未复制源码），按一期范围裁剪：
 * 删除 scope 分桶 / 草稿继承 / 预置 / 撤销栈 / 旧键迁移。
 *
 * 为什么不做迁移：用户 2026-11-29 拍板「桌面 UI 可破坏性变更、目前还没人使用」
 * （`spec/web-workbench-regions.md` 决策 1）。旧的 `daluo.dock.*` 键直接不管。
 *
 * 为什么布局不进事件日志：布局是 UI 偏好，能从本地偏好重建，按 `CLAUDE.md` 原则 1 的豁免
 * 归类为可丢弃派生态，不参与 fold / snapshot / compaction（同 spec 决策 5）。
 */

import { 缺省布局, 规范化 } from './model.ts'
import type { 布局 } from './types.ts'

/** 存储键：带版本后缀，将来换形状就换键，不做原地猜测。 */
export const 布局键 = 'daluo.workbench.regions.v1'

/** 最小 Storage 形状（与 `dock.ts` 的 `StorageLike` 同款：测试注入假对象，浏览器里就是 localStorage）。 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const 浏览器storage = (): StorageLike | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * 读布局：没存过、坏 JSON、storage 不可用——一律回缺省布局，**不抛**（AC-12 后半）；
 * 版本不对由 `规范化` 整包丢弃（AC-9）。
 */
export function 读取布局(storage: StorageLike | null = 浏览器storage()): 布局 {
  if (!storage) return 缺省布局()
  try {
    const 原文 = storage.getItem(布局键)
    if (!原文) return 缺省布局()
    return 规范化(JSON.parse(原文) as unknown)
  } catch {
    return 缺省布局()
  }
}

/** 写布局：写失败只返回 false，本会话退回内存态，**不抛**（AC-12）。 */
export function 保存布局(布局: 布局, storage: StorageLike | null = 浏览器storage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(布局键, JSON.stringify(布局))
    return true
  } catch {
    return false
  }
}

/** 清空（"恢复默认布局"用）。 */
export function 清除布局(storage: StorageLike | null = 浏览器storage()): boolean {
  if (!storage) return false
  try {
    storage.removeItem(布局键)
    return true
  } catch {
    return false
  }
}
