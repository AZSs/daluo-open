import { describe, expect, it } from 'vitest'

import { 处理选择目录 } from '../src/picker.ts'

/**
 * 原生目录选择的 IPC 逻辑（`spec/web-desktop-shell.md` AC-9）。
 *
 * 判据覆盖三件：①不可信调用**先拒、不弹窗**；②取消 → null；③选中 → 绝对路径原样。
 * 真正的系统对话框是 Electron 框架调用，这里注入替身；端到端由 `npm run desktop:smoke` 覆盖桥存在性。
 */
describe('原生目录选择：IPC 处理', () => {
  it('[AC-9] ★ 不可信发送方先拒且不弹窗；取消 null；选中回路径', async () => {
    const 调用 = { 发送者: 7, 文档地址: 'app://daluo/' }
    const 依赖 = (结果: { canceled: boolean; filePaths: string[] }, 记录: { 弹窗: number }) => ({
      主窗口: { webContentsId: 7 },
      显示: async () => { 记录.弹窗 += 1; return 结果 },
    })

    // ① 别的窗口 / 外部文档：连弹窗都不该发生
    for (const 坏 of [
      { 发送者: 8, 文档地址: 'app://daluo/' },
      { 发送者: 7, 文档地址: 'https://example.com/' },
    ]) {
      const 记录 = { 弹窗: 0 }
      expect(await 处理选择目录(坏, 依赖({ canceled: false, filePaths: ['/tmp/x'] }, 记录))).toBeNull()
      expect(记录.弹窗, '不可信调用不该弹原生窗口').toBe(0)
    }

    // ② 取消
    const 取消记录 = { 弹窗: 0 }
    expect(await 处理选择目录(调用, 依赖({ canceled: true, filePaths: [] }, 取消记录))).toBeNull()
    expect(取消记录.弹窗).toBe(1)

    // ③ 选中（含"取消但带了路径"这种框架不该给、但代码也不该信的形状）
    const 选中记录 = { 弹窗: 0 }
    expect(await 处理选择目录(调用, 依赖({ canceled: false, filePaths: ['/Users/me/proj'] }, 选中记录))).toBe('/Users/me/proj')

    const 空记录 = { 弹窗: 0 }
    expect(await 处理选择目录(调用, 依赖({ canceled: false, filePaths: [] }, 空记录))).toBeNull()
  })
})
