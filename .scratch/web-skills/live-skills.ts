/**
 * R15/R16/R17 活体验收（真目录 + 真脚本 + 真子进程 + 真策略判定）。
 *
 * 验的是需求原话那件事：「技能随我的代码仓走（`skills/`，git 管理），
 * 而工作目录在别处（`/tmp/wave-analysis/<date>/Bug-<id>`）——脚本还跑得起来」。
 *
 * 跑法：node .scratch/web-skills/live-skills.ts
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { FileSystemSkillProvider, skillRootsFromEnv } from '@daluo/core'
import { createPolicy } from '@daluo/core'
import type { ToolPreExecution } from '../../packages/core/src/hooks/decision-points.ts'

const 跑 = promisify(execFile)

// ① 产品代码仓（技能随仓走）
const 产品仓 = await mkdtemp(join(tmpdir(), 'live-skills-repo-'))
const 技能根 = join(产品仓, 'skills')
const 技能目录 = join(技能根, 'wave-fetch')
await mkdir(技能目录, { recursive: true })
await writeFile(
  join(技能目录, 'SKILL.md'),
  [
    '---',
    'name: wave-fetch',
    'description: >-',
    '  下载并解包 wave 沙箱日志。',
    '  触发场景：(1) 要复现线上问题 (2) 要导出 opencode.db',
    'tags:',
    '  - evidence',
    '  - sandbox',
    'allowed-tools: [bash, read_file]',
    '---',
    '',
    '# wave-fetch',
    '这个技能带一支取证脚本 `fetch.sh`（模型要用 bash 跑它）。',
  ].join('\n'),
)
await writeFile(join(技能目录, 'fetch.sh'), '#!/bin/sh\necho "取证脚本跑了：$*"\necho "cwd=$(pwd)"\n')

// ② 工作目录在**别处**（需求原话的场景）
const 工作区 = await mkdtemp(join(tmpdir(), 'live-skills-ws-'))

console.log(`产品仓=${产品仓}`)
console.log(`技能根=${技能根}`)
console.log(`工作区=${工作区}（技能不在它里面）`)

// ── R17：frontmatter 多行 + 列表真的解析出来了 ──────────────────────────────
const provider = new FileSystemSkillProvider({ cwd: 工作区, home: 工作区, configHome: join(工作区, 'cfg'), extraRoots: [{ dir: 技能根, source: 'product' }] })
const [候选] = await provider.list({ cwd: 工作区 })
console.log(`\n[R17] 发现「${候选?.name}」source=${候选?.source}`)
console.log(`[R17] description=${JSON.stringify(候选?.description)}`)
console.log(`[R17] metadata.tags=${JSON.stringify(候选?.metadata?.tags)}`)
console.log(`[R17] metadata.allowed-tools=${JSON.stringify(候选?.metadata?.['allowed-tools'])}`)
console.log(`[R15] resourceBase=${候选?.resourceBase}`)

// ── R16：策略判定（读/跑放行、写仍拒）──────────────────────────────────────
const 策略 = createPolicy({ cwd: 工作区, forbiddenCommands: [], readOnlyRoots: [技能根] })
const 无白名单 = createPolicy({ cwd: 工作区, forbiddenCommands: [] })
const call = (toolName: string, input: unknown, meta: Record<string, unknown>): ToolPreExecution =>
  ({ toolCallId: 'c1', toolName, input, meta }) as ToolPreExecution
const 脚本 = join(技能目录, 'fetch.sh')

const 跑脚本 = 策略(call('bash', { command: `cd ${技能目录} && sh fetch.sh --date 2026-09-19` }, { readOnly: false, shell: true }))
const 跑脚本裸 = 无白名单(call('bash', { command: `cd ${技能目录} && sh fetch.sh --date 2026-09-19` }, { readOnly: false, shell: true }))
const 读脚本 = 策略(call('read_file', { path: 脚本 }, { readOnly: true, pathScoped: true }))
const 写脚本 = 策略(call('write_file', { path: 脚本, content: 'rm -rf /' }, { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } }))
const 读别处 = 策略(call('read_file', { path: '/etc/passwd' }, { readOnly: true, pathScoped: true }))
const 绝对程序 = 策略(call('bash', { command: `${脚本} --date 2026-09-19` }, { readOnly: false, shell: true }))
const 绝对程序裸 = 无白名单(call('bash', { command: `${脚本} --date 2026-09-19` }, { readOnly: false, shell: true }))

console.log(`\n[R16] bash \`cd <技能目录> && sh fetch.sh\`（配白名单）  → ${跑脚本.kind}`)
console.log(`[R16] 同上（**没配**白名单）                        → ${跑脚本裸.kind} ← 改造前就是这样：拒`)
console.log(`[R16] bash 把技能脚本当**程序**跑（绝对路径，配白名单）→ ${绝对程序.kind}`)
console.log(`[R16] 同上（没配白名单）                            → ${绝对程序裸.kind} ← 逃逸门认得这种写法`)
console.log(`[R16] read_file 技能脚本                            → ${读脚本.kind}`)
console.log(`[R16] **write_file 技能脚本**                        → ${写脚本.kind}（只加读、不加写）`)
console.log(`[R16] read_file /etc/passwd                         → ${读别处.kind}（白名单只覆盖它自己）`)
// 已知**残余**：`sh <绝对路径>` 这种"程序是 sh、路径是参数"的写法，静态逃逸门本来就不看
// （bash-escape.ts 文件头自述"不假装完备"：只看 cd 类目标与绝对路径**程序**）。
// R16 真正的墙是"路径类工具的越界判定 + 沙箱挂载"，不是这个静态门——如实记在 spec 里。
const 残余 = 策略(call('bash', { command: `sh ${脚本} --date 2026-09-19` }, { readOnly: false, shell: true }))
console.log(`[R16] （已知残余）\`sh <绝对路径>\`                        → ${残余.kind}（静态门不看任意参数，改造前同样如此）`)

// ── 真跑一次那个脚本（不是"判定说能跑"，是真跑）────────────────────────────
const { stdout } = await 跑(process.platform === 'win32' ? 'sh' : 'sh', [脚本, '--date', '2026-09-19'], { cwd: 工作区 })
console.log(`\n[真跑] 输出：${JSON.stringify(stdout.trim())}`)

// ── R15：环境变量那条路 ────────────────────────────────────────────────────
// 注意 Windows 上 `isAbsolute('/x')` 是 **true**（Node 的模型里那是"盘符根"，不是相对路径），
// 所以这里只丢掉真正相对的 `relative/ignored`，`/ignored` 会留下——那是 Node 的语义，不是漏洞。
const 从env = skillRootsFromEnv({
  DALUO_SKILL_ROOTS: `${技能根}${process.platform === 'win32' ? ';' : ':'}relative/ignored`,
})
console.log(`\n[R15] DALUO_SKILL_ROOTS 解析 → ${JSON.stringify(从env)}（相对那条被丢掉）`)
