/**
 * 记忆引擎能力包（2026-11-05 拆出 core —— 内核边界收敛第 5 刀，TODO.md /
 * spec/a4-memory.md 演进节）。
 *
 * **判据**：「删掉它，agent 还能不能跑完一轮」——memory 删了照跑（`enableMemory=false`
 * / 不传 `autoExtract` 就是这个状态），记忆是**旁路增强**不是正确性。引擎整体下沉：
 * 存储（MemoryLog append→落盘→fold 闭环）、精华闸、脱敏、授权判定、三工具、
 * LLM 自动提取。
 *
 * **留在内核的**（拆分线）：①`memory/extract` 事件 schema（SessionEvent 词汇表冻结，
 * `packages/core/test/session/event/vocabulary-freeze.test.ts`）；②拆词元
 * `splitQueryTerms`（session 检索与 memory 召回共用同一份打分口径——口径分家 = 同一查询
 * 两处召回不同，见 `core/src/session/search-terms.ts`）；③设置文件的键名与授权账本读取
 * （env-passthrough 也读那份账本）；④路径约定（projectMemoryFile/globalMemoryFile）。
 *
 * **接缝形状**：runner 的 `RunInput.autoExtract` 是**引擎边界段**注入（`autoExtractBoundary`）——
 * 内核保「何时」（run 结束、心跳看护、中断跳过），引擎管「怎么做」。`autoRecall` 本就是
 * 鸭子类型注入（`store.recallRanked`），无需改动。
 *
 * **契约跟搬**（同第 3 刀 terminal 的口径）：原 `@daluo/core` 公开面的记忆导出
 * （MemoryStores / MEMORY_TYPES / MemoryLog / foldMemory* …）整体迁到本面，core 不留垫片
 * ——快照 diff 见 `packages/core/api-surface.json` 本次提交。
 */
// —— SDK 契约面（原 core 公开面，契约跟搬）——
export type { MemoryStores } from './tools.ts'
export { DEFAULT_MEMORY_SOURCE, DEFAULT_MEMORY_TYPE, MEMORY_SOURCES, MEMORY_TYPES, MemoryEvent, MemoryLog, emptyMemory, foldMemoryEvent, foldMemorySession } from './memory.ts'
export type { MemoryEventType, MemoryFact, MemoryInvalidationReason, MemoryOrigin, MemorySource, MemoryState, MemoryType } from './memory.ts'

// —— 引擎件（判据与库内调用方用；工具面经装配进 agent）——
export { applyEssenceGate, type MemoryCandidate, type GatedMemory, type GatedRejection } from './essence-gate.ts'
export { containsSensitive, scrubMemoryText } from './scrub.ts'
export { extractFlags, extractMemories, recordExtractFailure, type ExtractedMemory, type ExtractOutcome, type ExtractShape } from './auto-memory.ts'
export { rememberTool, recallTool, forgetTool, originFromInput, type MemoryProvenance, type MemoryScopeParam } from './tools.ts'
export { renderMemoryIndex, MEMORY_INDEX_MAX_LINES, MEMORY_INDEX_MAX_CHARS, MEMORY_INDEX_SUMMARY_CHARS, type MemoryIndexOptions } from './memory-index.ts'
export { isCurrentFact, memoryAdmissionRefusal, describeOrigin, pickMemoryWinner, personaVisible, USER_ORIGIN, EXTERNAL_ORIGIN, MAX_MEMORY_CONTENT_CHARS } from './memory.ts'
export type { PersonaFilter } from './memory.ts'

// —— 授权判定（引擎侧；账本原语与键名在内核 authorization/ledger.ts）——
export { memoryAccessFrom, memoryGrantTargetFor, memoryTarget, memoryAccess, setMemoryAuthorization, legacyMemoryLedger, MEMORY_GRANTS_SETTING_KEY, type MemoryGrantTarget, type MemoryAccess } from './authorization.ts'

// —— 装配入口（载体用）——
export { restoreMemoryStores } from './restore.ts'
export { autoExtractBoundary, type AutoExtractContext } from './boundary.ts'
export {
  DEFAULT_MAINTENANCE_POLICY,
  planMemoryMaintenance,
  applyMemoryMaintenance,
  topicOf,
  type MaintenancePolicy,
  type MaintenancePlan,
  type MaintenanceApplyResult,
  type MergeAction,
  type RetentionAction,
} from './maintenance.ts'
export {
  buildEvidencePack,
  renderEvidencePack,
  verifyEvidence,
  QUOTE_MIN_CHARS,
  QUOTE_MAX_CHARS,
  EVIDENCE_MAX_USER_ITEMS,
  EVIDENCE_MAX_TOOL_ITEMS,
  type EvidenceItem,
  type EvidenceRef,
  type ToolEvidenceInput,
} from './evidence.ts'
export {
  CORRECTION_CUES,
  DEFAULT_MAX_ANALYSES_PER_PROCESS,
  detectLearningSignal,
  type LearningSignal,
  type LearningSignalKind,
} from './learning-signal.ts'
