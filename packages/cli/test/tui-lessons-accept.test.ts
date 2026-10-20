/**
 * 采纳的**编排层**（刀77，`spec/tui.md` 第 77 条）：重挖 → 按签名找回候选 → 挑规范文件 → 原子写。
 *
 * 这里全部走注入面（`mine` / `read` / `write` / `exists`），所以判据不必碰真盘、也不必起 TUI；
 * 「真写盘」那一条留给 e2e（真起进程、真改一个临时工作区的 `CLAUDE.md`）。
 *
 * 每条断言都在问同一个问题：**出错时文件有没有被动过**。这个仓的规范文件每轮整份注入 system，
 * 写坏它不是少一条教训，是让 daluo 之后每一轮都按残破的规范干活。
 */
import { describe, expect, it } from 'vitest'
import { 采纳教训, 会话目录Of } from '../src/tui/lessons-accept.ts'
import { 块首, 块尾, 小节标题 } from '../src/tui/lessons-doc.ts'
import type { LessonCandidate, MineReport } from '@daluo/core/internal'

function 候选(覆盖: Partial<LessonCandidate> = {}): LessonCandidate {
  return {
    cue: '要 edit 一个没读过的文件',
    lesson: '先 `read_file` 它再 edit',
    count: 12,
    sessions: 2,
    kind: 'order',
    signature: 'edit 需先 read_file：<路径>',
    evidence: [{ file: 's-1.jsonl', seq: 170, tool: 'edit', error: 'edit 需先 read_file：/p/a.ts' }],
    ...覆盖,
  }
}

function 报告(...候选们: LessonCandidate[]): MineReport {
  return { candidates: 候选们, scanned: { files: 3, failures: 5, sessionsSkipped: 0 } }
}

/** 一个记账式假环境：谁被读了、谁被写了、写了几次——**「没动文件」这件事要能量出来**。 */
function 造环境(初始化: {
  候选们?: LessonCandidate[]
  文件?: Record<string, string>
  mine?: () => Promise<MineReport>
}) {
  const 盘 = new Map(Object.entries(初始化.文件 ?? {}))
  const 写记录: { 路径: string; 内容: string }[] = []
  const 读记录: string[] = []
  const d = {
    mine: async (): Promise<MineReport> => (初始化.mine !== undefined ? 初始化.mine() : 报告(...(初始化.候选们 ?? [候选()]))),
    read: async (路径: string): Promise<string> => {
      读记录.push(路径)
      const v = 盘.get(路径)
      if (v === undefined) throw new Error(`ENOENT: ${路径}`)
      return v
    },
    write: async (路径: string, 内容: string): Promise<void> => {
      写记录.push({ 路径, 内容 })
      盘.set(路径, 内容)
    },
    exists: async (路径: string): Promise<boolean> => 盘.has(路径),
    cwd: '/proj',
    sessionsDir: '/proj/.daluo/sessions',
  }
  return { d, 盘, 写记录, 读记录 }
}

