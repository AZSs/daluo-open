import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { npmScriptBody, npmScriptOf, 动作要点 } from '../../src/agent/guardian.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { bashTool } from '../../src/agent/tools/index.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'

/**
 * **确认条上的问句要有对象**（刀61）。
 *
 * 现场：用户贴的那行是 `执行项目自定义 npm 脚本可能运行任意代码或产生副作用，需确认这些脚本的具体内容。`
 * ——那是一整句自然语言，**没写是哪个脚本、要跑什么命令**。用户的原话是「客户都不知道什么问题」。
 * 这句文本本身不是仓里的常量（全仓搜不到），是审查模型每次现生成的 reasoning：同一个命令两次能得
 * 两种说法（`.scratch/daluo-self-review/accept-logs` 里 `node ./check.mjs` 的两次 review 就是两句话）。
 * 所以修法不是「把文案改好看点」，而是**问句的主体换成从调用入参取的硬事实**，模型的疑虑退到末行。
 *
 * 这一组钉住那份事实：命令 / 文件 / 处数 / 脚本正文（按项目里的 `package.json` 现查）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-guardian-facts-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('npmScriptOf：从命令里认出跑的是哪个脚本', () => {
  it.each([
    ['npm run build', 'build'],
    ['pnpm run build', 'build'],
    ['bun run dev', 'dev'],
    ['npm run-script lint', 'lint'],
    ['yarn run build', 'build'],
    ['yarn build', 'build'],
    ['npm test', 'test'],
    ['npm start', 'start'],
    ['FOO=1 BAR=2 npm run build', 'build'],
    ['/usr/local/bin/npm run build', 'build'],
  ])('%s ⇒ %s', (命令, 脚本) => {
    expect(npmScriptOf(命令)).toBe(脚本)
  })

  it.each([
    ['npm install', '安装不是「跑脚本」，谈不到脚本正文'],
    ['npm run', '缺脚本名'],
    ['yarn --version', '旗标不是脚本'],
    ['node ./check.mjs', '不是包管理器'],
    ['', '空命令'],
  ])('%s ⇒ undefined（%s）', (命令) => {
    expect(npmScriptOf(命令)).toBeUndefined()
  })
})

describe('npmScriptBody：按**这个项目**的 package.json 现查脚本正文', () => {
  it('★ 查得到 ⇒ 回来那条真命令（`npm run build` 的正文是项目里写的，不是我们猜的）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'next build', test: 'vitest run' } }), 'utf8')
    expect(await npmScriptBody('npm run build', dir)).toBe('next build')
    expect(await npmScriptBody('npm test', dir)).toBe('vitest run')
  })

  it('★ 查不到就**一个字节都不猜**（没这个脚本 / 没有 cwd / package.json 坏了 / 不存在）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'next build' } }), 'utf8')
    expect(await npmScriptBody('npm run deploy', dir), '没这个脚本').toBeUndefined()
    expect(await npmScriptBody('npm run build', undefined), '没 cwd').toBeUndefined()
    const 坏 = await tempDir()
    await writeFile(join(坏, 'package.json'), '{ 这不是 JSON', 'utf8')
    expect(await npmScriptBody('npm run build', 坏), 'package.json 坏了').toBeUndefined()
    const 空 = await tempDir()
    expect(await npmScriptBody('npm run build', 空), '没有 package.json').toBeUndefined()
  })

  it('脚本体是空白串 ⇒ undefined（确认条上不印一行空的）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { build: '   ' } }), 'utf8')
    expect(await npmScriptBody('npm run build', dir)).toBeUndefined()
  })
})

describe('动作要点：确认条第一段是对象（不是审查模型那句话）', () => {
  it('★ bash + 项目里有这个脚本 ⇒ 两行：要执行什么 + 它在 package.json 里是什么', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'rm -rf dist && tsc' } }), 'utf8')
    const 行 = await 动作要点('bash', { command: 'npm run build', cwd: dir })
    expect(行[0], '第一行就是用户要批的那个动作').toBe('要执行：npm run build')
    expect(行[1], '第二行给的是项目里那份事实（否则「npm run build」四个字对用户没有信息量）').toBe(
      '脚本「build」在 package.json 里是：rm -rf dist && tsc',
    )
  })

  it('查不到脚本正文 ⇒ **只一行**（宁可少一行，不可编一行）', async () => {
    const dir = await tempDir()
    const 行 = await 动作要点('bash', { command: 'npm run deploy', cwd: dir })
    expect(行).toEqual(['要执行：npm run deploy'])
  })

  it('多行命令压成一行（换行会把一条命令读成两条）', async () => {
    const 行 = await 动作要点('bash', { command: 'echo a\nrm -rf dist\n  cp x y' })
    expect(行).toHaveLength(1)
    expect(行[0]).toBe('要执行：echo a rm -rf dist cp x y')
  })

  it('超长命令截断留痕（`…`）', async () => {
    const 行 = await 动作要点('bash', { command: `echo ${'x'.repeat(400)}` })
    expect(行[0]?.endsWith('…')).toBe(true)
    expect(行[0]?.length).toBeLessThan(200)
  })

  it('★ 写 / 改文件 ⇒ 点出**哪个文件**（multiedit 带处数）', async () => {
    expect(await 动作要点('write_file', { path: '/ws/a.md', content: 'x' })).toEqual(['要写文件：/ws/a.md'])
    expect(await 动作要点('edit', { path: '/ws/a.ts', old_string: 'a', new_string: 'b' })).toEqual(['要改文件：/ws/a.ts'])
    expect(await 动作要点('multiedit', { path: '/ws/a.ts', edits: [{}, {}, {}] })).toEqual(['要改文件：/ws/a.ts（3 处）'])
  })

  it('入参里没有 command 也照实说（而不是印一个空对象）', async () => {
    const 行 = await 动作要点('bash', {})
    expect(行[0]).toContain('入参里没有 command')
  })
})

/**
 * **端到端那一环**：`cwd` 真的从 policy 注入的 input 一路传到问句里。
 *
 * 单测能证明 `动作要点` 会查 `package.json`，但不能证明**真循环里它拿得到 cwd**——那取决于
 * `tools/execute` 拿到的 input 是 policy 改写后的那份（`{...input, cwd: 基点}`）。这条用真装配 +
 * 真 runner + `review` 裁决把它钉住：问句第一行是命令本体，第二行是**项目里那条脚本正文**。
 */
