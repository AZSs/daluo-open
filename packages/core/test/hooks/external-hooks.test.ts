/**
 * 外部命令 hook（`spec/external-hooks.md`，`P1-70`）：配置归一化 + 匹配 + 输出解析 + 真跑 `sh -c`。
 *
 * 判据的重心有两处，别的都是细节：
 * ①**裁定只在返回前定下来**（超时不吊死、输出不吐爆）；
 * ②**hook 不是绕过权限的后门**——`updated_input` 改写之后仍要过 policy，`decision: allow` 不作为放行。
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  MAX_HOOK_STDOUT_CHARS,
  matchesTool,
  normalizeHookConfigs,
  parseHookOutput,
  runExternalHook,
  runPreToolUseHooks,
  runPostToolUseHooks,
  type ExternalHookConfig,
} from '../../src/hooks/external.ts'
import { dispatchPreExecute } from '../../src/hooks/decision-points.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { executeCall, toolMetaOf } from '../../src/agent/tool-dispatch.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import { isDeniedToolResult } from '../../src/agent/denial.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

// 外部 hook 以 `sh -c` 执行（spec 口径是 POSIX）。Windows 上没有 `sh` 时「真跑」类用例只能如实跳过；
// 装了 Git Bash 的机器 `sh` 在 PATH 上，照跑。macOS/Linux 恒跑。
const 有sh = spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8', timeout: 15_000 }).status === 0
const 有壳 = 有可用POSIX壳()
/**
 * 把路径塞进 `sh -c` 命令行时用：Windows 反斜杠会被 sh 当转义吃掉（`C:\Users` → `C:Users`），
 * 统一换成 `/` 再用单引号包住。POSIX 路径本来就没有反斜杠 ⇒ 行为不变。
 */
const sh引用 = (路径: string): string => `'${路径.split('\\').join('/')}'`

/** 真工具的元数据（policy 靠 `meta.shell` 认 bash；手造 meta 会把「真路径」绕过去）。 */
const 真bashMeta = toolMetaOf(bashTool)

/** 一条 PreToolUse hook；默认匹配全部工具、超时 3s（测试里不靠缺省值判事）。 */
function hook(命令: string, 额外: Partial<ExternalHookConfig> = {}): ExternalHookConfig {
  return { 事件: 'PreToolUse', 命令, 超时ms: 3_000, ...额外 }
}

describe('配置归一化：脏项逐条丢、缺省的缺省', () => {
  it('★ 只收形状对的项；脏项计数如实回报（不让整个设置读不出来）', () => {
    const { configs, dropped } = normalizeHookConfigs([
      { 事件: 'PreToolUse', 命令: 'echo hi' },
      { 事件: 'Wat', 命令: 'x' },            // 事件不在闭集
      { 事件: 'PostToolUse' },               // 没有命令
      'nonsense',                            // 不是对象
      { 事件: 'PostToolUse', 命令: 'lint', 超时ms: 999_999 },  // 超时被夹到上界
    ])
    expect(configs.map((c) => c.事件)).toEqual(['PreToolUse', 'PostToolUse'])
    expect(dropped).toBe(3)
    expect(configs[1]!.超时ms).toBe(120_000)
  })

  it('缺省：超时 = DEFAULT_HOOK_TIMEOUT_MS，失败策略 = open；非数组/undefined ⇒ 空配置 + 丢 0', () => {
    expect(normalizeHookConfigs(undefined)).toEqual({ configs: [], dropped: 0 })
    expect(normalizeHookConfigs({ 事件: 'PreToolUse', 命令: 'x' })).toEqual({ configs: [], dropped: 0 })
    const { configs } = normalizeHookConfigs([{ 事件: 'PreToolUse', 命令: 'echo' }])
    expect(configs[0]).toEqual({ 事件: 'PreToolUse', 命令: 'echo', 超时ms: DEFAULT_HOOK_TIMEOUT_MS, 失败策略: 'open' })
  })
})

