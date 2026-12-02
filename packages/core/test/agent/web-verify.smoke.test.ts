import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createWebVerifyTool } from '../../src/agent/tools/web-verify.ts'

/**
 * `web_verify` 的**真浏览器冒烟**（`spec/verify.md` §3）。
 *
 * 不进 pre-commit：需要本机装有 Playwright + chromium（`npm i -D playwright && npx playwright install chromium`）。
 * 判据：真打开页面 → 点按钮 → 读到变化后的文本 → 截图落盘 → 收集控制台错误。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('web_verify 真驱动（冒烟）', () => {
  it('打开本地页 → 点击 → 读文本 → 截图 → 收到控制台错误', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-webverify-'))
    dirs.push(dir)
    await writeFile(
      join(dir, 'index.html'),
      `<!doctype html><html><head><title>验证页</title></head><body>
         <button id="go" onclick="document.getElementById('out').textContent='clicked'; console.error('boom')">go</button>
         <p id="out">idle</p>
       </body></html>`,
      'utf8',
    )

    const 结果 = await createWebVerifyTool().run({
      url: `file://${join(dir, 'index.html')}`,
      cwd: dir,
      screenshot: 'shot.png',
      actions: [
        { kind: 'click', selector: '#go' },
        { kind: 'text', selector: '#out' },
      ],
    })

    expect(结果.kind).toBe('success')
    if (结果.kind !== 'success') return
    const data = 结果.data as { screenshot: string; consoleErrors: string[]; title: string }
    expect(data.title).toBe('验证页')
    expect(data.screenshot).toBe('shot.png')
    expect(existsSync(join(dir, 'shot.png'))).toBe(true)
    expect(data.consoleErrors.join('\n')).toContain('boom')
    expect(data.consoleErrors.join('\n')).toContain('clicked')
  }, 60_000)
})