describe('采纳成功：写进 CLAUDE.md 的生成块', () => {
  it('★ 有 CLAUDE.md 就写它（注入顺序里最后那份，冲突以它为准）——回执带路径、行号、怎么回滚', async () => {
    const { d, 盘, 写记录 } = 造环境({
      文件: { '/proj/CLAUDE.md': '# CLAUDE.md\n\n## 三原则\n', '/proj/AGENTS.md': 'codemap 生成的东西\n' },
    })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(写记录).toHaveLength(1)
    expect(写记录[0]!.路径, '★ 写到 AGENTS.md 去了').toBe('/proj/CLAUDE.md')
    expect(r.回执).toContain('CLAUDE.md（第')
    expect(r.回执).toContain('git diff CLAUDE.md')
    expect(r.回执).toContain('删掉 start/end 之间那段即回滚')
    const 新 = 盘.get('/proj/CLAUDE.md')!
    expect(新).toContain(块首)
    expect(新).toContain(小节标题)
    expect(新).toContain('- **要 edit 一个没读过的文件**：先 `read_file` 它再 edit。')
    expect(新).toContain('`/lessons` 里 12 次 / 2 会话')
    expect(新).toContain('s-1.jsonl#170')
    // 原来那份规范一个字节没丢
    expect(新.startsWith('# CLAUDE.md\n\n## 三原则\n')).toBe(true)
  })

  it('只有 AGENTS.md ⇒ 写它（没有 CLAUDE.md 的仓也要能用）', async () => {
    const { d, 写记录 } = 造环境({ 文件: { '/proj/AGENTS.md': '# AGENTS\n' } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(true)
    expect(写记录[0]!.路径).toBe('/proj/AGENTS.md')
  })

  it('两个都没有 ⇒ 报错并不写盘（不擅自新建规范文件——那等于让 daluo 按自造的规范干活）', async () => {
    const { d, 写记录 } = 造环境({})
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('没有 CLAUDE.md / AGENTS.md')
    expect(写记录).toHaveLength(0)
  })
})

describe('幂等：同一条不写第二遍', () => {
  it('★ 已经采纳过 ⇒ 文件一个字节不变、不写盘、回执说「第几行、没重复写」', async () => {
    const 已采纳 = `# CLAUDE.md\n\n${块首}\n${小节标题}\n\n- **要 edit 一个没读过的文件**：先 \`read_file\` 它再 edit。\`/lessons\` 里 4 次 / 2 会话，证据 \`.daluo/sessions/x.jsonl#1\`。\n${块尾}\n`
    const { d, 盘, 写记录 } = 造环境({ 文件: { '/proj/CLAUDE.md': 已采纳 } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(写记录, '★ 重复采纳写了盘').toHaveLength(0)
    expect(盘.get('/proj/CLAUDE.md')).toBe(已采纳)
    expect(r.回执).toContain('已经在 CLAUDE.md 里了（第 6 行）')
    expect(r.回执).toContain('没重复写')
  })
})

describe('每一步失败都不许动文件', () => {
  it('签名在重挖结果里找不到 ⇒ 报「重新 /lessons」，不写盘', async () => {
    const { d, 写记录 } = 造环境({ 候选们: [候选({ signature: '别的签名' })], 文件: { '/proj/CLAUDE.md': '# A\n' } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('不在列表里了')
    expect(写记录).toHaveLength(0)
  })

  it('重挖自己炸了 ⇒ 报「扫会话日志失败」，不写盘（不是「找不到这条」）', async () => {
    const { d, 写记录 } = 造环境({
      文件: { '/proj/CLAUDE.md': '# A\n' },
      mine: async () => { throw new Error('磁盘满了') },
    })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('扫会话日志失败')
    expect(r.error).toContain('磁盘满了')
    expect(写记录).toHaveLength(0)
  })

  it('没有会话目录（`--no-log`）⇒ 挖不到证据就不写（凭空的教训不该进规范）', async () => {
    const { d, 写记录 } = 造环境({ 文件: { '/proj/CLAUDE.md': '# A\n' } })
    const r = await 采纳教训('x', { ...d, sessionsDir: undefined })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('没有会话目录')
    expect(写记录).toHaveLength(0)
  })

  it('文件读不动（权限之类）⇒ 报「读不动 + 没动它」', async () => {
    const { d, 写记录 } = 造环境({ 文件: { '/proj/CLAUDE.md': '# A\n' } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', { ...d, read: async () => { throw new Error('EACCES') } })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('读不动 CLAUDE.md')
    expect(r.error).toContain('没动它')
    expect(写记录).toHaveLength(0)
  })

  it('★ 写不进去 ⇒ 报「写不进 + 原样没动」（这条最要紧：不能让人以为采纳成功）', async () => {
    const 原文 = '# A\n'
    const { d } = 造环境({ 文件: { '/proj/CLAUDE.md': 原文 } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', {
      ...d,
      write: async () => { throw new Error('EROFS') },
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('写不进 CLAUDE.md')
    expect(r.error).toContain('原样没动')
  })

  it('块坏了（有头无尾）⇒ 报错并不写盘（把块算法那条错误原样带上来）', async () => {
    const 坏 = `# A\n${块首}\n- 老的\n`
    const { d, 写记录 } = 造环境({ 文件: { '/proj/CLAUDE.md': 坏 } })
    const r = await 采纳教训('edit 需先 read_file：<路径>', d)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('有开始标记、没有结束标记')
    expect(写记录).toHaveLength(0)
  })
})

describe('两次采纳：块里两条，块尾仍在最后', () => {
  it('★ 第一条新建块、第二条插进块里（不是另起一个新块）', async () => {
    const { d, 盘 } = 造环境({
      候选们: [候选(), 候选({ cue: '接活后想直接改文件', lesson: '先 create 目标', signature: 'no goal', count: 4, sessions: 4 })],
      文件: { '/proj/CLAUDE.md': '# A\n' },
    })
    expect((await 采纳教训('edit 需先 read_file：<路径>', d)).ok).toBe(true)
    expect((await 采纳教训('no goal', d)).ok).toBe(true)
    const 文 = 盘.get('/proj/CLAUDE.md')!
    expect(文.match(new RegExp(块首.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))).toHaveLength(1)
    expect(文.indexOf('先 create 目标')).toBeLessThan(文.indexOf(块尾))
    expect(文.trimEnd().endsWith(块尾)).toBe(true)
  })
})

describe('会话目录口径：日志的 dirname（与 /lessons 同一条）', () => {
  it('空路径 ⇒ undefined（没有目录可扫，别编一个出来）', () => {
    expect(会话目录Of('')).toBeUndefined()
    expect(会话目录Of('/p/.daluo/sessions/s-1.jsonl')).toBe('/p/.daluo/sessions')
  })
})
