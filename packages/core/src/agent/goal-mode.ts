/**
 * 目标模式的 env 旋钮（spec/a2-plan-goal.md 演进）：`DALUO_GOAL=1` 开、缺省关。
 *
 * 与预算那几个 env 同一条纪律：**库不读 env**，由产品入口（CLI/server/MCP）读进来再传给 `RunInput`。
 * 真值集合只认这几个（`1/true/on/yes`，大小写不敏感）——其余一律当关，不猜。
 */
export const GOAL_ENV = 'DALUO_GOAL'

const TRUTHY = new Set(['1', 'true', 'on', 'yes'])

/** `DALUO_GOAL` 是否为真值（缺省 false = 目标模式关）。 */
export function goalModeFromEnv(env: Record<string, string | undefined>): boolean {
  const raw = env[GOAL_ENV]
  return raw !== undefined && TRUTHY.has(raw.trim().toLowerCase())
}
