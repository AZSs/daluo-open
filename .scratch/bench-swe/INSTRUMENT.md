SWE-bench Lite 仪器说明（2026-11-11，本机 arm64）
=================================================

数据集：SWE-bench/SWE-bench_Lite（HF datasets-server，字段 FAIL_TO_PASS/PASS_TO_PASS 需二次 json.loads）。
执行器：run_swe.py（同目录），每个实例一个 `python:3.11-slim` 容器，**显式 --platform linux/arm64**。

为什么必须显式指定平台：本机 docker 里已存在 amd64 的 python:3.11-slim 本地镜像，不指定时
docker 会直接用它（容器内 uname -m = x86_64，走 QEMU 模拟，实测慢 10–18×）。

单实例流程
1. git clone → checkout base_commit
2. pip install -e .（+ 仓库额外依赖）→ 装 pytest==8.0.2（见下）
3. 应用 test_patch
4. 基线：跑 test_patch 涉及的测试文件，按 `-rA` 短摘要解析；要求 FAIL_TO_PASS 全红、PASS_TO_PASS 全绿
   ——不满足即判「环境不通」，不进入 agent 环节
5. 容器内装 node（官方 arm64 tarball）+ npm i -g @daluo/cli@0.2.1
6. daluo run "<problem_statement>" --trust --output-format json（timeout 1500s）
7. 取 patch：先把 test_patch 改过的文件 `git checkout --` 还原，再 `git add -A`（排除 .daluo）取
   `git diff --cached` ⇒ patch 只含模型改动、且含新增文件
8. 重置：`git checkout -q -- . && git clean -qfd -e .daluo`，重放 test_patch + 模型 patch，再跑同一批测试

依赖钉子（都是为复现 SWE-bench 官方镜像的依赖年代，不是为让测试通过而放宽判据）
- pytest==8.0.2：pytest 9 移除了 `_pytest.monkeypatch.notset`，flask 2.3 / sphinx 7.1 的测试 import 它。
- flask 2.3：click==8.1.7（8.3 的 CliRunner 签名变了）、werkzeug==2.3.7（新版删了 `__version__`）、
  python-dotenv（3 条 P2P 缺它会被 skip）。
- requests 2.10：urllib3/chardet/idna/certifi；但 requests 2.10 用 `collections.MutableMapping`
  （Python 3.10 移除），3.11 下无法 import ⇒ 该实例在 3.11 镜像里「环境不通」，需要 3.9 镜像才能做。

判据实现细节（踩过的坑）
- 不把 node id 直接传给 pytest：P2P 里大量参数化用例缺 `[param]` 后缀，会 `found no collectors`。
  改为按测试文件跑，再用「用例名 + 边界（行尾/空格/`[`）」匹配 `-rA` 行，避免
  `::test_prepend_prolog_with_roles_in_sections` 吞掉它的两个 F2P 兄弟。
- 重放前必须 `git clean`：模型新增的 changelog 片段会让 `git apply` 报 already exists（pytest-11143 实测）。

证据位置
- 汇总：本目录 readings.txt（每实例一行 + 依据）
- 逐条：<instance_id>/ 下 baseline.txt、after.txt（两次测试全文）、model-patch.diff、
  daluo-stdout.txt、05-agent-result.json（usage）、daluo-session.jsonl（会话日志）、
  02-install.txt（依赖环境）、readings.txt