describe('真循环：问句里的「项目正文」来自 policy 注入的 cwd', () => {
  it('★ bash 调 `npm run build` ⇒ 问句带出 package.json 里的那行真命令（用户拒绝，命令从未执行）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'tsc -p . && echo BUILT' } }), 'utf8')
    let 审查 = 0
    let 会话轮 = 0
    const fetchMock = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: unknown }
      const 是审查 = JSON.stringify(body).includes('你是安全审查器')
      let message: Record<string, unknown>
      if (是审查) {
        审查 += 1
        message = { role: 'assistant', content: '{"outcome":"review","reason":"项目自定义脚本，内容未知"}' }
      } else {
        会话轮 += 1
        message = 会话轮 === 1
          ? {
              role: 'assistant', content: null,
              tool_calls: [{ id: 'b1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'npm run build' }) } }],
            }
          : { role: 'assistant', content: '好的' }
      }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const 被问: string[] = []
    const asm = await assembleDecisionContext({
      builtinTools: [bashTool], cwd: dir, env: {}, home: dir, quiet: true, guardianLlm: llm,
      guardianConfirm: async (q: string) => { 被问.push(q); return false },
    })
    try {
      await new AgentRunner().run({
        prompt: '构建一下', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision: asm.ctx,
        tools: [...asm.tools], env: { cwd: dir },
      })
    } finally {
      await asm.dispose()
    }
    expect(审查, '真的过了审查（这条判据的前提）').toBe(1)
    const 行 = (被问[0] ?? '').split('\n')
    expect(行[0], '第一行是命令本体').toBe('要执行：npm run build')
    expect(行[1], '★ 第二行是**这个项目**里那条脚本（cwd 从 policy 一路传到问句）').toBe(
      '脚本「build」在 package.json 里是：tsc -p . && echo BUILT',
    )
    expect(行[2], '模型的疑虑排在最后（是补充，不是主体）').toContain('Guardian 的疑虑：项目自定义脚本')
  }, 30_000)
})
