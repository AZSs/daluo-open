/**
 * `/model` 面板的候选合并（spec/tui.md 刀16，规则来自 spec/session-model.md 决策 2；**刀53 加供应商维度**）。
 *
 * **为什么是单独一个模块**：这里的规矩既不在「画面板」也不在「装配会话」那两件事里——
 * ① 当前在用的那个**永远在列表里且在第一位**（否则会出现「当前模型不在可选列表」这种自相矛盾的显示）；
 * ② 候选 = 当前 + **当前提供方**的（声明 + 现探）+ **其他提供方**的（只取声明），按这个次序去重
 *    （声明那份的顺序是用户在界面上排的，探测那份的顺序也是提供方给的——都不该被「排个序」抹掉）；
 * ③ **探不到不是错误**：照样给出能给的，但把原因写进 `note`——「只探到这些」与「就是这些」
 *    对用户是两件事，不给 `note` 就是在让人猜。
 * 放成纯函数，这三条各有一条判据钉着；留在装配闭包里就只能靠起一个真 pty 去验。
 *
 * **为什么只探当前提供方**（刀53 的取舍）：探测是一次 HTTP。开个 `/model` 面板就打 N 个端点是
 * 延迟与失败面的乘法（一家里超时就能让面板空十秒）。所以：当前那家探（它的目录是「现在能用什么」
 * 的主证据），其他家只列**已声明的**模型；别家没声明就说清「去那家声明后再选」，不假装探过。
 */

/** 采纳后要落的那件事：换哪家的哪个模型（`providerId` 只做引用，密钥从不进这条路径）。 */
export interface ModelTarget {
  providerId: string
  model: string
}

export function sameTarget(a: ModelTarget, b: ModelTarget): boolean {
  return a.providerId === b.providerId && a.model === b.model
}

export interface ModelChoice extends ModelTarget {
  /** 显示用的提供方名（缺省是 baseUrl 的 host，用户没起名时至少能分辨是哪家）。 */
  providerName: string
}

export interface ModelChoices {
  /** 候选（已去重；**当前那个永远在里面且排第一**）。 */
  choices: readonly ModelChoice[]
  /** 面板标题下的补充行（来源 / 失败原因 / 范围说明）；空串 = 不画。 */
  note: string
}

/** 一个可用提供方（装配方已滤掉 `enabled === false` 的）。 */
export interface DeclaredProvider {
  id: string
  name: string
  /** 已声明的模型名（顺序即选择器里的顺序）。 */
  models: readonly string[]
}

export interface ModelChoiceSources {
  /** 当前会话在用的那个。 */
  current: ModelChoice
  /** 全部可用提供方（当前那家也在里面）。失败抛，由本函数转成一条备注。 */
  providers: () => Promise<readonly DeclaredProvider[]>
  /** 向 **当前提供方** 现探一次（OpenAI 形状的 `/models`）。失败抛。 */
  probe: () => Promise<readonly string[]>
}

/** 值的编码（`DialogItem.value` 是字符串）：两个字段用一个单元分隔符拼起来，模型名里不可能出现它。 */
const 分隔 = '\u001f'

export function 模型值(t: ModelTarget): string {
  return `${t.providerId}${分隔}${t.model}`
}

/**
 * 解回 `{providerId, model}`；不是本函数编出来的值 ⇒ undefined（面板里不该出现，但别让坏值走到切换那步）。
 *
 * **`providerId` 允许是空串**：纯 env 配置（`DALUO_LLM_*`，CI 与 e2e 常见）里没有「提供方」这个概念，
 * 那时选择项的身份就是「当前这套连接的某个模型」——把它判成坏值会让 `/model` 在那种环境里
 * **一条也切不动**（面板能开、Enter 没反应，最糟的一种「看起来支持」）。
 */
export function 解模型值(v: string): ModelTarget | undefined {
  const at = v.indexOf(分隔)
  if (at < 0) return undefined
  const providerId = v.slice(0, at)
  const model = v.slice(at + 分隔.length)
  return model === '' ? undefined : { providerId, model }
}

export async function modelChoices(源: ModelChoiceSources): Promise<ModelChoices> {
  const 已收: ModelChoice[] = [源.current]
  const 见过 = new Set<string>([模型值(源.current)])
  const 备注: string[] = []
  const 收 = (providerId: string, providerName: string, model: string): void => {
    if (model === '') return
    const 键 = 模型值({ providerId, model })
    if (见过.has(键)) return
    见过.add(键)
    已收.push({ providerId, providerName, model })
  }

  let 提供方们: readonly DeclaredProvider[] = []
  try {
    提供方们 = await 源.providers()
  } catch (error) {
    备注.push(`读用户配置失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const 当前家 = 提供方们.find((p) => p.id === 源.current.providerId)
  const 别家 = 提供方们.filter((p) => p.id !== 源.current.providerId)

  // ① 当前家的声明（顺序是用户排的）
  for (const m of 当前家?.models ?? []) 收(源.current.providerId, 源.current.providerName, m)

  // ② 当前家的现探（它才是「现在能用什么」的主证据）——**读配置失败也照样探**：
  // 探的是手里这个 client 的端点，它有效与否与「配置文件读得出来吗」是两件事
  // （纯 env 配置时根本没有配置文件，那时更得靠探测）。
  {
    try {
      for (const m of await 源.probe()) 收(源.current.providerId, 源.current.providerName, m)
    } catch (error) {
      // 前缀**幂等**：`listModels`（`llm/client.ts`）自己抛的就是 `列模型失败：HTTP 404（GET …）`，
      // 再补一次前缀会变成「列模型失败：列模型失败：HTTP 404」（80 列实帧在 `/model` 面板里读到）。
      // 两个来源各留一条判据在 `tui-models.test.ts`：`HTTP 404`（自带前缀，不重复）/`超时`（补前缀）。
      const 因 = error instanceof Error ? error.message : String(error)
      备注.push(`${因.startsWith('列模型失败：') ? 因 : `列模型失败：${因}`}（下面是当前与已声明的，不是${源.current.providerName}的完整清单）`)
    }
  }

  // ③ 别家只列已声明的（不探：一次开面板不该打 N 个端点）
  const 空别家: string[] = []
  for (const p of 别家) {
    if (p.models.length === 0) 空别家.push(p.name)
    for (const m of p.models) 收(p.id, p.name, m)
  }
  if (空别家.length > 0) {
    备注.push(`${空别家.join('、')} 没有声明模型（探测只对当前供应商做）——在那家的设置里加上模型后才可选`)
  }
  return { choices: 已收, note: 备注.join(' · ') }
}
