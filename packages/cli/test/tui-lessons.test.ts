/**
 * `/lessons`（刀75，`spec/tui.md` 第 75 条；刀77 起可采纳）：把会话日志里**反复踩的硬坑**摆成面板，
 * 回车采纳一条（签名交给装配方去写规范文件）。
 *
 * 这一层判的是**壳**：候选怎么摆、空态怎么说、以及**扫的是哪个目录**——
 * 最后这条是本刀最容易错的地方：日志就在 `<cwd>/.daluo/sessions/` 里，但「扫当前这一份日志」
 * 或「扫 cwd」都能跑出**看起来像**的结果（挖到坑、有证据），差别只在覆盖了几个会话。
 * 所以正例故意把会话放在**日志所在目录**，并在别处再放一份更显眼的坑：挖错了就红。
 *
 * 数据面的判据在 `packages/core/test/session/lessons.test.ts`；真帧与命令入口在
 * `tui-interactive-e2e.test.ts`。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core/internal'
import { openDialog, type DialogState } from '../src/tui/dialog.ts'
import { lessonsItems, lessonsNote, loadLessons } from '../src/tui/lessons.ts'
import { panelActions, type PanelActionDeps } from '../src/tui/panels.ts'
import type { LessonCandidate, MineReport } from '@daluo/core/internal'

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lessons-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const TS = '2026-10-20T00:00:00.000Z'

/** 在 `dir/name` 写一份真会话：每条失败 = tool-call + `{error}` 结果。 */
async function 造会话(dir: string, name: string, 错误: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  const log = await EventLog.create(join(dir, name))
  await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'session/created' })
  await log.append({
    sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'edit_file', input: {} }],
  })
  await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'tool/result', toolCallId: 'c1', output: { error: 错误 } })
}

/** 一条候选（形状与 `mineLessons` 的产出一致；只填展示用得到的字段）。 */
function 候选(over: Partial<LessonCandidate> = {}): LessonCandidate {
  return {
    cue: '要 edit 一个没读过的文件',
    lesson: '先 `read_file` 它再 edit（工具拒绝对没读过的文件动手）',
    count: 2,
    sessions: 2,
    kind: 'order',
    signature: 'edit 需先 read_file：<path>',
    evidence: [
      { file: 's-1.jsonl', seq: 3, tool: 'edit_file', error: 'edit 需先 read_file：/p/a.ts' },
      { file: 's-2.jsonl', seq: 3, tool: 'edit_file', error: 'edit 需先 read_file：/p/b.ts' },
    ],
    ...over,
  }
}
const 报告 = (candidates: LessonCandidate[], scanned: MineReport['scanned'] = { files: 2, failures: 2, sessionsSkipped: 0 }): MineReport => ({ candidates, scanned })

describe('lessonsItems：候选怎么摆（三段都要在屏上）', () => {
  it('★ cue / lesson / evidence 各占一段：记号 + 场景、可执行动作、指回哪个会话的哪条事件', () => {
    const [项] = lessonsItems(报告([候选()]))
    expect(项!.label, '★ 归类型的记号在最前（一列宽度很贵，文字交给 cue）').toBe('序 要 edit 一个没读过的文件')
    // 只读面板只画 `label` + `describe`（`value` 是 select 面板采纳时用的）⇒ 证据必须在这一行里
    expect(项!.describe, '★ 第二段是**动作**，不是「请注意」').toContain('先 `read_file`')
    expect(项!.describe, '★ 证据必须带文件名与 seq（被质疑时人要能一条条翻回去）')
      .toContain('2 次 / 2 会话 · 证据：s-1.jsonl#3 s-2.jsonl#3')
    // 刀77 起 `value` 放候选签名（采纳时按它重挖）——**不是**摆放信息的槽位：屏上只画 label/describe
    expect(项!.value).toBe('edit 需先 read_file：<path>')
  })

  it('一列看下来能分辨类型（五类记号互不相同）', () => {
    const 五类 = (['order', 'env', 'permission', 'size', 'other'] as const).map((kind) => 候选({ kind }))
    const 记号 = lessonsItems(报告(五类)).map((i) => i.label.slice(0, 1))
    expect(new Set(记号).size).toBe(5)
  })

  it('★ 空态两句不同的话：没会话 vs 扫了但没有 ≥2 次的（不能都写成「没有」）', () => {
    const 没会话 = lessonsItems(报告([], { files: 0, failures: 0, sessionsSkipped: 0 }))[0]!
    expect(没会话.label).toContain('没挖到')
    expect(没会话.describe).toContain('还没有会话日志')

    const 有会话 = lessonsItems(报告([], { files: 37, failures: 6, sessionsSkipped: 0 }))[0]!
    expect(有会话.label).toContain('没挖到')
    expect(有会话.describe, '★ 扫了多少要说出来（否则「没有」与「没扫到」分不清）').toContain('扫了 37 份会话里的 6 次硬失败')
  })
})

