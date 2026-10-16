/**
 * `/model` 面板的候选合并（spec/tui.md 刀16，规则来自 spec/session-model.md 决策 2）。
 *
 * **为什么是单独一个模块**：这里的规矩既不在「画面板」也不在「装配会话」那两件事里——
 * ① 当前在用的模型**永远在列表里**（否则会出现「当前模型不在可选列表」这种自相矛盾的显示）；
 * ② 候选 = 当前 + 设置里声明的 + 现探到的，**按这个次序去重**（声明那份的顺序是用户在界面上排的，
 *    探测那份的顺序也是提供方给的——都不该被「排个序」抹掉）；
 * ③ **探不到不是错误**：照样给出前两份，但把原因写进 `note`——「只探到这些」与「就是这些」
 *    对用户是两件事，不给 `note` 就是在让人猜。
 * 放成纯函数，这三条各有一条判据钉着；留在装配闭包里就只能靠起一个真 pty 去验。
 */

export interface ModelChoices {
  /** 候选模型名（已去重；**当前在用的那个永远在里面**）。 */
  models: readonly string[]
  /** 面板标题下的补充行（来源 / 失败原因）；空串 = 不画。 */
  note: string
}

export interface ModelChoiceSources {
  /** 当前在用的模型。 */
  current: string
  /** 用户配置里声明的清单（顺序即选择器里的顺序）。失败抛，由本函数转成一条备注。 */
  declared: () => Promise<string[]>
  /** 向 endpoint 现探一次（OpenAI 形状的 `/models`）。失败抛。 */
  probe: () => Promise<string[]>
}

export async function modelChoices(源: ModelChoiceSources): Promise<ModelChoices> {
  const 次序: string[] = [源.current]
  const 备注: string[] = []
  // 两份来源**各自兜底**：读设置失败不该顺带把探测也废掉（反之亦然）——分开 try 就是为了这个
  try {
    for (const m of await 源.declared()) if (!次序.includes(m)) 次序.push(m)
  } catch (error) {
    备注.push(`读用户配置失败：${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    for (const m of await 源.probe()) if (!次序.includes(m)) 次序.push(m)
  } catch (error) {
    // 前缀**幂等**：`listModels`（`llm/client.ts`）自己抛的就是 `列模型失败：HTTP 404（GET …）`，
    // 再补一次前缀会变成「列模型失败：列模型失败：HTTP 404」（80 列实帧在 `/model` 面板里读到）。
    // 两个来源各留一条判据在 `tui-models.test.ts`：`HTTP 404`（自带前缀，不重复）/`超时`（补前缀）。
    const 因 = error instanceof Error ? error.message : String(error)
    备注.push(`${因.startsWith('列模型失败：') ? 因 : `列模型失败：${因}`}（下面是当前与设置里声明的，不是完整清单）`)
  }
  return { models: 次序, note: 备注.join(' · ') }
}
