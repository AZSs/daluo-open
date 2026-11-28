import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 组装Windows包 } from '../src/win-pack.ts'

/**
 * **[AC-56] Windows 包组装（`D-21`）**：运行时来源必须同平台（只能 Windows 真机验），
 * 但**组装是纯文件搬运** —— 用伪造的 electron dist 就能在 macOS 上真跑，验的是「产物布局对不对」。
 */
function 造输入(): { 输入: Parameters<typeof 组装Windows包>[0]; 临时: string } {
  const 临时 = mkdtempSync(join(tmpdir(), 'daluo-winpack-'))
  const electronDist = join(临时, 'electron-win')
  mkdirSync(join(electronDist, 'resources'), { recursive: true })
  mkdirSync(join(electronDist, 'locales'), { recursive: true })
  // 伪造 Windows 版 electron 发行版：electron.exe + 一个 dll + 默认 app
  writeFileSync(join(electronDist, 'electron.exe'), 'MZ-fake')
  writeFileSync(join(electronDist, 'ffmpeg.dll'), 'dll')
  writeFileSync(join(electronDist, 'locales', 'zh-CN.pak'), 'pak')
  writeFileSync(join(electronDist, 'resources', 'default_app.asar'), 'asar')

  const 产物 = join(临时, 'dist')
  mkdirSync(产物, { recursive: true })
  writeFileSync(join(产物, 'main.cjs'), 'main')
  writeFileSync(join(产物, 'host.mjs'), 'host')
  const 前端产物 = join(临时, 'web')
  mkdirSync(前端产物, { recursive: true })
  writeFileSync(join(前端产物, 'index.html'), '<html></html>')

  return {
    临时,
    输入: { electronDist, 产物, 前端产物, 发布: join(临时, 'release') },
  }
}

describe('[AC-56] Windows 包组装：布局与改名', () => {
  it('★ 真跑组装 ⇒ `大罗.exe` 就位、`resources/app/{main.cjs,ui-web}` 就位、`default_app.asar` 被清掉', async () => {
    const { 输入, 临时 } = 造输入()
    const r = await 组装Windows包(输入)
    expect(r.根).toBe(join(临时, 'release', '大罗-win32-x64'))
    expect(existsSync(r.可执行), '★ 双击的应该是「大罗.exe」').toBe(true)
    expect(existsSync(join(r.根, 'electron.exe')), '★ 原 electron.exe 不该留着').toBe(false)
    expect(existsSync(join(r.应用资源, 'main.cjs'))).toBe(true)
    expect(existsSync(join(r.应用资源, 'host.mjs'))).toBe(true)
    expect(existsSync(join(r.应用资源, 'ui-web', 'index.html')), '★ 前端产物要在 ui-web/ 下').toBe(true)
    expect(existsSync(join(r.根, 'resources', 'default_app.asar')), '★ 不清掉会加载到 Electron 的默认页').toBe(false)
    // 运行时其它文件要跟着走（少一个 dll 就起不来）
    expect(readdirSync(r.根)).toEqual(expect.arrayContaining(['ffmpeg.dll', 'locales']))
  })

  it('★ 差异说明随产物走（用户才不会以为"为什么没有 Dock / 为什么被 SmartScreen 拦"）', async () => {
    const { 输入 } = 造输入()
    const r = await 组装Windows包(输入)
    const 文 = readFileSync(join(r.根, 'Windows-已知差异.md'), 'utf8')
    expect(文).toContain('SmartScreen')
    expect(文).toContain('Dock')
  })

  it('★ 缺 electron.exe ⇒ 立刻抛，**不产出半个包**（半个包比没有更糟）', async () => {
    const { 输入, 临时 } = 造输入()
    const 空dist = join(临时, 'empty-dist')
    mkdirSync(空dist, { recursive: true })
    await expect(组装Windows包({ ...输入, electronDist: 空dist })).rejects.toThrow(/electron\.exe/u)
    expect(existsSync(join(临时, 'release', '大罗-win32-x64'))).toBe(false)
  })

  it('★ 防手滑：`发布` 目录指到别人的目录（有内容但没有 .exe）⇒ 拒绝覆盖', async () => {
    const { 输入, 临时 } = 造输入()
    const 别人的 = join(临时, 'release', '大罗-win32-x64')
    mkdirSync(别人的, { recursive: true })
    writeFileSync(join(别人的, '我的重要文件.txt'), '别删我')
    await expect(组装Windows包(输入)).rejects.toThrow(/拒绝覆盖/u)
    expect(existsSync(join(别人的, '我的重要文件.txt')), '★ 别人的文件必须还在').toBe(true)
  })
})