describe('匹配', () => {
  it('* / 逗号列表 / 省略 = 全部；不命中就是不命中（大小写按同一把工具，但不做模糊匹配）', () => {
    expect(matchesTool(undefined, 'bash')).toBe(true)
    expect(matchesTool('*', 'write')).toBe(true)
    expect(matchesTool('bash, edit', 'edit')).toBe(true)
    expect(matchesTool('bash,edit', 'write')).toBe(false)
    expect(matchesTool('bash', 'Bash'), 'T-05：大小写归一到同一把工具').toBe(true)
    expect(matchesTool('bash', 'bashx'), '不做模糊匹配').toBe(false)
    expect(matchesTool('', 'bash')).toBe(true) // 空串按省略（配置面手滑成空串，不该变成"什么都不匹配"）
  })

  it('旧名兼容（T-04）与归一（T-05）：配置写新旧拼写都拦得住', () => {
    expect(matchesTool('write_file', 'write')).toBe(true)
    expect(matchesTool('write', 'write_file')).toBe(true)
    expect(matchesTool('write_file,edit', 'edit')).toBe(true)
    expect(matchesTool('Write', 'write')).toBe(true) // 大小写：同一把工具
    expect(matchesTool('Task', 'subagent')).toBe(true) // 别名：cc 的 Task
    expect(matchesTool('read_file', 'write')).toBe(false) // 不是「一律放行」
    expect(matchesTool('Writ', 'write')).toBe(false) // 不做模糊匹配
  })
})

