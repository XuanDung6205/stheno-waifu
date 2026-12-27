import json
import random
from pathlib import Path

INPUT_FILE = Path("stheno_companion_all.jsonl")
OUTPUT_FILE = Path("stheno_companion_all_shuffled.jsonl")
SEED = 42  # Đổi số khác nếu muốn thứ tự khác, hoặc để None cho ngẫu nhiên hoàn toàn


def shuffle_jsonl(input_path: Path, output_path: Path, seed: int | None = 42) -> None:
    valid_lines = []
    skipped_empty = 0
    invalid_lines = []

    with input_path.open("r", encoding="utf-8-sig") as f:
        for line_no, raw_line in enumerate(f, start=1):
            line = raw_line.strip()
            if not line:
                skipped_empty += 1
                continue
            try:
                obj = json.loads(line)
                if not isinstance(obj, dict) or "messages" not in obj:
                    invalid_lines.append((line_no, "Thiếu key 'messages' hoặc sai định dạng"))
                    continue
            except json.JSONDecodeError as e:
                invalid_lines.append((line_no, str(e)))
                continue
            valid_lines.append(line)

    if invalid_lines:
        print(f"Cảnh báo: Đã bỏ qua {len(invalid_lines)} dòng lỗi:")
        for line_no, err in invalid_lines[:10]:
            print(f"  - Dòng {line_no}: {err}")
        if len(invalid_lines) > 10:
            print(f"  ... và {len(invalid_lines) - 10} dòng khác.")

    if not valid_lines:
        raise ValueError("Không tìm thấy dòng JSONL hợp lệ nào.")

    rng = random.Random(seed)
    rng.shuffle(valid_lines)

    with output_path.open("w", encoding="utf-8", newline="\n") as f:
        for line in valid_lines:
            f.write(line + "\n")

    print(f"Hoàn tất: đã xáo trộn {len(valid_lines)} mẫu -> {output_path}")
    if skipped_empty:
        print(f"Đã bỏ qua {skipped_empty} dòng trống.")


if __name__ == "__main__":
    shuffle_jsonl(INPUT_FILE, OUTPUT_FILE, SEED)