/**
 * 桌面产物的目录解析（`spec/web-desktop-shell.md` AC-7）。
 *
 * 源码态与打包态的前端产物位置不同：源码态是 `packages/web/dist`（与 `daluo web` 同一份），
 * 打包态是 `Contents/Resources/app/ui-web/`——也就是主进程 `__dirname` 旁边。
 * **解析成纯函数**，判据不必真打包。
 */
import { join } from 'node:path'

export interface 前端产物目录输入 {
  /** `app.isPackaged`。 */
  打包态: boolean
  /** 主进程所在目录：源码态是 `packages/desktop/dist`，打包态是 `…/Resources/app`。 */
  应用目录: string
  /** 源码态的仓库根。 */
  仓库根: string
}

export function webUiDir(input: 前端产物目录输入): string {
  return input.打包态
    ? join(input.应用目录, 'ui-web')
    : join(input.仓库根, 'packages', 'web', 'dist')
}

/** 壳自己的资源（都在主进程同目录：dev 是 dist/，打包是 Contents/Resources/app/）。 */
export interface 壳资源路径 {
  readonly 预加载: string
  readonly 启动页: string
  readonly 图标Icns: string
  readonly 图标Png: string
  /** macOS 菜单栏模板图（透明单色 + `@2x` 同名兄弟文件）。 */
  readonly 托盘模板Png: string
}

export function 壳资源(应用目录: string): 壳资源路径 {
  return {
    预加载: join(应用目录, 'preload.cjs'),
    启动页: join(应用目录, 'splash.html'),
    图标Icns: join(应用目录, 'icon.icns'),
    图标Png: join(应用目录, 'icon.png'),
    托盘模板Png: join(应用目录, 'trayTemplate.png'),
  }
}
