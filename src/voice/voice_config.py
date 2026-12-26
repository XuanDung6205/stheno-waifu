from dataclasses import dataclass
from pathlib import Path


# =========================================================
# PATHS
# =========================================================

VOICE_DIR = Path(__file__).parent
PROJECT_ROOT = VOICE_DIR.parent.parent

VIENEU_ROOT = Path(r"C:\Users\M S I\VieNeu-TTS")
VIENEU_PYTHON = VIENEU_ROOT / ".venv_tts" / "Scripts" / "python.exe"

VIENEU_MODEL_DIR = Path(
    r"D:\VSCODE\Stheno-waifu\models\stheno_voice_v4_4\merged"
)

OUTPUT_DIR = Path(r"D:\AI\Stheno\VoiceOutput")


# =========================================================
# VOICE GENERATION SETTINGS
# =========================================================

@dataclass
class VoiceGenerationConfig:
    mode: str = "v3turbo"
    voice_name: str = "Stheno_v4_4_all_centroid"
    temperature: float = 0.55
    default_language: str = "Vietnamese"

    # Giữ lại để tương thích ngược nếu module khác còn đọc/ghi
    speed: float = 1.0
    instruct: str = ""


# =========================================================
# PLAYBACK SETTINGS
# =========================================================

@dataclass
class VoicePlaybackConfig:
    vlc_path: Path | None = None
    volume: int = 100


@dataclass
class VoiceConfig:
    # Paths
    voice_dir: Path = Path(__file__).parent
    vieneu_root: Path = VIENEU_ROOT
    model_dir: Path = VIENEU_MODEL_DIR
    output_dir: Path = OUTPUT_DIR

    # Model
    mode: str = "v3turbo"
    device: str = "cuda:0"
    voice_name: str = "Stheno_v4_4_all_centroid"
    temperature: float = 0.55

    # Worker lifecycle
    startup_timeout_s: int = 180
    warmup_text: str = "Chào anh Dũng nha."
    # Bật True để trả cache về driver sau mỗi câu (tiện đo VRAM thực tế)
    empty_cache_each_request: bool = True

    @property
    def tts_python(self) -> Path:
        return self.vieneu_root / ".venv_tts" / "Scripts" / "python.exe"

    @property
    def voices_json(self) -> Path:
        return self.model_dir / "voices_v3_turbo.json"


# =========================================================
# GLOBAL CONFIG INSTANCES
# =========================================================

GENERATION = VoiceGenerationConfig()
PLAYBACK = VoicePlaybackConfig()
CONFIG = VoiceConfig()