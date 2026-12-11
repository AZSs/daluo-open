import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { 托盘图标文件, 托盘图标规格, 托盘菜单, 收进托盘文案, 收进托盘要说一声, 用得上菜单栏标题 } from '../src/tray.ts'

/** 解无交错 8-bit RGBA PNG（只为判托盘图：透明底 + 非整块遮罩）。 */
function 读RGBA(文件: URL): { 宽: number; 高: number; 像素: Buffer } {
  const b = readFileSync(文件)
  let p = 8
  let 宽 = 0
  let 高 = 0
  const idat: Buffer[] = []
  while (p < b.length) {
    const 长 = b.readUInt32BE(p)
    const 类型 = b.toString('ascii', p + 4, p + 8)
    const 数据 = b.subarray(p + 8, p + 8 + 长)
    if (类型 === 'IHDR') {
      宽 = 数据.readUInt32BE(0)
      高 = 数据.readUInt32BE(4)
      expect(数据[8], 'bit depth').toBe(8)
      expect(数据[9], 'color type RGBA').toBe(6)
      expect(数据[12], 'interlace').toBe(0)
    } else if (类型 === 'IDAT') {
      idat.push(数据)
    } else if (类型 === 'IEND') break
    p += 12 + 长
  }
  const 原 = inflateSync(Buffer.concat(idat))
  const 行宽 = 宽 * 4
  const 像素 = Buffer.alloc(行宽 * 高)
  for (let y = 0; y < 高; y += 1) {
    const 过滤 = 原[y * (行宽 + 1)]!
    const 源 = 原.subarray(y * (行宽 + 1) + 1, (y + 1) * (行宽 + 1))
    const 行 = 像素.subarray(y * 行宽, (y + 1) * 行宽)
    const 上 = y === 0 ? undefined : 像素.subarray((y - 1) * 行宽, y * 行宽)
    for (let x = 0; x < 行宽; x += 1) {
      const 左 = x >= 4 ? 行[x - 4]! : 0
      const 上值 = 上?.[x] ?? 0
      const 左上 = x >= 4 ? (上?.[x - 4] ?? 0) : 0
      const paeth = (): number => {
        const q = 左 + 上值 - 左上
        const pa = Math.abs(q - 左)
        const pb = Math.abs(q - 上值)
        const pc = Math.abs(q - 左上)
        return pa <= pb && pa <= pc ? 左 : pb <= pc ? 上值 : 左上
      }
      const 预测 = 过滤 === 0 ? 0 : 过滤 === 1 ? 左 : 过滤 === 2 ? 上值 : 过滤 === 3 ? Math.floor((左 + 上值) / 2) : 过滤 === 4 ? paeth() : (() => { throw new Error(`未知 PNG filter ${String(过滤)}`) })()
      行[x] = (源[x]! + 预测) & 0xff
    }
  }
  return { 宽, 高, 像素 }
}

/**
 * **[AC-75] 托盘在 Windows 上也建（`决策 27`）**：同一份代码在两个平台上「关窗」的含义必须一致。
 *
 * 修之前 Windows 上 `建托盘()` 根本不被调用 ⇒ 关窗 = 退出进程 ⇒ 正在跑的回合被掐，
 * 而 `D-08` 的全部理由就是「别把长任务掐死」。这几条钉住三处平台差异的判定：
 * 图标尺寸/模板图、菜单栏标题（macOS 专属 API）、「收进托盘要说一声」（只在 Windows）。
 */
