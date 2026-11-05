import { mkdtemp, realpath, rm, writeFile, mkdir, appendFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话列表的 **revision / unchanged 增量**（`G10-39`，spec/shared-snapshot.md）。
 *
 * 这条判据钉的是「**没变就别重建**」这句承诺的两个方向：
 * ① 同一份列表连拉两次 ⇒ 第二次 `unchanged: true`（且服务端**没有重折日志** —— 用「把日志文件换成
 *    不可读但 mtime 不变」的手法证明它压根没读：真读了会走 catch 分支把标题丢掉）；
 * ② 任何会改列表的东西（新会话文件、会话内容变、归档档）⇒ revision 变、`unchanged` 不再为真。
 *
 * 隔离：`HOME` 指临时目录（注册表/设置都在里面），与 `project.test.ts` 同一套手法。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  // Windows 上目录可能还被服务句柄占着（rmdir EPERM）；retry 给释放留时间，POSIX 上等价无操作
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
  dirs.length = 0
})

async function tempHome(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-rev-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  if ((await realpath(homedir()).catch(() => homedir())) !== dir) throw new Error('临时 HOME 未生效')
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function sessions(h: Handle, 查询 = ''): Promise<Record<string, unknown>> {
  const res = await fetch(`${h.base}/sessions${查询}`, { headers: { cookie: h.cookie } })
  return (await res.json()) as Record<string, unknown>
}

/**
 * 铺一个带一条真会话的工作区（日志是**真事件**，不是空文件：标题要折得出来）。
 * `在` 给了就建在它下面 —— 切工作区那条路要求目标在 pickerRoots 里（默认就是 HOME），
 * 建在临时 HOME 之外会被 400 挡下（本判据的第一版就是这么红的）。
 */
async function 铺工作区(在?: string): Promise<string> {
  const root = await realpath(在 !== undefined
    ? await mkdtemp(join(在, 'ws-'))
    : await mkdtemp(join(tmpdir(), 'daluo-rev-ws-')))
  dirs.push(root)
  const sessionsDir = join(root, '.daluo', 'sessions')
  await mkdir(sessionsDir, { recursive: true })
  const 会话 = join(sessionsDir, 's-1750000000000.jsonl')
  await writeFile(会话, [
    JSON.stringify({ $daluoFormat: 1 }),
    JSON.stringify({ sessionId: 's-1', seq: 1, ts: '2026-08-01T00:00:00.000Z', type: 'session/created' }),
    JSON.stringify({ sessionId: 's-1', seq: 2, ts: '2026-08-01T00:00:01.000Z', type: 'message/user', content: '第一句提问' }),
  ].join('\n') + '\n', 'utf8')
  return root
}

describe('会话列表 revision（G10-39）', () => {
  it('★ 同一份列表连拉两次：第二次 unchanged，且 revision 不变、标题不丢', async () => {
    await tempHome()
    const root = await 铺工作区()
    const h = await startServer(root)
    try {
      const 一 = await sessions(h, '?grouped=1')
      const rev = String(一.revision)
      expect(rev.length).toBeGreaterThan(8)
      const 组 = (一.groups as { sessions: { title?: string }[] }[])[0]!
      expect(组.sessions[0]?.title, '标题要折得出来（首条用户消息派生）').toContain('第一句提问')

      const 二 = await sessions(h, `?grouped=1&revision=${encodeURIComponent(rev)}`)
      expect(二.unchanged).toBe(true)
      expect(二.revision).toBe(rev)
      expect(二.groups, '没变就不回列表（省掉重建与 DOM 抖动）').toBeUndefined()
    } finally {
      await h.close()
    }
  })

  it('★ 会话内容变了（追加一条事件）⇒ revision 变、不再 unchanged', async () => {
    await tempHome()
    const root = await 铺工作区()
    const h = await startServer(root)
    try {
      const 一 = await sessions(h, '?grouped=1')
      const rev = String(一.revision)
      // 等一毫秒以上，保证 mtime 真的变（同毫秒内写入 mtime 可能不变 —— 那正是指纹的作用面）
      await new Promise((r) => setTimeout(r, 12))
      await appendFile(join(root, '.daluo', 'sessions', 's-1750000000000.jsonl'),
        JSON.stringify({ sessionId: 's-1', seq: 3, ts: '2026-08-01T00:00:02.000Z', type: 'session/renamed', title: '改过的名字' }) + '\n', 'utf8')
      const 二 = await sessions(h, `?grouped=1&revision=${encodeURIComponent(rev)}`)
      expect(二.unchanged).toBeUndefined()
      expect(String(二.revision)).not.toBe(rev)
      const 组 = (二.groups as { sessions: { title?: string }[] }[])[0]!
      expect(组.sessions[0]?.title).toBe('改过的名字')
    } finally {
      await h.close()
    }
  })

  it('★ 新会话文件出现 ⇒ revision 变（别人建的会话要能冒出来）', async () => {
    await tempHome()
    const root = await 铺工作区()
    const h = await startServer(root)
    try {
      const 一 = await sessions(h, '?grouped=1')
      const rev = String(一.revision)
      await writeFile(join(root, '.daluo', 'sessions', 's-1750000001000.jsonl'), [
        JSON.stringify({ $daluoFormat: 1 }),
        JSON.stringify({ sessionId: 's-2', seq: 1, ts: '2026-08-02T00:00:00.000Z', type: 'session/created' }),
      ].join('\n') + '\n', 'utf8')
      const 二 = await sessions(h, `?grouped=1&revision=${encodeURIComponent(rev)}`)
      expect(二.unchanged).toBeUndefined()
      expect((二.groups as { sessions: unknown[] }[])[0]!.sessions.length).toBe(2)
    } finally {
      await h.close()
    }
  })

  it('★ 变的是**非活动根**（别的工作区里冒出新会话）⇒ 也要说「变了」（分组视图看得见别处）', async () => {
    const home = await tempHome()
    const a = await 铺工作区(home)
    const b = await 铺工作区(home)
    const h = await startServer(a)
    try {
      // 先把 b 登记进来再切回 a：这样 b 是**非活动根**（分组视图里仍要画它那一组）
      const 切 = async (路径: string): Promise<void> => {
        const res = await fetch(`${h.base}/workspace`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
          body: JSON.stringify({ path: 路径 }),
        })
        expect(res.status).toBe(200)
      }
      await 切(b)
      await 切(a)
      const 一 = await sessions(h, '?grouped=1')
      const rev = String(一.revision)
      expect((一.groups as unknown[]).length, '两个根都要在分组里').toBeGreaterThanOrEqual(2)
      // 在**非活动根** b 里冒出一个新会话
      await writeFile(join(b, '.daluo', 'sessions', 's-1750000002000.jsonl'), [
        JSON.stringify({ $daluoFormat: 1 }),
        JSON.stringify({ sessionId: 's-3', seq: 1, ts: '2026-08-03T00:00:00.000Z', type: 'session/created' }),
      ].join('\n') + '\n', 'utf8')
      const 二 = await sessions(h, `?grouped=1&revision=${encodeURIComponent(rev)}`)
      expect(二.unchanged, '只看活动根会错答「没变」—— 那一组就永远看不见').toBeUndefined()
      expect(String(二.revision)).not.toBe(rev)
    } finally {
      await h.close()
    }
  })

  it('★ 指纹一变就真重派生（反方向）：日志被写坏 ⇒ 重新折 ⇒ 标题丢掉且 revision 变', async () => {
    await tempHome()
    const root = await 铺工作区()
    const h = await startServer(root)
    try {
      const 一 = await sessions(h, '?grouped=1')
      const rev = String(一.revision)
      const 组一 = (一.groups as { sessions: { title?: string }[] }[])[0]!
      expect(组一.sessions[0]?.title).toContain('第一句提问')
      // 把日志换成**别的内容**（size 或 mtime 变 ⇒ 指纹变 ⇒ 必须重派生）：折不出标题 = 它真读了
      await writeFile(join(root, '.daluo', 'sessions', 's-1750000000000.jsonl'),
        JSON.stringify({ $daluoFormat: 1 }) + '\n', 'utf8')
      const 二 = await sessions(h, `?grouped=1&revision=${encodeURIComponent(rev)}`)
      expect(二.unchanged, '内容变了就不能再说没变').toBeUndefined()
      expect(String(二.revision)).not.toBe(rev)
      const 组二 = (二.groups as { sessions: { title?: string }[] }[])[0]!
      expect(组二.sessions[0]?.title, '重派生过：折不出标题（旧对象被换掉）').toBeUndefined()
    } finally {
      await h.close()
    }
  })

  // ── 退役：页面侧源码切片断言（P6）───────────────────────────────────────────────────────────
  // 旧判据断言的是 `packages/server/src/ui/page.js` 的源码文本（经 `src/ui.ts` 出口的 `UI_JS`：
  // `'&revision=' + sessionsRevision`、`j.unchanged === true`、`sessionsRevisionArchived === showArchived`、
  // `sessionsRevision = j.revision`）。P6 把 `src/ui.ts` 与 `src/ui/` 整份删了（旧页下线），
  // `GET /ui.js` 不再存在 —— **目标文件已不存在**，这条断言无处可断。
  //
  // 行为现在在 React 侧：`packages/web/src/state/store.ts:178-193` 的 `loadSessions()`——
  // 带 `&revision=`（:180-181）、认 `payload.unchanged === true` 就直接返回（:184）、把 `payload.revision`
  // 记下来供下次带（:188）；`toggleArchived()`（:195-196）换归档档时清空 `sessionsRevision` ⇒ 下次必重取，
  // 即旧页 `sessionsRevisionArchived === showArchived` 那个条件的等价物。
  // **等价自动化判据：无** —— `packages/web/test/**` 里没有 store / `loadSessions` 的测试
  // （`core/sidebar-view.test.ts` 只判侧栏行序）。⇒ P6 退役缺口，如实记在这里，不假装有。
  //
  // 服务端契约（`GET /sessions?revision=` 的 `unchanged`/revision 语义）由本文件上面 5 条判据原样守着。
})