describe('lessonsNote：抬头那句「扫了多少 / 只读」', () => {
  it('计数 + 只读声明（这份面板最要紧的一句：不改任何文件）', () => {
    // 刀77 起不再是「只读」：回车会写进规范文件。旧口径留着就是个假承诺
    expect(lessonsNote(报告([候选()]))).toBe('扫 2 份会话 / 2 次硬失败 · 回车采纳一条，写进规范文件的生成块（git diff 可回滚）')
  })

  it('有读不动的会话就如实说（藏在计数里等于虚报）', () => {
    expect(lessonsNote(报告([], { files: 2, failures: 0, sessionsSkipped: 3 }))).toContain('3 份读不动（已跳过）')
  })
})

describe('loadLessons：真读盘（这一层不 mock 文件系统）', () => {
  it('★ 两份会话各踩一次同一处坑 ⇒ 一条候选 + 带份数的 note', async () => {
    const dir = await 临时目录()
    await 造会话(dir, 's-1.jsonl', 'edit 需先 read_file：/p/a.ts')
    await 造会话(dir, 's-2.jsonl', 'edit 需先 read_file：/p/b.ts')
    const r = await loadLessons(dir)
    expect(r.items).toHaveLength(1)
    expect(r.items[0]!.describe).toContain('2 次 / 2 会话')
    expect(r.items[0]!.describe).toContain('s-1.jsonl#3')
    expect(r.note).toContain('扫 2 份会话')
  })

  it('没有日志路径（`--no-log`）⇒ 说清「没地方挖」，不抛', async () => {
    expect((await loadLessons(undefined)).items[0]!.label).toBe('找不到会话目录')
    expect((await loadLessons('')).items[0]!.label).toBe('找不到会话目录')
  })

  it('目录不存在 ⇒ 空态（不是「扫会话失败」：没跑过会话不是错）', async () => {
    const r = await loadLessons(join(await 临时目录(), 'nope'))
    expect(r.items[0]!.describe).toContain('还没有会话日志')
  })
})

/**
 * 接线（`panelActions.lessons`）：扫的**必须是会话日志所在目录**，且回填要认领得回去。
 */
function 造面板(输入: { logFile: string; 采纳教训?: (签名: string) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }> }) {
  const 帧: (DialogState | null)[] = []
  const 回执: string[] = []
  const 采纳记录: string[] = []
  let 当前: DialogState | null = null
  const setPanel = (x: DialogState | null | ((d: DialogState | null) => DialogState | null)): void => {
    当前 = typeof x === 'function' ? x(当前) : x
    帧.push(当前)
  }
  const 面板 = panelActions({
    setPanel,
    currentLogFile: () => 输入.logFile,
    pour: (t: string) => { 回执.push(t) },
    采纳教训: (签名: string) => {
      采纳记录.push(签名)
      return 输入.采纳教训 !== undefined
        ? 输入.采纳教训(签名)
        : Promise.resolve({ ok: true as const, 回执: `已采纳 ${签名}` })
    },
  } as unknown as PanelActionDeps<{ logFile: string; title: string }>)
  return { 面板, 帧, 回执, 采纳记录, 现态: () => 当前, 置空: () => setPanel(null), 置: setPanel }
}

