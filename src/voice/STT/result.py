from dataclasses import dataclass, field


@dataclass
class STTResult:
    text: str
    partial: str
    is_final: bool

    segments: list[dict] = field(default_factory=list)
    speech: dict = field(default_factory=dict)
    voiced_regions: list[dict] = field(default_factory=list)

    raw: dict = field(default_factory=dict)
