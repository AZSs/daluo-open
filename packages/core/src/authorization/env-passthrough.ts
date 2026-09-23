/**
 * 授权账本 → 子进程环境（S-01 的**真消费方**之一，`spec/authorization.md`）。
 *
 * **为什么需要这一层**：授权对象化最怕的是「账本上写着已授权，实际什么也没发生」——那就是装饰。
 * `env` 类别的**唯一效果**是「名字命中敏感模式的变量**可以**传给子进程」（S-07 的逃生门），
 * 所以这里必须真的把它接到 `env-scrub.ts` 的接缝上，并有判据**真跑子进程**看得到/看不到。
 *
 * **fail-closed**：设置文件存在但读不出来 ⇒ **一个也不放行**（宁可少放，不可静默多放——
 * 脱敏那条路的缺省必须是不放行，与 `restoreMemoryStores` 的同一口径）。
 */
import { setEnvPassthroughSource } from '../agent/env-scrub.ts'
import { globalSettingsFile, readAuthorizationFile } from '../session/project-paths.ts'
import { authorizationView, evaluateAuthorization, targetFromKey, type AuthorizationView } from './ledger.ts'

/** 账本里 `env:` 对象中**当前放行**的那些变量名（跨持久/会话两层去重，排序稳定便于判据）。 */
export function grantedEnvNames(view: AuthorizationView): string[] {
  const 键 = [...new Set([...Object.keys(view.persistent), ...Object.keys(view.session ?? {})])]
    .filter((k) => k.startsWith('env:'))
    .sort()
  const out: string[] = []
  for (const key of 键) {
    const target = targetFromKey(key)
    if (target.kind !== 'env') continue
    if (evaluateAuthorization(view, target).allowed) out.push(target.name)
  }
  return out
}

/**
 * 装配授权面（**单点**）：读用户设置 → 装接缝。
 * 返回 `granted`（当前放行的变量名）与 `unreadable`（是否 fail-closed 触发），供日志/判据使用。
 */
export function installEnvPassthroughFromSettings(
  file: string = globalSettingsFile(),
): { granted: string[]; unreadable: boolean } {
  const 读 = readAuthorizationFile(file)
  if (读.kind === 'unreadable') {
    setEnvPassthroughSource(() => [])
    return { granted: [], unreadable: true }
  }
  const view = authorizationView(读.kind === 'ok' ? 读.authorizations : undefined)
  const granted = grantedEnvNames(view)
  setEnvPassthroughSource(() => granted)
  return { granted, unreadable: false }
}
