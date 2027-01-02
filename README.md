chạy project: .\run.ps1
kích hoạt môi trường 313: .venv313\Scripts\Activate.ps1

python -m src.interface.cli
python -m src.interface.cli --text-only
.\.venv313\Scripts\python.exe -m src.interface.cli 

Model voice được nạp khi cần: VietNote khởi tạo khi nhấn Enter ở dòng trống để
nhập giọng nói; VieNeu khởi tạo trước khi phát câu trả lời đầu tiên.

Để tắt/bật NER (tiết kiệm khoảng 500 MB), sửa một dòng trong
`src/interface/cli.py`: đổi `ENABLE_NER = True` thành `ENABLE_NER = False`;
đổi lại thành `True` để bật NER.

CLI mặc định in thống kê phần cứng mỗi 10 giây (CPU, RAM, tiến trình, GPU/VRAM
và dung lượng file model). Để tắt, comment dòng `start_hardware_monitor(...)`
trong `src/interface/cli.py`. RAM được đo chính xác theo tiến trình; RAM CPU
riêng cho từng model không thể tách đáng tin cậy, còn VRAM theo tiến trình phụ
thuộc dữ liệu driver NVIDIA (`nvidia-smi`).

# v1 
ollama create stheno-qwen:latest -f Modelfile.qwen35

# phiên bản tốt nhất
ollama create stheno-qwen:test -f ModelfileCopy.qwen35

# phiên bản thử nghiệm
ollama create stheno-waifu-4b -f Modelfile.qwen35Cute.4b
reecdev/qwen3.5-lowvram:9b
stheno-v2-q6:latest: con này 4b
qwen3.5:9b-text-q4

thử nghiệm trên RTX 4060 8GB VRAM

Khi thêm memory mới mà chưa có dòng nào trong memory_aliases, nhớ chạy embed_existing_memory_alias.py --only-missing --sync-missing

.venv313\Scripts\Activate.ps1
python -m src.interface.cli --text-only

# chạy giao diện
cd frontend
npm run tauri dev  

#####
terminal 1 khởi động llama server: python -m src.interface.llama_cpp
terminal 2 trong .venv313 backend chạy backend: .venv313\Scripts\Activate.ps1; python -m src.main
terminal 3 trong frontend: cd frontend; npm run tauri dev 