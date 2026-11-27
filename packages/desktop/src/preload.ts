/**
 * 桌面壳的 preload（`spec/web-desktop-shell.md` 决策 4 修订）。
 *
 * 只暴露**一个**最小桥：原生目录选择。没有 `ipcRenderer` 全量、没有 `require`、没有文件系统——
 * `sandbox: true` 下这里也只能用 electron 自己的少数模块。页面侧检测见
 * `packages/web/src/desktopBridge.ts`（形状不对就当作没有桥）。
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('daluoDesktop', {
  /** 打开系统目录选择器；用户取消返回 `null`。 */
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('daluo:pick-directory') as Promise<string | null>,
})
