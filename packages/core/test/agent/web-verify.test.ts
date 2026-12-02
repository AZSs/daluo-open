import { describe, expect, it } from 'vitest'

import { createPolicy } from '../../src/agent/policy.ts'
import { createWebVerifyTool, 动作摘要, WEB_VERIFY_INSTALL_HINT } from '../../src/agent/tools/web-verify.ts'
import { createDesktopVerifyTool } from '../../src/agent/tools/desktop-verify.ts'

/**
 * `web_verify`（`spec/verify.md` AC-9）：Playwright **按需加载**。
 *
 * 本环境没有安装 Playwright，所以这里钉的是「没装时的诚实行为」与「参数校验」；
 * 真浏览器驱动属于冒烟（需 `npm i -D playwright && npx playwright install chromium`），不进 pre-commit。
 */

// 显式给一个「加载不到」的实现：本机可能真的装了 Playwright（开发机），
// 那样缺失路径就测不到——判据必须不依赖运行环境。
const tool = createWebVerifyTool({ load: async () => undefined })

describe('[AC-8] 参数与缺失依赖', () => {
  it('[AC-8] 没装 Playwright ⇒ 可行动的安装提示（不假装验证过）', async () => {
    const r = await tool.run({ url: 'https://example.com/' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('npm i -D playwright')
      expect(r.message).toContain('npx playwright install chromium')
      expect(r.message).toBe(WEB_VERIFY_INSTALL_HINT)
    }
  })

  it('[AC-8] 动作序列校验：坏 kind / 缺 selector / fill 缺 value 都点名第几条', async () => {
    const 坏kind = await tool.run({ url: 'https://x/', actions: [{ kind: 'hover', selector: '#a' }] })
    expect(坏kind.kind).toBe('error')
    if (坏kind.kind === 'error') expect(坏kind.message).toContain('actions[0].kind')

    const 缺选择器 = await tool.run({ url: 'https://x/', actions: [{ kind: 'click' }] })
    expect(缺选择器.kind).toBe('error')

    const 缺值 = await tool.run({ url: 'https://x/', actions: [{ kind: 'fill', selector: '#a' }] })
    expect(缺值.kind).toBe('error')
    if (缺值.kind === 'error') expect(缺值.message).toContain('actions[0].value')
  })

  it('[AC-8] 动作摘要可读（报错与摘要共用）', () => {
    expect(动作摘要([])).toContain('无动作')
    expect(动作摘要([{ kind: 'click', selector: '#go' }, { kind: 'fill', selector: '#q', value: 'hi' }])).toBe(
      'click(#go) → fill(#q ← hi)',
    )
  })

  it('缺 url 直接报错（不起浏览器）', async () => {
    const r = await tool.run({})
    expect(r.kind).toBe('error')
  })
})

describe('[AC-10] 低档不许静默放行', () => {
  it('[AC-10] 两个验证工具都声明 external；read-only 档下 policy 判 ask', () => {
    expect(createWebVerifyTool({ load: async () => undefined }).external).toBe(true)
    expect(createDesktopVerifyTool({ load: async () => undefined }).external).toBe(true)
    const policy = createPolicy({ cwd: '/ws', profile: 'read-only', forbiddenCommands: [] })
    for (const toolName of ['web_verify', 'desktop_verify']) {
      const out = policy({ toolCallId: 'c', toolName, input: {}, meta: { external: true, readOnly: false } })
      expect(out.kind).toBe('ask')
    }
  })
})
