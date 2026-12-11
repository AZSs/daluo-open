/** 授权对象 selector 的唯一解析处（GitHub #117）：--global / --project / --env 至多一个，冲突即 usage error。 */
import type { AuthorizationTarget } from '@daluo/core/internal'

export type SelectorParse =
  | { ok: true; target: AuthorizationTarget; explicit: boolean }
  | { ok: false; error: string }

export interface SelectorParseOptions {
  /** memory 兼容入口只认两类记忆对象。 */
  allowEnv: boolean
  /** `--reason` 是否合法（默认 true；memory show 不接受）。 */
  allowReason?: boolean
  /** 命令自己的布尔开关（show 的 --all/--history，maintain 的 --apply/--json）。 */
  extraBooleanFlags?: readonly string[]
  /** 命令自己的带值参数（maintain 的 --min-age-days/--max-confidence）。 */
  extraValueFlags?: readonly string[]
}

function 带值写法(arg: string, flag: string): boolean {
  return arg === flag || arg.startsWith(`${flag}=`)
}

function 取值(args: readonly string[], i: number, flag: string): { ok: true; value: string; next: number } | { ok: false; error: string } {
  const 当前 = args[i]!
  if (当前.startsWith(`${flag}=`)) {
    const value = 当前.slice(flag.length + 1)
    return value.trim() === '' ? { ok: false, error: `${flag} 缺值` } : { ok: true, value, next: i }
  }
  const value = args[i + 1]
  if (value === undefined || value.trim() === '' || value.startsWith('--')) {
    return { ok: false, error: `${flag} 缺值` }
  }
  return { ok: true, value, next: i + 1 }
}

/**
 * 解析授权对象。显式 selector 至多一个；未识别的 `--*` / 位置参数一律拒绝（不许静默回落 cwd）。
 * 无显式 selector ⇒ 当前目录这个项目（保留既有缺省）。
 */
export function parseAuthorizationTarget(
  args: readonly string[],
  cwd: string,
  opts: SelectorParseOptions,
): SelectorParse {
  let globalCount = 0
  const projects: string[] = []
  const envs: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--global') {
      globalCount += 1
      continue
    }
    if (arg === '--project' || arg.startsWith('--project=')) {
      const r = 取值(args, i, '--project')
      if (!r.ok) return r
      projects.push(r.value)
      i = r.next
      continue
    }
    if (arg === '--env' || arg.startsWith('--env=')) {
      const r = 取值(args, i, '--env')
      if (!r.ok) return r
      envs.push(r.value)
      i = r.next
      continue
    }
    if (opts.extraBooleanFlags?.includes(arg) === true) continue
    const extraValue = opts.extraValueFlags?.find((flag) => 带值写法(arg, flag))
    if (extraValue !== undefined) {
      const r = 取值(args, i, extraValue)
      if (!r.ok) return r
      i = r.next
      continue
    }
    // auth / memory 的写理由都属于本解析器的合法参数；值由调用方消费。
    if ((opts.allowReason ?? true) && (arg === '--reason' || arg.startsWith('--reason='))) {
      const r = 取值(args, i, '--reason')
      if (!r.ok) return r
      i = r.next
      continue
    }
    if (arg.startsWith('--')) return { ok: false, error: `未知选项：${arg}` }
    return { ok: false, error: `多余参数：${arg}` }
  }

  if (!opts.allowEnv && envs.length > 0) {
    return { ok: false, error: 'memory 对象只认 --global 或 --project <路径>（不接受 --env）' }
  }
  const 用了 = (globalCount > 0 ? 1 : 0) + (projects.length > 0 ? 1 : 0) + (envs.length > 0 ? 1 : 0)
  if (用了 > 1) {
    const 收到 = [
      ...(globalCount > 0 ? ['--global'] : []),
      ...(projects.length > 0 ? ['--project'] : []),
      ...(envs.length > 0 ? ['--env'] : []),
    ]
    return { ok: false, error: `对象选择器互斥：--global / --project / --env 只能给一个（收到 ${收到.join('、')}）` }
  }
  if (globalCount > 1) return { ok: false, error: '--global 重复出现（只给一次）' }
  if (projects.length > 1) return { ok: false, error: '--project 重复出现（只给一次）' }
  if (envs.length > 1) return { ok: false, error: '--env 重复出现（只给一次）' }

  if (globalCount === 1) return { ok: true, target: { kind: 'memory', scope: 'global' }, explicit: true }
  if (projects.length === 1) {
    return { ok: true, target: { kind: 'memory', scope: 'project', project: projects[0]!.trim() }, explicit: true }
  }
  if (envs.length === 1) return { ok: true, target: { kind: 'env', name: envs[0]!.trim() }, explicit: true }
  return { ok: true, target: { kind: 'memory', scope: 'project', project: cwd }, explicit: false }
}
