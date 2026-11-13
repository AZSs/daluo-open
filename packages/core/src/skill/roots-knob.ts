/**
 * **技能的用户级发现根要不要读**（`DALUO_SKILL_USER`，`spec/skill.md` §5）。
 *
 * 为什么需要（这是本文件存在的唯一理由）：四个默认根里有**两个是用户级的**
 * （`<configHome>/skills` 与 `<home>/.claude/skills`），而 `DALUO_SKILL_ROOTS` 走的是
 * `extraRoots`——它只把产品自己的根**排到最前**，不排除默认根。于是设了它也挡不住
 * `~/.claude/skills`，后果三条、一条比一条难查：
 *
 * 1. **部署不一致**：开发机 30 个技能、容器里 11 个（没有 `~/.claude`），同一请求两套行为；
 * 2. **每轮白付 token**：30 个技能的 name + description 全进 system（实测 6000+ tokens 量级）；
 * 3. **选错技能**：模型看见语义相近的 `log-speckit-analysis` / `analyse-highcode-execution`，
 *    可能把「分析代码生成 bug」路由过去。
 *
 * 这与 `DALUO_AGENT_PROFILE_USER`（`agent/profile-roots.ts`）是**同一个模式**：默认沿用「用户级覆盖、
 * 家目录可影响」，产品可以声明「本项目独占」。方向也与 `DALUO_SKILL_ROOTS` 相反——那个是**加**根，
 * 这个是**减**根，所以不违反「服务包不读 skill env」的既有口径（`spec/skill.md` §5）。
 *
 * **只影响用户级那两个**：项目内的 `.daluo/skills` 与 `.claude/skills` 是跟仓库走的资产，照读。
 *
 * 坏值 fail loud（与 `DALUO_MEMORY` / `DALUO_AGENT_PROFILE_USER` 同形状）：写成 `abc` 若当「读」，
 * 运维会以为已经项目独占，实际家目录里的技能还在进 system prompt——「写了却不生效」。
 */

/** 旋钮名（`scripts/config-registry.ts` 登记同一份，闸双向穷尽校验）。 */
export const 技能用户级根旋钮 = 'DALUO_SKILL_USER'

/** 用户级技能根读不读（缺省读，与改动前逐字一致）。 */
export function 技能用户级根开着(env: Record<string, string | undefined>): boolean {
  const raw = (env[技能用户级根旋钮] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${技能用户级根旋钮}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 读用户级）`)
}
