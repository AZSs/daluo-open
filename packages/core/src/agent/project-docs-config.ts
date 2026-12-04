/**
 * 项目规范与**设置面**的接线（`spec/project-docs.md` 决策 4/5/6）。
 *
 * 三件事从设置来：排除模式、外部 include 的授权、额外目录（复用 `permission.readRoots`）。
 * 为什么要单列一个小模块：三处装配（CLI / server / MCP）必须同一口径，各写一份必然漂。
 *
 * **授权域**：`includeExternal` **只认用户级设置**。项目级文件随仓库分发，若它也能授权，
 * 一个恶意仓就能写 `@~/.aws/credentials` 把本机文本读进 prompt。`合并设置` 参数刻意只用于
 * 排除模式与额外目录——那两项被仓库改写不会扩大读取面（Managed 还永不排除）。
 */
import {
  SETTING_PERMISSION_READ_ROOTS,
  SETTING_PROJECT_DOCS_EXCLUDES,
  SETTING_PROJECT_DOCS_INCLUDE_EXTERNAL,
  stringListSetting,
  type SettingsFile,
} from '../settings/settings.ts'

export interface ProjectDocsOptions {
  excludes: string[]
  includeExternal: boolean
  additionalDocDirs: string[]
}

/**
 * 从设置算出加载选项。`用户设置` = `loadSettingsSync(globalSettingsFile)`；
 * `合并设置` = `loadSettingsForProject(...)`（含项目级白名单覆盖）。
 */
export function projectDocsOptions(input: {
  用户设置?: SettingsFile
  合并设置?: SettingsFile
}): ProjectDocsOptions {
  const 用户 = input.用户设置
  const 合并 = input.合并设置 ?? 用户
  return {
    // 授权只看用户级：项目级同名键在这里**被忽略**（不是靠白名单，白名单不拦 is-this-key-present 的读取）
    includeExternal: 用户 !== undefined && 用户.values[SETTING_PROJECT_DOCS_INCLUDE_EXTERNAL] === true,
    excludes: (合并 === undefined ? undefined : stringListSetting(合并, SETTING_PROJECT_DOCS_EXCLUDES)) ?? [],
    additionalDocDirs: (合并 === undefined ? undefined : stringListSetting(合并, SETTING_PERMISSION_READ_ROOTS)) ?? [],
  }
}
