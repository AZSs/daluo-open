/**
 * 模型目录的行状态（`spec/web-ui.md` 决策 92，2026-12-06 用户指定 dsh 参考图）。
 *
 * **为什么要单独一个纯模块**：模型清单在服务端是**整表替换**（`POST /provider` 的 `models`），
 * 于是「面板上没摆出来的字段」和「用户没动过的字段」都会在保存那一下被重写。改前就是这么丢的
 * `models[].vision`：选择器保存时只回 `{ name, contextWindowTokens }`，一存就把手写的图片能力抹了。
 * 这里把「一行模型」的形状与所有改动规则钉成纯函数（就能单测），组件只负责画。
 *
 * 三条规则：
 * - **未编辑的字段原样带着走**（`vision` 旧位 / `charsPerToken` 面板不编辑，但不许丢）；
 * - **输入类型至少留一种**（与 dsh 同款：最后一个勾不可取消）——写的是 `inputTypes` 新位；
 * - **行合法性在这里判**（名字空/重复、窗口非正整数）：判据是文案，测试直接盯它。
 */
import type { ModelInputType, ProviderModelData } from './api.ts'

/** 表单里的一行模型。字段形状 = 服务端回的条目（少一个字段就少一份会被抹掉的真相）。 */
export interface 模型行 {
  readonly name: string
  readonly contextWindowTokens?: string
  readonly enabled?: boolean
  readonly vision?: boolean
  readonly inputTypes?: readonly ModelInputType[]
  readonly charsPerToken?: string
}

/** 规范顺序（与 core 的 `MODEL_INPUT_TYPES` 同序；比较/渲染都按它，顺序不是声明的一部分）。 */
const 输入类型序: readonly ModelInputType[] = ['text', 'image']

/** 空行（「添加模型」用）：名字空着交给用户填，合法性由 `模型行问题` 判。 */
export function 空模型行(): 模型行 {
  return { name: '' }
}

/** 服务端条目 → 行。空字符串窗口当没声明（服务端就是用它表示「没写」）。 */
export function 模型行们(models: readonly ProviderModelData[]): 模型行[] {
  return models.map((m) => {
    const 窗口 = m.contextWindowTokens === undefined ? '' : String(m.contextWindowTokens).trim()
    return {
      name: m.name,
      ...(窗口 === '' ? {} : { contextWindowTokens: 窗口 }),
      ...(m.enabled === false ? { enabled: false } : {}),
      ...(m.vision === undefined ? {} : { vision: m.vision }),
      ...(m.inputTypes === undefined ? {} : { inputTypes: [...m.inputTypes] }),
      ...(m.charsPerToken === undefined ? {} : { charsPerToken: m.charsPerToken }),
    }
  })
}

/**
 * 这一行**生效**的输入类型：`inputTypes`（新位）> `vision`（旧位）> 提供方级 `vision` > 文本。
 *
 * 末档是「文本」而不是空列表：没声明的模型照样能读文本（大罗每轮都发文本），面板也不该画出
 * 两个都没勾的空行——那是「一个输入都不支持」，没有这种模型。
 */
export function 生效输入类型(row: 模型行, 提供方能看?: boolean): ModelInputType[] {
  if (row.inputTypes !== undefined && row.inputTypes.length > 0) {
    return 输入类型序.filter((t) => row.inputTypes?.includes(t) === true)
  }
  if (row.vision !== undefined) return row.vision ? ['text', 'image'] : ['text']
  if (提供方能看 !== undefined) return 提供方能看 ? ['text', 'image'] : ['text']
  return ['text']
}

/**
 * 生效的输入类型是从哪一层来的：本行显式声明 / 提供方兜底 / 都没声明（缺省 = 文本）。
 *
 * 为什么面板要显示它：模型行只是勾了一个框，用户没法从勾上看出「这是我自己定的，还是随提供方」。
 * 少了这层，勾上写着「能看图」而实际连着一条声明了「不能看图」的提供方也看不出来。
 */
export function 输入类型来源(row: 模型行, 提供方能看?: boolean): '声明' | '提供方' | '缺省' {
  if (row.inputTypes !== undefined && row.inputTypes.length > 0) return '声明'
  if (row.vision !== undefined) return '声明'
  return 提供方能看 === undefined ? '缺省' : '提供方'
}

/**
 * 切换一行的某个输入类型。
 *
 * **至少留一种**：取消最后一个勾 = 不改（返回原行对象，调用方可以按引用判断「没变」）。
 * 这是 dsh 同款口径，也是唯一说得通的：两个都不勾表示「这个模型什么都不收」。
 * 写出去的是 `inputTypes` 显式声明（盖住旧位 `vision` 与提供方兜底）——与 dsh「显式选择优先」一致。
 */
