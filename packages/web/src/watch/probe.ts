/**
 * `/file-version` 探针（变更条的判定）与变更条文案。
 *
 * **判定本身在 `core/version.ts`**（逐字移植旧页 `version-core`，`page.js:7388-7400`；判据在
 * `packages/web/test/core/version.test.ts`）。端点：`GET /file-version?path=<相对路径>`
 * （`packages/server/src/server.ts:2407-2421` → `statWorkspaceVersion`，`files.ts:253-267`）：
 * - 200 ⇒ `{ version: mtimeMs, size }`，`version` 与 `/file` 页回的 `version` 比；
 * - 404 ⇒ `{ error, code: 'not-found' }` ⇒ 文件**不在了**（能立刻判 `gone`）；
 * - 其它非 200 / 网络错 / 版本没拿到 ⇒ **无法判断**，不许当成「没变」。
 *
 * 旧页把 `unknown` 静默吞掉（`page.js:7447` catch 注释「探不到就算了」）；本任务要求
 * 「失败不许当没变」⇒ `unknown` 出一枚**无法判断**的条（带服务端原话），见 `changeBarOf`。
 */
import { probeVerdict as probeVerdictRaw } from '../core/version.ts'

export type ProbeVerdict = 'same' | 'changed' | 'gone' | 'unknown'

const probeVerdictCore = probeVerdictRaw as (
  status: number,
  version: unknown,
  loadedVersion: unknown,
) => ProbeVerdict

/**
 * 探针响应 → 四档（`same` / `changed` / `gone` / `unknown`）。语义上「变了没有」是三态
 * （变了 / 没变 / 无法判断），`gone` 是「变了」里**文件没了**的那一变体（要求单独画文案，
 * 文案里说清「下面还是你打开时的那份」，所以不能并进 `changed`）。
 *
 * `loadedVersion` 是打开这份内容时 `/file` 页回的 `version`（没拿到就别比，旧页同款 `unknown`）。
 */
export function probeOutcome(status: number, version: unknown, loadedVersion: number): ProbeVerdict {
  return probeVerdictCore(status, version, loadedVersion)
}

/** 探针失败时页面手上有的东西（从 `lib/api.ts` 的 `ApiError` 或任意异常翻过来）。 */
export interface ProbeFailure {
  /** HTTP 状态；网络层失败没有这个（`undefined`）。 */
  status?: number
  /** 服务端给的 `error` 原文 / 客户端异常 message。 */
  message: string
  /** 服务端给的 `code`（决策 5 的 `spec/web-files.md:84`）。 */
  code?: string
}

export interface ProbeFailureOutcome {
  verdict: 'gone' | 'unknown'
  /** `unknown` 时要显示的原因（服务端原话 + code）；`gone` 时为空串。 */
  reason: string
}

/** 探针失败 → 能画的那两档：404 是「真没了」，其余一律「无法判断」。 */
export function probeFailureOutcome(failure: ProbeFailure): ProbeFailureOutcome {
  if (failure.status === 404) return { verdict: 'gone', reason: '' }
  const message = failure.message !== '' ? failure.message : '探针没回话'
  const base = failure.status === undefined ? message : `HTTP ${failure.status}：${message}`
  return {
    verdict: 'unknown',
    reason: failure.code === undefined || failure.code === '' ? base : `${base}（${failure.code}）`,
  }
}

/** 变更条文案（前两条与旧页 `showChanged` 逐字同，`page.js:7421-7425`）。 */
export const CHANGED_BAR_TEXT = '文件已更新，当前显示为旧内容。'
export const GONE_BAR_TEXT = '文件不在了（可能被删或改名），下面还是你打开时的那份。'

export function unknownBarText(reason: string): string {
  return `无法判断文件是否变了：${reason}——下面还是你打开时读到的那份。`
}

export interface ChangeBar {
  verdict: 'changed' | 'gone' | 'unknown'
  text: string
  /** 只有「确实变了/没了」才给重新载入按钮；无法判断时不给（点了也判不出来）。 */
  canReload: boolean
}

/** 判定 → 变更条；`same` 返回 `null`（不画，旧页同款）。 */
export function changeBarOf(verdict: ProbeVerdict, reason = ''): ChangeBar | null {
  if (verdict === 'changed') return { verdict: 'changed', text: CHANGED_BAR_TEXT, canReload: true }
  if (verdict === 'gone') return { verdict: 'gone', text: GONE_BAR_TEXT, canReload: true }
  if (verdict === 'unknown') {
    return { verdict: 'unknown', text: unknownBarText(reason === '' ? '原因不明' : reason), canReload: false }
  }
  return null
}
