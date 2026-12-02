import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `GET /mods`（`X-03` 演进，spec/mods.md）：桌面端渲染面的拉取式入口。
 *
 * 判据：①没 cookie ⇒ 401（与其它会话端点同一道门）；②响应带 `revision` + 每棵树的纯数据；
 * ③坏 mod 进 `failed`（留在面上，不静默消失）；④树是**拉取式**的——请求一次拿当前帧，不推流。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  /** configHome = 这个临时目录；插件包落在 `<dir>/plugins`。 */
  readonly dir: string
  readonly close: () => Promise<void>
}

async function startServer(): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mods-routes-'))
  dirs.push(dir)
  const llm = new LlmClient({ baseUrl: 'https://mods.test/v1', apiKey: 'k', model: 'm' })
  const server = createDaluoServer({ llm, cwd: dir, configHome: dir, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    dir,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function 装mod(h: Handle, 文件: string, 源码: string): Promise<void> {
  await mkdir(join(h.dir, 'plugins'), { recursive: true })
  await writeFile(join(h.dir, 'plugins', 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
  await writeFile(join(h.dir, 'plugins', 文件), 源码, 'utf8')
}

interface ModsBody {
  revision: number
  items: { id: string; tree: unknown }[]
  panes: { id: string; tree: unknown }[]
  commands?: { id: string; commands: Record<string, { description: string }> }[]
  failed: { id: string; reason: string }[]
}

async function 读mods(h: Handle): Promise<{ status: number; body: ModsBody }> {
  const res = await fetch(`${h.base}/mods`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as ModsBody }
}

describe('GET /mods', () => {
  it('★ 没 cookie ⇒ 401（与会话端点同一道门）', async () => {
    const h = await startServer()
    try {
      const res = await fetch(`${h.base}/mods`)
      expect(res.status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 没有目录 ⇒ 空清单（不是错误）', async () => {
    const h = await startServer()
    try {
      const 空 = await 读mods(h)
      expect(空.status).toBe(200)
      expect(空.body).toEqual({ revision: 0, items: [], panes: [], status: [], toasts: [], toastExpiresAt: [], open: [], commands: [], failed: [] })
    } finally {
      await h.close()
    }
  })

  it('[AC-7] ★ 有 mod ⇒ 返回 revision + 树', async () => {
    const h = await startServer()
    try {
      // manager 是「加载时一次快照」（spec 决策 4′）：必须在**首次访问前**把文件放好
      await 装mod(h, 'hello.tsx', 'module.exports.register = function ($) { $.ui.设状态带(<Text>桌面你好</Text>) }\n')
      const 有 = await 读mods(h)
      expect(有.status).toBe(200)
      expect(有.body.items).toEqual([{ id: 'hello.tsx', tree: { type: 'Text', text: '桌面你好' } }])
      expect(有.body.failed).toEqual([])
      expect(有.body.revision, '装上树后版本要 > 0').toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  })

  it('[AC-9] ★ 面板 + Button：POST /mods/event 触发 press，状态带随之后更新', async () => {
    const h = await startServer()
    try {
      await 装mod(
        h,
        'panel.tsx',
        `module.exports.register = function ($) {
           var n = 0
           $.ui.设面板(<Box>
             <Button key="go" label="点我" onPress={function () {
               n = n + 1
               $.ui.设状态带(<Text>{"点了" + n}</Text>)
             }} />
             <Input key="name" onSubmit={function (v) { $.ui.设状态带(<Text>{"sub:" + v}</Text>) }} />
             <Select key="pick" options={[{ value: "a" }, { value: "b" }]} onSelect={function (v) { $.ui.设状态带(<Text>{"sel:" + v}</Text>) }} />
           </Box>)
         }\n`,
      )
      const 前 = await 读mods(h)
      expect(前.body.panes[0]?.tree).toMatchObject({
        type: 'Box',
        children: [
          { type: 'Button', key: 'go', label: '点我' },
          { type: 'Input', key: 'name' },
          { type: 'Select', key: 'pick', options: [{ value: 'a' }, { value: 'b' }] },
        ],
      })
      expect(前.body.items).toEqual([])

      const 点 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'press', key: 'go' }),
      })
      expect(点.status).toBe(200)
      const 点体 = (await 点.json()) as { ok: boolean; revision: number }
      expect(点体.ok).toBe(true)

      const 后 = await 读mods(h)
      expect(后.body.items).toEqual([{ id: 'panel.tsx', tree: { type: 'Text', text: '点了1' } }])
      expect(后.body.revision).toBeGreaterThan(前.body.revision)

      const 未知 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'press', key: 'nope' }),
      })
      expect(((await 未知.json()) as { ok: boolean }).ok).toBe(false)

      const 超长 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'press', key: 'x'.repeat(129) }),
      })
      expect(超长.status).toBe(400)
      const 提交 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'submit', key: 'name', value: 'abc' }),
      })
      expect(提交.status).toBe(200)
      expect(((await 提交.json()) as { ok: boolean }).ok).toBe(true)

      // kind 与元素类型不匹配：submit 不能触发 Button
      const 错配 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'submit', key: 'go', value: 'abc' }),
      })
      expect(((await 错配.json()) as { ok: boolean }).ok).toBe(false)

      const 选 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'select', key: 'pick', value: 'b' }),
      })
      expect(((await 选.json()) as { ok: boolean }).ok).toBe(true)

      const 非法种类 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'drag', key: 'go' }),
      })
      expect(非法种类.status).toBe(400)

      for (const 坏值 of [123, { x: 1 }, null]) {
        const 拒 = await fetch(`${h.base}/mods/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', cookie: h.cookie },
          body: JSON.stringify({ id: 'panel.tsx', kind: 'submit', key: 'name', value: 坏值 }),
        })
        expect(拒.status, `submit value=${JSON.stringify(坏值)} 应 400`).toBe(400)
      }

      const 带值press = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'press', key: 'go', value: 'ignored' }),
      })
      expect(((await 带值press.json()) as { ok: boolean }).ok).toBe(true)

      const 缺值 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'panel.tsx', kind: 'select', key: 'go' }),
      })
      expect(缺值.status).toBe(400)

      const 长id = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'x'.repeat(257), kind: 'press', key: 'go' }),
      })
      expect(长id.status).toBe(400)
    } finally {
      await h.close()
    }
  })

  it('★ 坏 mod 进 failed（留在面上），好 mod 照常返回', async () => {
    const h = await startServer()
    try {
      await 装mod(h, 'good.js', 'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"好"}) }\n')
      await 装mod(h, 'bad.js', 'throw new Error("炸了")\n')
      const r = await 读mods(h)
      expect(r.body.items.map((i) => i.id)).toEqual(['good.js'])
      expect(r.body.failed).toEqual([{ id: 'bad.js', reason: '炸了' }])
    } finally {
      await h.close()
    }
  })
})

describe('CC commands/*.md（AC-35）', () => {
  it('[AC-35] ★ 命令 md 进命令面；执行展开模板并经 ?prompt=1 一次性交付', async () => {
    const h = await startServer()
    try {
      await mkdir(join(h.dir, 'plugins', 'commands'), { recursive: true })
      await writeFile(join(h.dir, 'plugins', 'plugin.json'), JSON.stringify({ name: 'demo' }), 'utf8')
      await writeFile(join(h.dir, 'plugins', 'commands', 'plan.md'), '---\ndescription: 做计划\nargument-hint: <目标>\n---\n按 $ARGUMENTS 做计划', 'utf8')

      const 前 = await 读mods(h)
      expect(前.body.commands).toEqual([{ id: 'demo', commands: { plan: { description: '做计划', argumentHint: '<目标>', prompt: true } } }])

      const 跑 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'demo', kind: 'command', key: 'plan', value: '重构' }),
      })
      expect(跑.status).toBe(200)
      expect(((await 跑.json()) as { ok: boolean }).ok).toBe(true)

      const 提示 = await fetch(`${h.base}/mods?prompt=1`, { headers: { cookie: h.cookie } })
      const 提示体 = (await 提示.json()) as { prompt: { id: string; kind: string; text?: string }[] }
      expect(提示体.prompt).toMatchObject([{ id: 'demo', kind: 'submit', text: '按 重构 做计划' }])

      const 再 = await fetch(`${h.base}/mods?prompt=1`, { headers: { cookie: h.cookie } })
      expect(((await 再.json()) as { prompt: unknown[] }).prompt).toEqual([])
    } finally {
      await h.close()
    }
  })
})

describe('POST /mods/event kind=command（AC-32）', () => {
  it('[AC-32] ★ 执行 mod 命令：参数到位、状态带随之更新；未知命令 ok:false', async () => {
    const h = await startServer()
    try {
      await 装mod(h, 'cmd.tsx', `module.exports.register = function ($) {
        $.command.register("hi", { description: "打招呼", run: function (args) {
          $.ui.设状态带(<Text>{"hi:" + args}</Text>)
        } })
      }\n`)
      const 前 = await 读mods(h)
      expect(前.body.commands).toEqual([{ id: 'cmd.tsx', commands: { hi: { description: '打招呼' } } }])

      const 跑 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'cmd.tsx', kind: 'command', key: 'hi', value: '世界' }),
      })
      expect(跑.status).toBe(200)
      const 跑体 = (await 跑.json()) as { ok: boolean; revision: number }
      expect(跑体.ok).toBe(true)

      const 后 = await 读mods(h)
      expect(后.body.items).toEqual([{ id: 'cmd.tsx', tree: { type: 'Text', text: 'hi:世界' } }])
      expect(后.body.revision).toBeGreaterThan(前.body.revision)

      const 未知 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'cmd.tsx', kind: 'command', key: 'nope' }),
      })
      expect(未知.status).toBe(200)
      const 未知体 = (await 未知.json()) as { ok: boolean; error?: string }
      expect(未知体.ok).toBe(false)
      expect(未知体.error).toContain('没有这条命令')
    } finally {
      await h.close()
    }
  })

  it('[AC-32] ★ 不带 value 时 args 为空串；value 非字符串 400；未知 mod ok:false', async () => {
    const h = await startServer()
    try {
      await 装mod(h, 'cmd2.tsx', `module.exports.register = function ($) {
        $.command.register("echo", { run: function (args) {
          $.ui.设状态带(<Text>{"len:" + String(args.length)}</Text>)
        } })
      }\n`)
      const 无参 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'cmd2.tsx', kind: 'command', key: 'echo' }),
      })
      expect(无参.status).toBe(200)
      expect(((await 无参.json()) as { ok: boolean }).ok).toBe(true)
      expect((await 读mods(h)).body.items).toEqual([{ id: 'cmd2.tsx', tree: { type: 'Text', text: 'len:0' } }])

      const 坏值 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'cmd2.tsx', kind: 'command', key: 'echo', value: 123 }),
      })
      expect(坏值.status).toBe(400)

      const 无此mod = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'nope.tsx', kind: 'command', key: 'echo' }),
      })
      const 无此mod体 = (await 无此mod.json()) as { ok: boolean; error?: string }
      expect(无此mod.status).toBe(200)
      expect(无此mod体.ok).toBe(false)
      expect(无此mod体.error).toContain('没有这个 mod')
    } finally {
      await h.close()
    }
  })

  it('[AC-32] ★ value:null 等同无参数；POST 未鉴权 401', async () => {
    const h = await startServer()
    try {
      await 装mod(h, 'cmd3.tsx', `module.exports.register = function ($) {
        $.command.register("echo", { run: function (args) {
          $.ui.设状态带(<Text>{"len:" + String(args.length)}</Text>)
        } })
      }
`)
      const 空值 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ id: 'cmd3.tsx', kind: 'command', key: 'echo', value: null }),
      })
      expect(空值.status).toBe(200)
      expect(((await 空值.json()) as { ok: boolean }).ok).toBe(true)
      expect((await 读mods(h)).body.items).toEqual([{ id: 'cmd3.tsx', tree: { type: 'Text', text: 'len:0' } }])

      const 未鉴权 = await fetch(`${h.base}/mods/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'cmd3.tsx', kind: 'command', key: 'echo' }),
      })
      expect(未鉴权.status).toBe(401)
    } finally {
      await h.close()
    }
  })
})