/** 等到面板被回填（`note` 不再是「正在扫…」）。 */
async function 等回填(现态: () => DialogState | null): Promise<DialogState> {
  for (let i = 0; i < 200; i += 1) {
    const d = 现态()
    if (d !== null && d.note !== '正在扫会话日志…') return d
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('面板没被回填')
}

describe('/lessons 接线：扫哪个目录、回填怎么认领', () => {
  it('★ 扫的是**日志所在目录**（同目录的兄弟会话才算进来），不是当前这一份、也不是 cwd', async () => {
    const 根 = await 临时目录()
    const 会话目录 = join(根, 'proj', '.daluo', 'sessions')
    const 当前日志 = join(会话目录, 's-cur.jsonl')
    await 造会话(会话目录, 's-cur.jsonl', 'edit 需先 read_file：/p/cur.ts')
    await 造会话(会话目录, 's-1.jsonl', 'edit 需先 read_file：/p/a.ts')
    // 干扰项：另一处的坑更显眼（在**别的**目录里）。扫错地方就会挖到它
    await 造会话(join(根, 'elsewhere'), 's-x.jsonl', '权限拒绝：bash 命令试图逃逸工作目录')
    await 造会话(join(根, 'elsewhere'), 's-y.jsonl', '权限拒绝：bash 命令试图逃逸工作目录')

    const { 面板, 现态 } = 造面板({ logFile: 当前日志 })
    面板.lessons()
    const 屏 = await 等回填(现态)
    expect(屏.title).toBe('教训候选')
    expect(屏.note).toContain('扫 2 份会话')
    expect(屏.all).toHaveLength(1)
    expect(屏.all[0]!.label).toContain('没读过的文件')
    expect(屏.all[0]!.describe).toContain('read_file')
    expect(JSON.stringify(屏.all), '★ 扫到别处去了').not.toContain('权限拒绝')
  })

  it('先开面板再扫（读几十份 JSONL 不能让面板空着等）', async () => {
    const 根 = await 临时目录()
    await 造会话(根, 's-1.jsonl', 'x')
    const { 面板, 帧 } = 造面板({ logFile: join(根, 's-1.jsonl') })
    面板.lessons()
    expect(帧[0]!.title).toBe('教训候选')
    expect(帧[0]!.note).toBe('正在扫会话日志…')
    expect(帧[0]!.all).toEqual([])
  })

  it('★ 回填按标题认领：期间用户 Esc 掉 ⇒ 旧候选不把面板重新弹出来', async () => {
    const 根 = await 临时目录()
    await 造会话(根, 's-1.jsonl', 'edit 需先 read_file：/p/a.ts')
    await 造会话(根, 's-2.jsonl', 'edit 需先 read_file：/p/b.ts')
    const { 面板, 现态, 置空 } = 造面板({ logFile: join(根, 's-1.jsonl') })
    面板.lessons()
    置空()
    await new Promise((r) => setTimeout(r, 30))
    expect(现态()).toBeNull()
  })

  it('回填只喂给 intent=lesson 的面板（另开了一个面板就不许覆盖它）', async () => {
    const 根 = await 临时目录()
    await 造会话(根, 's-1.jsonl', 'edit 需先 read_file：/p/a.ts')
    await 造会话(根, 's-2.jsonl', 'edit 需先 read_file：/p/b.ts')
    const { 面板, 现态, 置 } = 造面板({ logFile: join(根, 's-1.jsonl') })
    面板.lessons()
    // 用户把它换成了另一个 info 面板（`/status` 那种）——回来的教训不许盖掉它。
    // 两份内容的**条目数与 note 都不同**：否则「有没有被覆盖」在两份上读数一样（判据被别处兜住）
    置(openDialog('info', '会话状态', [
      { label: '模型', describe: 'm', value: '' },
      { label: '会话', describe: 's1', value: '' },
    ], '这份面板自己的注释'))
    await new Promise((r) => setTimeout(r, 30))
    expect(现态()!.title).toBe('会话状态')
    expect(现态()!.note, '★ note 还是它自己的（教训那份「扫 N 份」没盖上来）').toBe('这份面板自己的注释')
    expect(现态()!.all).toHaveLength(2)
  })
})

/**
 * 采纳动作（刀77）：`/lessons` 从只读面板变成**可采纳的 select 面板**。
 *
 * 为什么形态必须换：`info` 面板不画光标（`dialog.ts` 头注：摆一个点不动的高亮行等于假入口）。
 * 有「回车采纳哪一条」这个动作，就必须有可移动的光标——否则用户不知道 Enter 会落到哪里。
 */
describe('采纳（刀77）：面板形态、光标、空态不入口', () => {
  /** 造一个「已经回填好」的教训面板（模拟 `lessons()` 的第二步）。 */
  function 回填面板(造: ReturnType<typeof 造面板>, items: { label: string; describe: string; value: string }[], note = '扫 2 份会话') {
    造.置(openDialog('select', '教训候选', items, note, 'lesson'))
    return 造.现态()!
  }

  it('★ `/lessons` 开的是 select + intent=lesson（有采纳动作就必须有光标）', async () => {
    const 根 = await 临时目录()
    await 造会话(根, 's-1.jsonl', 'edit 需先 read_file：/p/a.ts')
    await 造会话(根, 's-2.jsonl', 'edit 需先 read_file：/p/b.ts')
    const 造 = 造面板({ logFile: join(根, 's-1.jsonl') })
    造.面板.lessons()
    const 屏 = await 等回填(造.现态)
    expect(屏.kind).toBe('select')
    expect(屏.intent).toBe('lesson')
    // 候选的 `value` 是签名：采纳时按它重挖，而不是靠序号（序号会因日志新增错位）
    expect(屏.all[0]!.value).toContain('edit 需先 read_file')
  })

  it('★ 回车采纳光标那一条：签名交给装配方，回执原样进消息区，面板随即关掉', async () => {
    const 造 = 造面板({ logFile: '/x/.daluo/sessions/s-1.jsonl' })
    const 屏 = 回填面板(造, [候选()].map((c) => ({ label: '序', describe: 'd', value: c.signature })))
    造.面板.acceptLesson(屏)
    expect(造.现态(), '面板没关：回执会出现在一个看不见的地方').toBeNull()
    await new Promise((r) => setTimeout(r, 5))
    expect(造.采纳记录).toEqual(['edit 需先 read_file：<path>'])
    expect(造.回执).toEqual(['已采纳 edit 需先 read_file：<path>'])
  })

  it('失败如实说（`没采纳成：` + 原因），不假装成功', async () => {
    const 造 = 造面板({
      logFile: '/x/.daluo/sessions/s-1.jsonl',
      采纳教训: () => Promise.resolve({ ok: false as const, error: '写不进 CLAUDE.md：EROFS——原样没动' }),
    })
    const 屏 = 回填面板(造, [{ label: '序', describe: 'd', value: 'sig-1' }])
    造.面板.acceptLesson(屏)
    await new Promise((r) => setTimeout(r, 5))
    expect(造.回执).toEqual(['没采纳成：写不进 CLAUDE.md：EROFS——原样没动'])
  })

  it('★ 空态项不是入口：`value` 是空串（没挖到 / 扫不动）时按了也不调采纳', async () => {
    const 造 = 造面板({ logFile: '/x/.daluo/sessions/s-1.jsonl' })
    const 屏 = 回填面板(造, lessonsItems(报告([], { files: 3, failures: 0, sessionsSkipped: 0 })))
    造.面板.acceptLesson(屏)
    await new Promise((r) => setTimeout(r, 5))
    expect(造.采纳记录, '★ 空态行被当成候选往下走了').toEqual([])
    expect(造.回执).toEqual([])
  })
})
