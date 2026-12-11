import { describe, expect, it } from 'vitest'

import { webUiDir, 壳资源 } from '../src/paths.ts'

/**
 * 前端产物目录（`spec/web-desktop-shell.md` AC-7）：源码态与打包态两档，
 * 写错了的症状是「窗口起来但页面 404/空白」——所以按纯函数钉住。
 */
describe('桌面产物：前端目录解析', () => {
  it('[AC-7] 打包态指到应用资源内的 ui-web，源码态指到 packages/web/dist', () => {
    expect(webUiDir({
      打包态: true,
      应用目录: '/Applications/大罗.app/Contents/Resources/app',
      仓库根: '/repo',
    })).toBe('/Applications/大罗.app/Contents/Resources/app/ui-web')

    expect(webUiDir({
      打包态: false,
      应用目录: '/ignored',
      仓库根: '/repo',
    })).toBe('/repo/packages/web/dist')
  })
})

describe('桌面壳：壳资源路径', () => {
  it('[AC-10] 预加载 / 启动页 / 图标都在主进程同目录（dev 与打包态一致）', () => {
    const 资源 = 壳资源('/app/Contents/Resources/app')
    expect(资源).toEqual({
      预加载: '/app/Contents/Resources/app/preload.cjs',
      启动页: '/app/Contents/Resources/app/splash.html',
      图标Icns: '/app/Contents/Resources/app/icon.icns',
      图标Png: '/app/Contents/Resources/app/icon.png',
      托盘模板Png: '/app/Contents/Resources/app/trayTemplate.png',
    })
  })
})
