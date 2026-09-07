/**
 * 大罗内核入口。
 *
 * 当前阶段：工程基座（skeleton）。本包在此阶段只承载最小的装配点——
 * re-export @daluo/cordis 的 Context/Service，供 smoke 测试验证 vendor
 * 改名后可在严格 tsconfig 下被 core 跨包引用并真跑。
 *
 * 内核能力（事件契约 SessionEvent、fold、steps 调度器、JSONL 持久化）
 * 从后续 spec+tdd 阶段长出，见 spec/ 与 TODO.md。
 */
export { Context, Service } from '@daluo/cordis'
