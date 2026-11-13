/**
 * **记忆面总闸**（`DALUO_MEMORY`）：`daluo serve` 这类"装配方拿不到代码级开关"的入口，
 * 需要一个能把记忆整块关掉的环境门。
 *
 * **为什么 `DALUO_AUTO_RECALL=0` 不够**（2026-11-13 逐处核过 chat-routes 的收尾装配）：
 * 那个旋钮只管「自动注入 / 自动抽取」这一块，`memory` 本身还在 ⇒ 仍然
 * ①在 `.daluo/` 下建两个 scope 的 memory sqlite；②挂 `remember`/`recall`/`forget` 三个工具
 * （每个都带 schema，**每轮都进 prompt**）；③模型还能主动调 `recall` 去查一个产品从不消费的库。
 * 关掉总闸这三件事一起消失，`autoExtract` 也随之没有来源。
 *
 * **两层各管一摊**（不是二选一）：env 门管**装配**（建不建库、挂不挂工具），召回旋钮管**行为**
 * （挂上了、这一轮注不注）。产品只想省钱就关召回；想彻底不碰记忆就关这一层。
 *
 * **坏值 fail loud**（与 `自动召回开着` 同形状，`spec/a4-memory.md`）：写成 `DALUO_MEMORY=abc`
 * 若当「开」，产品会以为自己关掉了记忆、实际每轮还在付三个工具的 schema 钱 —— 那正是本仓反复
 * 记的「写了却不生效」。空值 = 开（与"没设"同义，不算坏值）。
 */

/** 旋钮名（`scripts/config-registry.ts` 登记同一份，闸双向穷尽校验）。 */
export const 记忆面旋钮 = 'DALUO_MEMORY'

/**
 * 记忆面开不开（缺省开，与改动前逐字一致）。
 *
 * @param env 宿主环境（`process.env` 或注入的等价物；`daluo serve` 交的是 merged 那份）
 */
export function 记忆面开着(env: Record<string, string | undefined>): boolean {
  const raw = (env[记忆面旋钮] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${记忆面旋钮}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 开）`)
}
