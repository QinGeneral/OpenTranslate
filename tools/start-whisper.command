#!/bin/zsh
# 在已装有 openai-whisper 的 Python 环境启动，仅监听本机。
cd -- "${0:A:h}" || exit 1
for python in ../.venv/bin/python python3 /opt/homebrew/bin/python3.<->(N) /usr/local/bin/python3.<->(N); do
  if "$python" -c 'import importlib.util as u, sys; sys.exit(not all(u.find_spec(k) for k in ("whisper","aiohttp")))' 2>/dev/null; then
    export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
    if [[ "$1" = "--setup-fast" ]]; then exec "$python" setup-fast.py; fi
    exec "$python" whisper_server.py "$@"
  fi
done
print -u2 "需要 openai-whisper 和 aiohttp，请按 README 中的本地语音翻译步骤安装。"
exit 1
