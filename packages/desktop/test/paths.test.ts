import { describe, expect, it } from 'vitest'

import { webUiDir } from '../src/paths.ts'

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