describe('[AC-75] 托盘的平台差异（决策 27）', () => {
  it('★ 图标：macOS 18px + template，Windows 16px 且**不**标 template（模板图在那边是一片黑）', () => {
    expect(托盘图标规格('darwin')).toEqual({ 尺寸: 18, 模板: true })
    expect(托盘图标规格('win32')).toEqual({ 尺寸: 16, 模板: false })
    // 其它平台按 Windows 那套走：模板图是 macOS 独有的语义
    expect(托盘图标规格('linux')).toEqual({ 尺寸: 16, 模板: false })
  })

  it('★ 托盘用哪张图：macOS 专用透明模板，Windows/Linux 用彩色 App 图标', () => {
    expect(托盘图标文件('darwin')).toBe('trayTemplate.png')
    expect(托盘图标文件('win32')).toBe('icon.png')
    expect(托盘图标文件('linux')).toBe('icon.png')
  })

  it('★ 模板资源：18/36 两档、透明底、形状占屏但不是整块白方块', () => {
    const 一档 = 读RGBA(new URL('../assets/trayTemplate.png', import.meta.url))
    const 二档 = 读RGBA(new URL('../assets/trayTemplate@2x.png', import.meta.url))
    expect([一档.宽, 一档.高]).toEqual([18, 18])
    expect([二档.宽, 二档.高]).toEqual([36, 36])
    for (const { 宽, 高, 像素 } of [一档, 二档]) {
      const alpha = (x: number, y: number): number => 像素[(y * 宽 + x) * 4 + 3]!
      expect(alpha(0, 0), '四角必须透明（否则模板就是一块实心方块）').toBe(0)
      expect(alpha(宽 - 1, 高 - 1), '四角必须透明').toBe(0)
      const 不透明 = Array.from({ length: 宽 * 高 }, (_, i) => 像素[i * 4 + 3]!).filter((a) => a > 0).length
      expect(不透明, '要有可见图形').toBeGreaterThan(宽 * 高 * 0.2)
      expect(不透明, '不能整块不透明（那正是白方块）').toBeLessThan(宽 * 高 * 0.8)
    }
  })

  it('★ 接线：主进程 macOS 走 trayTemplate 并标 template；构建脚本把 @2x 一起带走', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
    expect(main).toContain('托盘图标文件(process.platform)')
    expect(main).toContain('资源.托盘模板Png')
    expect(main).toContain('小.setTemplateImage(true)')
    const build = readFileSync(new URL('../../../scripts/build-desktop.ts', import.meta.url), 'utf8')
    expect(build).toContain("'trayTemplate.png'")
    expect(build).toContain("'trayTemplate@2x.png'")
  })

  it('★ 菜单栏标题：只有 macOS 有那个文字位（`Tray.setTitle` 是 macOS 专属 API）', () => {
    expect(用得上菜单栏标题('darwin')).toBe(true)
    expect(用得上菜单栏标题('win32')).toBe(false)
    expect(用得上菜单栏标题('linux')).toBe(false)
  })

  it('★ 菜单：显示主窗口 / 一行现场读数（禁用）/ 退出，顺序与动作都不含糊', () => {
    const 菜单 = 托盘菜单({ 在跑回合: 2, 等审批: 1, 任务: [] })
    expect(菜单[0]).toEqual({ 标签: '显示主窗口', 动作: '显示主窗口' })
    expect(菜单.filter((项) => 项.动作 === '退出').length, '没有退出项 ⇒ 用户只能去任务管理器').toBe(1)
    const 读数 = 菜单.find((项) => 项.禁用 === true)
    expect(读数?.标签).toBe('在跑 2 个 · 待审批 1 个')
  })

  it('★ 空闲时读数照写 0（菜单是用户点开才看到的：那里写 0 才是如实；与 AC-15 的「徽标不挂 0」不是一回事）', () => {
    const 菜单 = 托盘菜单({ 在跑回合: 0, 等审批: 0, 任务: [] })
    expect(菜单.find((项) => 项.禁用 === true)?.标签).toBe('在跑 0 个 · 待审批 0 个')
  })

  it('★ 「收进托盘要说一声」：只在 Windows，且每次进程只说一次', () => {
    expect(收进托盘要说一声({ 平台: 'win32', 本次进程已说过: false })).toBe(true)
    expect(收进托盘要说一声({ 平台: 'win32', 本次进程已说过: true }), '每回关窗都弹就成了噪音').toBe(false)
    expect(收进托盘要说一声({ 平台: 'darwin', 本次进程已说过: false }), '菜单栏图标一直看得见，说一句是噪音').toBe(false)
  })

  it('文案要说清「还在后台」和「怎么真退出」（只说"已最小化"提供零信息）', () => {
    const 文 = 收进托盘文案()
    expect(文.title).toContain('后台')
    expect(文.body).toContain('托盘')
    expect(文.body).toContain('退出')
  })
})
