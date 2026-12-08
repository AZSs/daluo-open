/**
 * 桌面壳的 preload（`spec/web-desktop-shell.md` 决策 4 修订）。
 *
 * 只暴露**一个**最小桥：原生目录选择。没有 `ipcRenderer` 全量、没有 `require`、没有文件系统——
 * `sandbox: true` 下这里也只能用 electron 自己的少数模块。页面侧检测见
 * `packages/web/src/desktopBridge.ts`（形状不对就当作没有桥）。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'

import { 解析拖入路径 } from './file-ops.ts'
import { 是远端参数 } from './remote-mode.ts'

contextBridge.exposeInMainWorld('daluoDesktop', {
  /**
   * 页面自绘标题栏只在 macOS 上画（见 main.ts 的 `自绘标题栏`）：窗口控制区布局随平台不同，
   * 这里把平台如实给页面，不让页面猜。
   */
  平台: process.platform,
  /** 打开一个**独立的新窗口**（另一个项目/另一个会话），与菜单「新窗口」同一条路。 */
  新窗口: (): Promise<boolean> => ipcRenderer.invoke('daluo:new-window') as Promise<boolean>,
  /** 打开系统目录选择器；用户取消返回 `null`。 */
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('daluo:pick-directory') as Promise<string | null>,
  /**
   * **拖进来的文件拿真实路径**（`D-10`）：Electron 32 起 `File.path` 被移除，官方替代是
   * `webUtils.getPathForFile(file)` —— 它只能在渲染进程/preload 里对真 `File` 调用。
   * 合成 `File`（不是真拖拽来的）会得到空串，页面侧据此当"拿不到路径"。
   */
  /**
   * **兜底通道**：Finder 拖进来的 `text/uri-list` 里就是 `file://` URL。
   * 与主通道共用**同一个**解析器（`file-ops.ts`），不另写一份 —— 两份解析器必然漂。
   */
  拖入路径: (uriList: string): string[] => 解析拖入路径(uriList),
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  /**
   * **只读**的「这个窗口连的是远端」标记（`V-09`）：由窗口槽通过
   * `webPreferences.additionalArguments` 注入 `--daluo-remote`，页面据此关掉本机路径入口。
   * 它只是标记，**不携带任何远端地址/凭证**。
   */
  远程: 是远端参数(process.argv),
})
