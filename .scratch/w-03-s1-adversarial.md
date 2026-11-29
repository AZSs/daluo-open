# W-03 S1 对抗审查记录（adv-s1）

- 日期：2026-11-29；被审提交：`b7ec3341`；审查者：claude-code `adv-s1`
- 执行受限（dontAsk），静态推演；主代理用可执行探针复核并落判据。
- 结论：**不能签收** —— 2 个阻塞 + 8 个非阻塞。

## 阻塞（已修）

- **B1 拒绝后不可恢复**：写门按 mtime→size→hash 拒了，但 `read_file` 去重仍只看 mtime ⇒ 返回
  「内容未变」stub；外部提醒扫描也 `mtime 相等就 continue` ⇒ 模型按文案重读拿不到新内容。
  修：去重加 size + contentHash 复核；任一 CAS deny 把戳标脏（`dirty: true`）令下次 read 真读；
  提醒扫描 mtime 相等时用 size/hash 识别「mtime 保真型改动」。
- **B2 CAS 与落盘不在同一临界区**：gate 在锁外，两个 node 可都过 gate 再依次进锁写，后者覆盖前者。
  修：dispatch 注入 `__expectedFileStamps`；write_file/edit/multiedit 在**自己的串行段内**、读到底稿后
  调 `校验写前指纹` 复核，不一致即 error（同路径锁内比较+写同一临界区）。

## 非阻塞（处置）

- N1 判据强度：补真 read→同 size 改写+utimes 回拨→hash 拒；edit 入口；multiedit 多文件整批拒；
  两 session 并发写恰好一个赢。
- N2 既有 reminder 日志断言因文案改名成了空断言 → 改为 `not.toMatch(/与读时不一致/)`。
- N3 局部读/截断读无 contentHash（只有 mtime+size）→ 记为边界：同 size + mtime 保持型改动可穿透。
- N4 multiedit 相对路径 gate 键按 process.cwd（与工具会话 cwd 可能不同）→ 已记 TODO，本片未动。
- N5 `FileStamp.size` 改必填；文件头注释同步；`statMtimeMs` 保留为导出 API。
- N6 每次写多一次全文 hash：整读 ≤256KB；viaShell 大文件未量化。
- N7 删除后重建走新文件分支 → 记为有意行为（无旧内容可覆盖）。
- N8 record 的 TOCTOU → 记录在案。