export function 切换输入类型(row: 模型行, 类型: ModelInputType, 勾上: boolean, 提供方能看?: boolean): 模型行 {
  const 现在 = 生效输入类型(row, 提供方能看)
  const 改后 = 输入类型序.filter((t) => (t === 类型 ? 勾上 : 现在.includes(t)))
  if (改后.length === 0) return row
  return { ...row, inputTypes: 改后 }
}

/** 窗口文字合法吗：空（= 不声明）或正整数。与服务端 `normalizeProviderModels` 同一条口径。 */
export function 窗口合法(text: string): boolean {
  const t = text.trim()
  return t === '' || (/^[0-9]+$/.test(t) && Number(t) > 0)
}

/**
 * 改一行的窗口文字。空 = 不声明（`undefined`），不做格式清洗——**合法性由 `模型行问题` 判**，
 * 这里若静默丢掉非法值，用户会看到自己刚敲的数字消失（服务端就是那么「宽容」的，那不好）。
 */
export function 改窗口(row: 模型行, text: string): 模型行 {
  const t = text.trim()
  return { ...row, contextWindowTokens: t === '' ? undefined : t }
}

export function 改名字(row: 模型行, text: string): 模型行 {
  return { ...row, name: text }
}

/** 启用 = `undefined`（不写这个键），停用 = `false`（配置里留一条、不进选择器）。 */
export function 改启用(row: 模型行, 启用: boolean): 模型行 {
  return { ...row, enabled: 启用 ? undefined : false }
}

export function 加模型行(rows: readonly 模型行[]): 模型行[] {
  return [...rows, 空模型行()]
}

export function 删模型行(rows: readonly 模型行[], at: number): 模型行[] {
  return rows.filter((_row, index) => index !== at)
}

/** 第 `at` 行换成 `next`（其余行**按引用不动**——React 的重画面就限定在这一行）。 */
export function 换行(rows: readonly 模型行[], at: number, next: 模型行): 模型行[] {
  return rows.map((row, index) => (index === at ? next : row))
}

/**
 * 行集合的第一处问题（`null` = 可以保存）。**先报后存的判据**：服务端会静默丢掉坏值
 * （窗口非法 → 这一格没了；名字空 → 整行没了），那不叫校验，叫「你以为存上了」。
 */
export function 模型行问题(rows: readonly 模型行[]): string | null {
  const 见过 = new Set<string>()
  for (const [at, row] of rows.entries()) {
    const 名字 = row.name.trim()
    const 位次 = `第 ${String(at + 1)} 行模型`
    if (名字 === '') return `${位次}：模型 ID 不能为空`
    if (见过.has(名字)) return `${位次}：模型 ID「${名字}」重复了`
    见过.add(名字)
    if (!窗口合法(row.contextWindowTokens ?? '')) return `${位次}：上下文窗口必须是正整数（token 数）`
  }
  return null
}

/**
 * 存盘用的清单：名字去掉首尾空白、不写空字段（与服务端「空字段不落盘」同款），
 * 未编辑的字段（`vision` 旧位 / `charsPerToken`）原样带着走。
 */
export function 保存用模型清单(rows: readonly 模型行[]): ProviderModelData[] {
  return rows.map((row) => ({
    name: row.name.trim(),
    ...(row.contextWindowTokens === undefined ? {} : { contextWindowTokens: row.contextWindowTokens }),
    ...(row.enabled === false ? { enabled: false } : {}),
    ...(row.vision === undefined ? {} : { vision: row.vision }),
    ...(row.inputTypes === undefined ? {} : { inputTypes: [...row.inputTypes] }),
    ...(row.charsPerToken === undefined ? {} : { charsPerToken: row.charsPerToken }),
  }))
}

/**
 * 「获取模型」勾选结果并进现有行：顺序按接口给的清单（与改前同一口径），
 * **已有的行整行保留**（窗口、输入类型、启用、`charsPerToken` 都是用户调过的），只按勾选增删。
 */
export function 合并拉取(rows: readonly 模型行[], 全部: readonly string[], 选中: readonly string[]): 模型行[] {
  const 已选 = new Set(选中)
  const 已有 = new Map(rows.map((row) => [row.name, row]))
  return 全部
    .filter((name) => 已选.has(name))
    .map((name) => 已有.get(name) ?? { name })
}
