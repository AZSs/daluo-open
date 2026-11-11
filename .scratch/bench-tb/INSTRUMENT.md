Terminal-Bench 仪器说明（2026-11-11，本机 arm64）
================================================

版本：terminal-bench 0.2.18（/tmp/eval-venv），数据集 terminal-bench-core==0.1.1（80 任务）。
执行：tb run --dataset-path /tmp/tb-dataset --agent-import-path daluo_agent:DaluoAgent
     -k env_file=<临时 env 文件> -m deepseek-flash --n-concurrent 1 --no-cleanup --no-livestream

agent 适配器（daluo_agent.py，同目录）
- 容器内装 node：镜像无 curl/xz，改用镜像自带 python3 下载官方 arm64 tarball 并用 tarfile 解 xz，
  装到 /opt/node，软链 node/npm 到 /usr/local/bin；再 npm i -g @daluo/cli@0.2.1。
- 执行：daluo run "<任务指令>" --trust --output-format json（容器内 timeout 900s 兜底）。
- 凭证：宿主侧解析 env 文件后作为 docker exec 的 environment 传入，**不落容器磁盘、不入日志**；
  证据文件写入前对网关主机名与密钥做替换（"被测网关"/"已脱敏"）。

两次超时口径（重要，读数时不可混用）
- daluo-batch1：用任务自带 max_agent_timeout_sec（360s）/ max_test_timeout_sec（60s）。
  csv-to-parquet 因此 agent 超时 + 测试环境装 pyarrow 超时 ⇒ parse_error，该条不是模型读数。
- daluo-batch2：显式 --global-agent-timeout-sec 900 --global-test-timeout-sec 600。
  同一条 csv-to-parquet 在放宽后 resolved=true。后续若要横向比较，必须固定这套口径。

已知环境项
- fix-git：镜像构建期 `bash /app/setup.sh` 退出 128（git 仓库未初始化即操作），属任务镜像问题，
  与 agent 无关，已作为「环境不通」记录，不当作读数。
- 任务镜像基础层 ghcr.io/laude-institute/t-bench/* 有 arm64 变体（已核 manifest），未走 x86 模拟。

证据位置
- 汇总：本目录 readings.txt
- 逐条：runs/<run-id>/<task>/<trial>/ 下 agent-logs/（daluo-meta.json、daluo-stdout.txt、
  daluo-session.jsonl、install-*.log）、panes/（pre-agent / post-agent / post-test）、
  sessions/（agent.cast 录像）、readings.txt、results.json