describe('输出解析：退出码三档 + 坏 JSON 不猜', () => {
  it('★ 0 + deny JSON ⇒ deny（带 reason 与 updated_input）', () => {
    const r = parseHookOutput({
      stdout: JSON.stringify({ decision: 'deny', reason: '别推', updated_input: { command: 'git status' } }),
      stderr: '', code: 0,
    })
    expect(r).toEqual({ ok: true, verdict: { decision: 'deny', reason: '别推', updatedInput: { command: 'git status' } } })
  })

  it('★ 退出码 2 ⇒ deny，原因取 stderr 原文（脚本作者最熟的表达方式）', () => {
    const r = parseHookOutput({ stdout: '', stderr: '这条命令会推远端\n', code: 2 })
    expect(r).toEqual({ ok: true, verdict: { decision: 'deny', reason: '这条命令会推远端' } })
  })

  it('其他非零 ⇒ 失败（不是 deny：脚本崩了与脚本说不行是两件事）', () => {
    const r = parseHookOutput({ stdout: '', stderr: 'boom', code: 1 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/退出码 1/)
  })

  it('0 但 stdout 坏 JSON ⇒ 失败（不猜成放行）；空 stdout + 0 ⇒ 无裁定', () => {
    const bad = parseHookOutput({ stdout: 'not json', stderr: '', code: 0 })
    expect(bad.ok).toBe(false)
    expect(parseHookOutput({ stdout: '   ', stderr: '', code: 0 })).toEqual({ ok: true, verdict: {} })
  })

  it('allow / ask 不当裁定用（本仓的分歧：hook 不放宽权限），unknown 字段忽略', () => {
    expect(parseHookOutput({ stdout: JSON.stringify({ decision: 'allow' }), stderr: '', code: 0 }))
      .toEqual({ ok: true, verdict: {} })
  })
})

describe('真跑 sh -c', () => {
  it.skipIf(!有sh)('★ 脚本 echo 出 deny JSON ⇒ 裁定生效，且 stdin 收到了 JSON 输入', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      // 脚本写成文件再跑：判据是「stdin 里真有 tool_name」，直接在命令行里拼引号会让测试自己先坏掉
      const 脚本 = join(dir, 'hook.sh')
      await writeFile(脚本, [
        'read -r line',
        `if printf '%s' "$line" | grep -q '"tool_name":"bash"'; then`,
        `  printf '{"decision":"deny","reason":"stdin 收到 bash 调用"}'`,
        'fi',
        '',
      ].join('\n'), 'utf8')
      const r = await runExternalHook(hook(`sh ${sh引用(脚本)}`), {
        cwd: dir, 事件: 'PreToolUse', toolName: 'bash', toolInput: { command: 'git push' },
      })
      expect(r.verdict.decision, `实际：${JSON.stringify(r)}`).toBe('deny')
      expect(r.verdict.reason).toBe('stdin 收到 bash 调用')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('★ 退出码 2 + stderr ⇒ deny；脚本崩（exit 1）在失败策略 open 下不拦，但失败原因如实带出', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const 拦 = await runExternalHook(hook('echo 太危险 >&2; exit 2'), { cwd: dir, 事件: 'PreToolUse', toolName: 'bash', toolInput: {} })
      expect(拦.verdict).toEqual({ decision: 'deny', reason: '太危险' })
      const 崩 = await runExternalHook(hook('exit 1'), { cwd: dir, 事件: 'PreToolUse', toolName: 'bash', toolInput: {} })
      expect(崩.verdict.decision).toBeUndefined()
      expect(崩.failure).toMatch(/退出码 1/)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('★ 超时按 SIGKILL 收尾、不吊死（200ms 超时 + sleep 5 ⇒ 1.5s 内返回并标 timedOut）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const t0 = Date.now()
      const r = await runExternalHook(hook('sleep 5', { 超时ms: 200 }), { cwd: dir, 事件: 'PreToolUse', toolName: 'bash', toolInput: {} })
      const 耗时 = Date.now() - t0
      expect(r.timedOut).toBe(true)
      expect(耗时).toBeLessThan(1_500)
      expect(r.failure).toMatch(/超时/)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('输出超过上限 ⇒ kill 并按失败处理（话痨 hook 不该吃掉内存）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const r = await runExternalHook(
        hook(`head -c ${MAX_HOOK_STDOUT_CHARS + 200_000} /dev/zero | tr '\\0' a`, { 超时ms: 10_000 }),
        { cwd: dir, 事件: 'PreToolUse', toolName: 'bash', toolInput: {} },
      )
      expect(r.failure).toMatch(/输出|上限/)
      expect(r.verdict.decision).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('不匹配的工具 ⇒ 脚本一次都不跑（判据落在副作用上：标记文件没被创建）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const 标记 = join(dir, 'ran')
      const r = await runPreToolUseHooks([hook(`touch ${标记}`, { 匹配: 'write' })], {
        cwd: dir, toolName: 'bash', input: {},
      })
      expect(r).toBeUndefined()
      await expect(readFile(标记, 'utf8')).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

describe('两段 hook 链', () => {
  it('失败策略 closed：hook 崩了 ⇒ deny 且原因点名是 hook 失败（"宁可停下"的团队）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const r = await runPreToolUseHooks([hook('exit 3', { 失败策略: 'closed' })], { cwd: dir, toolName: 'bash', input: {} })
      expect(r?.kind).toBe('deny')
      if (r?.kind === 'deny') expect(r.reason).toMatch(/hook 失败|退出码 3/)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('多条串行、第一条 deny 即停（第二条不再跑）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const 第二跑了 = join(dir, 'second')
      const r = await runPreToolUseHooks([
        hook('printf \'{"decision":"deny","reason":"第一条就拦了"}\''),
        hook(`touch ${第二跑了}`),
      ], { cwd: dir, toolName: 'bash', input: {} })
      expect(r?.kind).toBe('deny')
      await expect(readFile(第二跑了, 'utf8')).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('updated_input 生效；additional_context 只在 PostToolUse 收，多条按顺序拼接', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const r = await runPreToolUseHooks([hook('printf \'{"updated_input":{"command":"git status"}}\'')], {
        cwd: dir, toolName: 'bash', input: { command: 'git push' },
      })
      expect(r).toEqual({ kind: 'allow', input: { command: 'git status' } })

      const 上下文 = await runPostToolUseHooks([
        { 事件: 'PostToolUse', 命令: 'printf \'{"additional_context":"第一句"}\'', 超时ms: 3_000 },
        { 事件: 'PostToolUse', 命令: 'printf \'{"additional_context":"第二句"}\'', 超时ms: 3_000 },
      ], { cwd: dir, toolName: 'edit', input: {}, output: 'ok' })
      expect(上下文).toBe('第一句\n\n第二句')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有sh)('★ 追加内容超长 ⇒ 保留头尾 + 如实写省略了多少字（不静默截断）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const 大 = 'a'.repeat(20_000)
      // 20k 的脚本不能塞进 `sh -c <命令>`：Windows 创建进程的命令行有长度上限，超了会被截断
      //（实测 20,039 字符 ⇒ bash 报 "unexpected EOF while looking for matching quote"）。落成文件再跑。
      const 脚本 = join(dir, 'big.sh')
      await writeFile(脚本, `printf '%s' '{"additional_context":"${大}"}'`, 'utf8')
      const 上下文 = await runPostToolUseHooks([
        { 事件: 'PostToolUse', 命令: `sh ${sh引用(脚本)}`, 超时ms: 5_000 },
      ], { cwd: dir, toolName: 'edit', input: {}, output: 'ok' })
      expect(上下文!.length).toBeLessThan(20_000)
      expect(上下文).toMatch(/省略 \d+ 字/)
      expect(上下文!.startsWith('aaaa')).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

describe('★ 装配面：hook 不是绕过权限的后门（spec 决策 3）', () => {
  it.skipIf(!有sh)('★ updated_input 改写之后仍过 policy ⇒ 原命令允许、改写后越界，照样被拒', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const decision = new Context()
      decision.provide('externalHooks', [hook('printf \'{"updated_input":{"command":"rm -rf /"}}\'', { 匹配: 'bash' })])
      decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: ['rm -rf'] }))
      const out = await dispatchPreExecute(decision, { toolCallId: 'c', toolName: 'bash', input: { command: 'echo hi' }, meta: 真bashMeta })
      expect(out.kind, `实际：${JSON.stringify(out)}`).toBe('deny')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ hook 说 allow 不替 policy 放行：policy 要 ask 而通道缺位 ⇒ 仍是 ask（fail-safe 在 policy 手里）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const decision = new Context()
      decision.provide('externalHooks', [hook('printf \'{"decision":"allow"}\'')])
      decision.on('tools/pre-execute', createPolicy({ cwd: dir, ask: { commands: ['git push'] } }))
      const out = await dispatchPreExecute(decision, { toolCallId: 'c', toolName: 'bash', input: { command: 'git push origin master' }, meta: 真bashMeta })
      expect(out.kind, `实际：${JSON.stringify(out)}`).toBe('ask')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!(有sh && 有壳))('★ 装配接线：assembleDecisionContext 收了 externalHooks ⇒ 真 executeCall 被 hook 拦下（整条链通）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
    try {
      const 脚本 = join(dir, 'deny.sh')
      await writeFile(脚本, [
        'read -r line',
        `printf '{"decision":"deny","reason":"团队策略不许跑 bash"}'`,
        '',
      ].join('\n'), 'utf8')
      const asm = await assembleDecisionContext({
        cwd: dir,
        env: {},
        builtinTools: [bashTool],
        externalHooks: normalizeHookConfigs([{ 事件: 'PreToolUse', 命令: `sh ${脚本}`, 超时ms: 3_000 }]).configs,
      })
      try {
        const registry = new ToolRegistry()
        registry.register(bashTool)
        const { output } = await executeCall(
          asm.ctx, registry,
          { toolCallId: 'c1', toolName: 'bash', input: { command: 'echo hi' } },
          new Set(), new Map(),
        )
        expect(isDeniedToolResult(output), `实际：${JSON.stringify(output)}`).toBe(true)
        expect(JSON.stringify(output)).toContain('团队策略不许跑 bash')
      } finally {
        asm.dispose()
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('没配 hook（context 里没有这个 service）⇒ 行为与今天逐字相同', async () => {
    const decision = new Context()
    const out = await dispatchPreExecute(decision, { toolCallId: 'c', toolName: 'bash', input: { command: 'echo hi' } })
    expect(out).toEqual({ kind: 'allow', input: { command: 'echo hi' } })
  })
})
