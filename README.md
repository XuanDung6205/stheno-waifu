chạy project: .\run.ps1
kích hoạt môi trường 313: .venv313\Scripts\Activate.ps1

python -m src.interface.cli
python -m src.interface.cli --text-only
.\.venv313\Scripts\python.exe -m src.interface.cli 

# v1 
ollama create stheno-qwen:latest -f Modelfile.qwen35

# phiên bản tốt nhất
ollama create stheno-qwen:test -f ModelfileCopy.qwen35

# phiên bản thử nghiệm
ollama create stheno-waifu-4b -f Modelfile.qwen35Cute.4b

thử nghiệm trên RTX 4060 8GB VRAM

Khi thêm memory mới mà chưa có dòng nào trong memory_aliases, nhớ chạy embed_existing_memory_alias.py --only-missing --sync-missing

.venv313\Scripts\Activate.ps1
python -m src.interface.cli --text-only

# chạy giao diện
cd frontend
npm run tauri dev  