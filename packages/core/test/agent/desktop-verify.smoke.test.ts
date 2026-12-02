import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createDesktopVerifyTool } from '../../src/agent/tools/desktop-verify.ts'

/**
 * `desktop_verify` 的**真 Electron 冒烟**（`spec/verify.md` §3）。
 *
 * 不进 pre-commit：需要 `electron` + `playwright`（`_electron` 驱动随包）。
 * 判据：起一个最小 Electron 窗口 → 点按钮 → 读到变化后的文本 → 截图落盘。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('desktop_verify 真驱动（冒烟）', () => {
  it('起窗口 → 点击 → 读文本 → 截图', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-desktopverify-'))
    dirs.push(dir)
    await writeFile(
      join(dir, 'main.js'),
      `const { app, BrowserWindow } = require('electron')
       app.whenReady().then(() => {
         const w = new BrowserWindow({ width: 420, height: 320 })
         w.loadURL('data:text/html,<button id="go" onclick="document.getElementById(\\'out\\').textContent=\\'clicked\\'">go</button><p id="out">idle</p>')
       })
       app.on('window-all-closed', () => app.quit())`,
      'utf8',
    )
    // 允许用 `DALUO_SMOKE_ELECTRON` 指向一份**真** Electron：本仓 node_modules 里的那份可能是占位。
    const electronPath = process.env.DALUO_SMOKE_ELECTRON ?? (createRequire(import.meta.url)('electron') as string)
    const 结果 = await createDesktopVerifyTool().run({
      appPath: join(dir, 'main.js'),
      executablePath: electronPath,
      cwd: process.cwd(),
      screenshot: join(dir, 'shot.png'),
      actions: [
        { kind: 'click', selector: '#go' },
        { kind: 'text', selector: '#out' },
      ],
      timeoutMs: 30_000,
    })
    expect(结果.kind).toBe('success')
    if (结果.kind !== 'success') return
    const data = 结果.data as { screenshot: string; consoleErrors: string[] }
    expect(existsSync(join(dir, 'shot.png'))).toBe(true)
    expect(data.consoleErrors.join('\n')).toContain('clicked')
  }, 90_000)
})
