/**
 * 截帧（scratch，不进仓库判据）：真 pty 起 TUI，跑一轮**带工具调用 + markdown 答案**的回合，
 * 把最后一帧原样（含 ANSI）写到文件，交给 `.scratch/ansi2png.py` 画成图看。
 *
 * 用法：node .scratch/tui-shot.mjs <out.ansi> [场景] [cols] [rows]
 *   场景：turn（默认，跑一轮后停在空闲） / slash（补全菜单打开） / status（`/status` 面板）
 *         / model（`/model` 选择器） / help（`?` 帮助面板） / running（回合进行中）
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const OUT = process.argv[2] ?? '/tmp/daluo-frame.ansi'
const 场景 = process.argv[3] ?? 'turn'
const COLS = Number(process.argv[4] ?? 100)
const ROWS = Number(process.argv[5] ?? 32)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 答案：故意把 markdown 的常见块都用上（标题/列表/粗体/行内码/代码块），好判排版。 */
const 答案 = [
  '## 排查结论',
  '',
  '缓存失效的根因在 **key 的构造**：`hash(cwd + prompt)` 把工作目录拼进去了，',
  '于是同一句话在不同目录下算出两个 key。',
  '',
  '- 第一处：`packages/core/src/cache/key.ts:41`',
  '- 第二处：同一份逻辑在 `server.ts` 里又抄了一遍',
  '',
  '```ts',
  'export function cacheKey(cwd: string, prompt: string): string {',
  '  return hash(prompt) // 不再拼 cwd',
  '}',
  '```',
  '',
  '改完记得跑一次 `npm test`。',
].join('\n')

/** 独立进程里的最小 OpenAI 形状 mock：第一次回工具调用，第二次回流式 markdown 答案。 */
function startMock() {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if ((req.url ?? '').endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'm' }, { id: 'strong-9' }, { id: 'glm-5.3' }] }))
        return
      }
      const 有工具结果 = (() => { try { return JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { return false } })()
      if (body.includes('outcome') && body.includes('approve|deny|review')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"outcome":"approve","reason":"只读"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
        return
      }
      if (!有工具结果) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '先看一下缓存 key 是怎么算的',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 场景 === 'tail'
                // 刀91 取证：一条**结论在末尾**的输出（头 5 行全是进度噪声，失败摘要压在最后）
                ? "printf 'RUN v3.2.7\\n'; seq 1 20; printf '\\nFAIL test/a.test.ts > 缓存 key\\nAssertionError: expected 2 to be 1\\n\\nTests 1 failed | 120 passed\\n'"
                : "printf 'LINE-%s\\n' $(seq 1 9)" }) } }],
            },
            finish_reason: 'tool_calls',
          }],
          usage: { prompt_tokens: 5, completion_tokens: 5 },
        }))
        return
      }
      if (场景 === 'running') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"choices":[{"index":0,"delta":{"content":"慢"}}]}\n\n'); return }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const 帧 = (d) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason: null }] })}\n\n`
      res.write(帧({ reasoning_content: '先看 key 的构造，再看调用点。\n' }))
      for (const 段 of 答案.match(/[\s\S]{1,24}/g) ?? []) res.write(帧({ content: 段 }))
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1234, completion_tokens: 567 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ port: server.address().port, close: () => server.close() })))
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-shot-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-shot-home-'))
  const mock = await startMock()
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: COLS, rows: ROWS, cwd,
    env: {
      PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', XDG_CONFIG_HOME: join(home, '.config'),
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`, DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
    },
  })
  let out = ''
  term.onData((d) => { out += d })
  const 屏 = () => out.slice(out.lastIndexOf('\x1b[?2026h'))
  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (pred(屏())) return; await sleep(50) }
    throw new Error(`等不到「${label}」；末帧：${JSON.stringify(屏().slice(-500))}`)
  }
  try {
    await waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
    if (场景 === 'running') {
      term.write('看一下缓存 key'); await sleep(300); term.write('\r')
      await waitFor((s) => s.includes('运行中'), 15_000, '运行中')
    } else if (场景 === 'slash') {
      term.write('先看一下缓存 key'); await sleep(200); term.write('\r')
      await waitFor((s) => s.includes('干完了'), 40_000, '答案').catch(() => undefined)
      await sleep(1200); term.write('/'); await sleep(600)
    } else if (['status', 'model', 'help'].includes(场景)) {
      term.write('看一下缓存 key'); await sleep(300); term.write('\r')
      await waitFor((s) => s.includes('排查结论'), 40_000, '答案')
      await sleep(900)
      const 命令 = { status: '/status', model: '/model', help: '?' }[场景]
      term.write(命令); await sleep(400)
      if (场景 !== 'help') { term.write('\r'); await sleep(1200) } else await sleep(900)
      if (场景 === 'model') { await sleep(300); term.write('s'); await sleep(400) }
    } else if (场景 === 'draft') {
      // 多行草稿（刀90b 取证用）：Ctrl+J 换行，看输入区从 1 行长到 3 行时版式怎么走。
      term.write('看一下缓存 key'); await sleep(300); term.write('\r')
      await waitFor((s) => s.includes('排查结论'), 40_000, '答案')
      await sleep(900)
      term.write('第一行：把这段逻辑重构成小函数，并且补上测试'); await sleep(200)
      term.write('\n'); await sleep(200)
      term.write('第二行：顺便看一下 cacheKey 的 cwd 参数是不是多余的'); await sleep(200)
      term.write('\n'); await sleep(200)
      term.write('第三行：跑完记得 npm test')
      await sleep(600)
    } else {
      term.write('看一下缓存 key 是怎么算的，为什么换个目录就失效'); await sleep(400); term.write('\r')
      await waitFor((s) => s.includes('排查结论'), 40_000, '答案')
      await sleep(1200)
    }
    // 写两份：**整流**（所有历史帧，`ansi2png.py` 按光标/擦除语义回放它才是真屏）与**末帧**（diff，
    // 只留作快查）。注意末帧是**变化行的差量**，别直接拿它当整屏判版式。
    await writeFile(`${OUT}.stream`, out, 'utf8')
    await writeFile(OUT, 屏(), 'utf8')
    console.log(`✓ 场景 ${场景}：末帧 ${屏().length} 字节 → ${OUT}；整流 ${out.length} 字节 → ${OUT}.stream`)
    // 顺带把末帧去色后打一份文本，便于快速对照
    const 文本 = 屏().replace(/\u001b\[[0-9;?]*[A-Za-z]/g, (m) => (m.endsWith('H') || m.endsWith('f') ? '\n' : ''))
    await writeFile(`${OUT}.txt`, 文本, 'utf8')
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
