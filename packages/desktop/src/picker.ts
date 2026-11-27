/**
 * 原生目录选择的 IPC 处理（`spec/web-desktop-shell.md` AC-9）。
 *
 * 不 import electron：`显示` 由主进程注入真正的 `dialog.showOpenDialog`，
 * 这样「发送方校验 + 取消/路径映射」都能在单测里配阴性样本（GUI 对话框本身是框架调用，不在这里测）。
 */
import { 可信调用 } from './lifecycle.ts'

export interface 目录选择结果 {
  readonly canceled: boolean
  readonly filePaths: readonly string[]
}

export interface 目录选择依赖 {
  /** 主窗口的 webContents id：只有它顶层文档能发起选择。 */
  readonly 主窗口: { readonly webContentsId: number }
  /** 真的打开系统对话框（主进程注入）。 */
  readonly 显示: () => Promise<目录选择结果>
}

/**
 * 返回绝对路径；取消 / 发送方不可信 / 没有选中项 一律 `null`。
 *
 * **先校验再弹窗**：不可信的调用不该让一个原生模态窗口跳出来。
 */
export async function 处理选择目录(
  事件: { readonly 发送者: number; readonly 文档地址: string; readonly 顶层frame?: boolean },
  依赖: 目录选择依赖,
): Promise<string | null> {
  if (!可信调用(事件, 依赖.主窗口)) return null
  const 结果 = await 依赖.显示()
  return 结果.canceled ? null : (结果.filePaths[0] ?? null)
}
