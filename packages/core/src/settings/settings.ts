/**
 * 用户级设置（spec/settings.md 决策 1）：命名空间的键值对，落 `<configHome>/settings.json`。
 *
 * **两条与 `user-config.ts` 相反的纪律**，都是踩过才知道要的：
 * ①**保留未知键**——凭证那条路的读写只认已知字段，往同一份文件塞东西会被下一次保存**静默抹掉**，
 *   所以设置另起一个文件；并且这里反过来：未知键（更早/更晚版本、别的工具写的）必须原样留着；
 * ②损坏当空、不抛（与 `loadUserConfig` 同一条容错纪律：手改坏一份设置不该让产品不可用）。
 *
 * 键用点分命名空间（`workspace.activeRoot`），值必须是 JSON 能表达的东西。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const SETTINGS_VERSION = 1

/** 当前活动工作区根（用户「选了哪个项目」的持久化）。 */
export const SETTING_ACTIVE_WORKSPACE_ROOT = 'workspace.activeRoot'
/** 新会话的起点模型（spec/session-model.md 决策 5；显式切换时一并更新）。 */
export const SETTING_MODEL_DEFAULT = 'models.default'
/** 用户显式列的「已知模型」（目录兜底：provider 的 /models 取不到时还能选，spec 决策 2）。 */
export const SETTING_MODELS_KNOWN = 'models.known'
/** 允许浏览/切换的根目录列表（缺省 `[$HOME]`；加宽要有理由，见 spec 决策 2）。 */
export const SETTING_PICKER_ROOTS = 'workspace.pickerRoots'

export interface SettingsFile {
  version: number
  values: Record<string, unknown>
  /** 顶层未知键（原样保留，写回时不丢）。 */
  extra: Record<string, unknown>
}

function emptySettings(): SettingsFile {
  return { version: SETTINGS_VERSION, values: {}, extra: {} }
}

/** 读设置。不存在/损坏/形状不对 → 空设置（**不抛**）。 */
export async function loadSettings(file: string): Promise<SettingsFile> {
  if (!existsSync(file)) return emptySettings()
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return emptySettings()
    const record = raw as Record<string, unknown>
    const values =
      typeof record.values === 'object' && record.values !== null && !Array.isArray(record.values)
        ? { ...(record.values as Record<string, unknown>) }
        : {}
    const extra: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'version' && key !== 'values') extra[key] = value
    }
    return { version: typeof record.version === 'number' ? record.version : SETTINGS_VERSION, values, extra }
  } catch {
    return emptySettings()
  }
}

/** 写设置（保留顶层未知键）。自动建父目录。 */
export async function saveSettings(file: string, settings: SettingsFile): Promise<void> {
  mkdirSync(dirname(file), { recursive: true })
  const out = { ...settings.extra, version: settings.version, values: settings.values }
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 })
}

/** 设一个键（`undefined` = 删掉它）。返回新对象，不改原对象。 */
export function setSetting(settings: SettingsFile, key: string, value: unknown): SettingsFile {
  const values = { ...settings.values }
  if (value === undefined) delete values[key]
  else values[key] = value
  return { ...settings, values }
}

/** 取字符串值：类型不对/空串当**没设**（坏值不静默当成有效值）。 */
export function stringSetting(settings: SettingsFile, key: string): string | undefined {
  const value = settings.values[key]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** 取字符串列表：只保留非空字符串项；一项都没有当没设。 */
export function stringListSetting(settings: SettingsFile, key: string): string[] | undefined {
  const value = settings.values[key]
  if (!Array.isArray(value)) return undefined
  const list = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  return list.length > 0 ? list : undefined
}
