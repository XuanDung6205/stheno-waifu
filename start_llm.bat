@echo off
title Stheno llama-server

set "LLAMA_EXE=D:\VSCODE\Stheno-waifu\llama-cpp\llama-server.exe"
set "MODEL_PATH=D:\VSCODE\Stheno-waifu\models\stheno-qwen35-4b-Q6_K.gguf"

"%LLAMA_EXE%" ^
  -m "%MODEL_PATH%" ^
  --alias stheno-llm ^
  --host 127.0.0.1 ^
  --port 8080 ^
  -ngl 99 ^
  -c 4096 ^
  -np 1 ^
  -ub 512 ^
  -fa on ^
  -ctk q8_0 ^
  -ctv q8_0 ^
  --cache-ram 512 ^
  --jinja ^
  --reasoning-budget 0 ^
  --reasoning-format deepseek

pause