import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
    DEFAULT_SETTINGS,
    SETTINGS_STORAGE_KEY,
    loadStoredSettings,
    type EntranceSettingMode,
    type GamingWindowBehavior,
    type MemoryCategory,
    type MemoryImportance,
    type MemoryItem,
    type MemorySubject,
    type SettingsTab,
    type SthenoSettings,
    type VisualizerSettingMode,
} from "./types/settings";
import {
    clearMemories,
    createMemory,
    deleteMemory,
    fetchMemories,
    setMemoryPinned,
    updateMemory,
} from "./engine/memoryApi";
import {
    getAudioInputConstraints,
    listAudioInputDevices,
} from "./engine/audioInput";
import "./Settings.css";

const NAV_ITEMS: { id: SettingsTab; label: string }[] = [
    { id: "general", label: "Chung" },
    { id: "ai", label: "AI Model" },
    { id: "avatar", label: "Avatar" },
    { id: "effects", label: "Hiệu ứng" },
    { id: "memory", label: "Bộ nhớ" },
];

const DEFAULT_OLLAMA_MODELS = ["stheno-v2-q6:latest", "qwen3.5:4b"];

function NavIcon({ id }: { id: SettingsTab }) {
    if (id === "general") {
        return (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
                <circle cx="9" cy="6" r="2" fill="var(--st-sidebar)" />
                <circle cx="15" cy="12" r="2" fill="var(--st-sidebar)" />
                <circle cx="10" cy="18" r="2" fill="var(--st-sidebar)" />
            </svg>
        );
    }
    if (id === "ai") {
        return (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="4" y="4" width="16" height="16" rx="3" />
                <rect x="9" y="9" width="6" height="6" rx="1" />
                <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
            </svg>
        );
    }
    if (id === "avatar") {
        return (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
            </svg>
        );
    }
    if (id === "effects") {
        return (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" />
            </svg>
        );
    }
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <ellipse cx="12" cy="5" rx="8" ry="3" />
            <path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
            <path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
        </svg>
    );
}

function Toggle({
    checked,
    disabled,
    onChange,
}: {
    checked: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            disabled={disabled}
            className={`st-switch ${checked ? "on" : ""}`}
            style={disabled ? { opacity: 0.45, cursor: "not-allowed" } : undefined}
            onClick={() => {
                if (!disabled) onChange(!checked);
            }}
        />
    );
}

function ColorPair({
    start,
    end,
    disabled,
    onChangeStart,
    onChangeEnd,
}: {
    start: string;
    end: string;
    disabled?: boolean;
    onChangeStart: (v: string) => void;
    onChangeEnd: (v: string) => void;
}) {
    const pickerStyle: React.CSSProperties = {
        width: 30,
        height: 24,
        padding: 1,
        borderRadius: 6,
        border: "1px solid rgba(255, 255, 255, 0.18)",
        background: "transparent",
        cursor: disabled ? "not-allowed" : "pointer",
    };

    return (
        <div
            style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                opacity: disabled ? 0.45 : 1,
            }}
        >
            <input
                type="color"
                value={start}
                disabled={disabled}
                style={pickerStyle}
                aria-label="Màu bắt đầu"
                onChange={(e) => onChangeStart(e.target.value)}
            />
            <span className="st-row-desc" style={{ fontSize: 11, fontFamily: "monospace" }}>
                {start}
            </span>
            <span className="st-row-desc">→</span>
            <input
                type="color"
                value={end}
                disabled={disabled}
                style={pickerStyle}
                aria-label="Màu kết thúc"
                onChange={(e) => onChangeEnd(e.target.value)}
            />
            <span className="st-row-desc" style={{ fontSize: 11, fontFamily: "monospace" }}>
                {end}
            </span>
        </div>
    );
}

export default function SettingsApp() {
    const [tab, setTab] = useState<SettingsTab>("general");
    const [saved, setSaved] = useState<SthenoSettings>(() => loadStoredSettings());
    const [draft, setDraft] = useState<SthenoSettings>(() => loadStoredSettings());
    const [toast, setToast] = useState<string | null>(null);
    const toastTimerRef = useRef<number | null>(null);

    // Mic test state
    const [testingMic, setTestingMic] = useState(false);
    const [micLevel, setMicLevel] = useState(0);
    const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
    const [micError, setMicError] = useState("");

    // Ollama connection test + dynamic model list
    const [connState, setConnState] = useState<"idle" | "checking" | "ok" | "err">("idle");
    const [connNote, setConnNote] = useState("");
    const [availableModels, setAvailableModels] = useState<string[]>([]);

    // Memory state
    const [memories, setMemories] = useState<MemoryItem[]>([]);
    const [memoriesLoading, setMemoriesLoading] = useState(true);
    const [memoryError, setMemoryError] = useState("");
    const [memFilter, setMemFilter] = useState<"all" | "pinned" | MemorySubject>("all");
    const [memQuery, setMemQuery] = useState("");
    const [newMemText, setNewMemText] = useState("");
    const [newMemAliases, setNewMemAliases] = useState("");
    const [newMemSubject, setNewMemSubject] = useState<MemorySubject>("user");
    const [newMemCategory, setNewMemCategory] = useState<MemoryCategory>("general");
    const [newMemImportance, setNewMemImportance] = useState<MemoryImportance>(1);
    const [selectedMemoryId, setSelectedMemoryId] = useState<number | null>(null);
    const [confirmClearMem, setConfirmClearMem] = useState(false);

    const isDirty = JSON.stringify(draft) !== JSON.stringify(saved);

    const modelOptions = useMemo(
        () =>
            Array.from(
                new Set([
                    ...DEFAULT_OLLAMA_MODELS,
                    draft.ollamaModel,
                    ...availableModels,
                ].filter(Boolean))
            ),
        [draft.ollamaModel, availableModels]
    );

    const update = <K extends keyof SthenoSettings>(key: K, value: SthenoSettings[K]) => {
        setDraft((prev) => ({ ...prev, [key]: value }));
    };

    const showToast = (msg: string) => {
        if (toastTimerRef.current !== null) {
            window.clearTimeout(toastTimerRef.current);
        }
        setToast(msg);
        toastTimerRef.current = window.setTimeout(() => {
            toastTimerRef.current = null;
            setToast(null);
        }, 2200);
    };

    useEffect(() => {
        return () => {
            if (toastTimerRef.current !== null) {
                window.clearTimeout(toastTimerRef.current);
            }
        };
    }, []);

    const refreshMemories = useCallback(async () => {
        setMemoriesLoading(true);
        try {
            setMemories(await fetchMemories());
            setMemoryError("");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể tải ký ức từ SQLite."
            );
        } finally {
            setMemoriesLoading(false);
        }
    }, []);

    useEffect(() => {
        void refreshMemories();
    }, [refreshMemories]);

    useEffect(() => {
        let cancelled = false;
        const refreshDevices = async () => {
            try {
                const devices = await listAudioInputDevices();
                if (!cancelled) setMicDevices(devices);
            } catch (error) {
                if (!cancelled) {
                    setMicError(
                        error instanceof Error
                            ? error.message
                            : "Không thể liệt kê thiết bị mic."
                    );
                }
            }
        };

        void refreshDevices();
        navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
        return () => {
            cancelled = true;
            navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices);
        };
    }, []);

    useEffect(() => {
        if (!testingMic) {
            setMicLevel(0);
            return;
        }

        let cancelled = false;
        let stream: MediaStream | null = null;
        let context: AudioContext | null = null;
        let frameId = 0;
        let lastMeterUpdateAt = 0;
        void (async () => {
            try {
                const audio = await getAudioInputConstraints(draft.micDevice);
                stream = await navigator.mediaDevices.getUserMedia({
                    audio,
                    video: false,
                });
                if (cancelled) {
                    stream.getTracks().forEach((track) => track.stop());
                    stream = null;
                    return;
                }
                context = new AudioContext();
                await context.resume();
                if (cancelled) {
                    stream.getTracks().forEach((track) => track.stop());
                    stream = null;
                    if (context.state !== "closed") void context.close();
                    return;
                }
                const source = context.createMediaStreamSource(stream);
                const analyser = context.createAnalyser();
                analyser.fftSize = 1024;
                source.connect(analyser);
                const samples = new Float32Array(analyser.fftSize);
                const measure = () => {
                    if (cancelled) return;
                    analyser.getFloatTimeDomainData(samples);
                    let sum = 0;
                    for (const sample of samples) sum += sample * sample;
                    const rms = Math.sqrt(sum / samples.length);
                    const now = performance.now();
                    if (now - lastMeterUpdateAt >= 80) {
                        lastMeterUpdateAt = now;
                        setMicLevel(Math.min(100, Math.round(rms * 500)));
                    }
                    frameId = window.requestAnimationFrame(measure);
                };
                measure();
                setMicError("");
            } catch (error) {
                if (!cancelled) {
                    setMicError(
                        error instanceof Error
                            ? error.message
                            : "Không thể mở microphone."
                    );
                    setTestingMic(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            if (frameId) window.cancelAnimationFrame(frameId);
            stream?.getTracks().forEach((track) => track.stop());
            if (context && context.state !== "closed") void context.close();
        };
    }, [testingMic, draft.micDevice]);

    const filteredMemories = useMemo(() => {
        const q = memQuery.trim().toLowerCase();
        return [...memories]
            .filter((m) => {
                if (memFilter === "pinned" && !m.pinned) return false;
                if (memFilter !== "all" && memFilter !== "pinned" && m.subject !== memFilter) {
                    return false;
                }
                if (q) {
                    const hitText = m.text.toLowerCase().includes(q);
                    const hitAlias = (m.aliases ?? []).some((a) =>
                        a.toLowerCase().includes(q)
                    );
                    if (!hitText && !hitAlias) return false;
                }
                return true;
            })
            .sort((a, b) => Number(b.pinned) - Number(a.pinned));
    }, [memories, memFilter, memQuery]);

    const handleSave = async () => {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(draft));
        setSaved(draft);
        try {
            await emit("settings-updated", draft);
        } catch {
            // Đang mở thử ngoài môi trường Tauri
        }
        showToast("Đã lưu cấu hình Stheno");
    };

    const handleRevert = () => setDraft(saved);
    const triggerPreview = async (
        action: "taskbar_angry" | "taskbar_idle" | "taskbar_private" | "edge_tuck"
    ) => {
        try {
            await emit("stheno://preview-action", { action });
        } catch {
            // Đang mở thử ngoài môi trường Tauri
        }
    };

    const handleTestOllama = async () => {
        setConnState("checking");
        setConnNote("Đang kiểm tra...");
        try {
            const res = await fetch(`${draft.ollamaUrl.replace(/\/$/, "")}/api/tags`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as { models?: { name: string }[] };
            const names = (data.models ?? [])
                .map((m) => m.name)
                .filter((n): n is string => Boolean(n));
            if (names.length > 0) setAvailableModels(names);

            const hasModel = names.includes(draft.ollamaModel);
            setConnState("ok");
            setConnNote(
                hasModel
                    ? `Sẵn sàng (${draft.ollamaModel})`
                    : `Đã kết nối (${names.length} model, chưa thấy ${draft.ollamaModel})`
            );
        } catch {
            setConnState("err");
            setConnNote("Chưa kết nối được Ollama trên máy");
        }
    };

    const handleAddMemory = async () => {
        const cleaned = newMemText.trim();
        if (!cleaned) return;
        const aliases = newMemAliases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        try {
            const item = await createMemory({
                subject: newMemSubject,
                content: cleaned,
                aliases,
                category: newMemCategory,
                importance: newMemImportance,
            });
            setMemories((prev) => [item, ...prev]);
            setNewMemText("");
            setNewMemAliases("");
            setMemoryError("");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể lưu ký ức vào SQLite."
            );
        }
    };

    const handleUpdateMemory = async () => {
        if (selectedMemoryId === null) return;
        const cleaned = newMemText.trim();
        if (!cleaned) return;
        const aliases = newMemAliases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        try {
            const updated = await updateMemory(selectedMemoryId, {
                subject: newMemSubject,
                content: cleaned,
                aliases,
                category: newMemCategory,
                importance: newMemImportance,
            });
            setMemories((prev) =>
                prev.map((item) => item.id === updated.id ? updated : item)
            );
            setSelectedMemoryId(null);
            setNewMemText("");
            setNewMemAliases("");
            setMemoryError("");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể cập nhật ký ức trong SQLite."
            );
        }
    };

    const handleSubmitMemory = () => {
        if (selectedMemoryId === null) {
            void handleAddMemory();
        } else {
            void handleUpdateMemory();
        }
    };

    const selectMemoryForEdit = (memory: MemoryItem) => {
        setSelectedMemoryId(memory.id);
        setNewMemSubject(memory.subject);
        setNewMemText(memory.text);
        setNewMemAliases((memory.aliases ?? []).join(", "));
        setNewMemCategory(memory.category as MemoryCategory);
        setNewMemImportance(memory.importance as MemoryImportance);
        setMemoryError("");
    };

    const cancelMemoryEdit = () => {
        setSelectedMemoryId(null);
        setNewMemText("");
        setNewMemAliases("");
        setNewMemSubject("user");
        setNewMemCategory("general");
        setNewMemImportance(1);
    };

    const handleToggleMemoryPin = async (memory: MemoryItem) => {
        try {
            await setMemoryPinned(memory.id, !memory.pinned);
            setMemories((prev) =>
                prev.map((item) =>
                    item.id === memory.id
                        ? { ...item, pinned: !memory.pinned }
                        : item
                )
            );
            setMemoryError("");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể cập nhật trạng thái ghim."
            );
        }
    };

    const handleDeleteMemory = async (memoryId: number) => {
        try {
            await deleteMemory(memoryId);
            setMemories((prev) => prev.filter((item) => item.id !== memoryId));
            if (selectedMemoryId === memoryId) cancelMemoryEdit();
            setMemoryError("");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể xóa ký ức khỏi SQLite."
            );
        }
    };

    const handleClearAllMemories = async () => {
        if (!confirmClearMem) {
            setConfirmClearMem(true);
            window.setTimeout(() => setConfirmClearMem(false), 3500);
            return;
        }
        try {
            await clearMemories();
            setMemories([]);
            cancelMemoryEdit();
            setConfirmClearMem(false);
            setMemoryError("");
            showToast("Đã xóa toàn bộ ký ức trong SQLite");
        } catch (error) {
            setMemoryError(
                error instanceof Error
                    ? error.message
                    : "Không thể xóa ký ức khỏi SQLite."
            );
        }
    };

    const winMinimize = () => void getCurrentWindow().minimize().catch(() => { });
    const winToggleMax = () => void getCurrentWindow().toggleMaximize().catch(() => { });
    const winHide = () => {
        void getCurrentWindow()
            .hide()
            .catch((error: unknown) =>
                console.error("Không thể đóng cửa sổ cài đặt:", error)
            );
    };

    const dimStyle = (active: boolean): React.CSSProperties | undefined =>
        active ? undefined : { opacity: 0.5 };

    return (
        <div className="st-shell">
            {/* Custom Titlebar */}
            <header className="st-titlebar" data-tauri-drag-region>
                <div className="st-titlebar-brand">
                    <span className="st-brand-dot" />
                    <span>Stheno Settings</span>
                </div>
                <div className="st-win-controls">
                    <button type="button" className="st-win-btn" onClick={winMinimize} aria-label="Thu nhỏ">
                        <svg width="12" height="12" viewBox="0 0 12 12">
                            <line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                    </button>
                    <button type="button" className="st-win-btn" onClick={winToggleMax} aria-label="Phóng to">
                        <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                            <rect x="2" y="2" width="8" height="8" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                    </button>
                    <button type="button" className="st-win-btn close" onClick={winHide} aria-label="Đóng cửa sổ cài đặt">
                        <svg width="12" height="12" viewBox="0 0 12 12">
                            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                    </button>
                </div>
            </header>

            <div className="st-body">
                {/* Sidebar */}
                <nav className="st-sidebar">
                    {NAV_ITEMS.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            className={`st-nav-item ${tab === item.id ? "active" : ""}`}
                            onClick={() => setTab(item.id)}
                        >
                            <NavIcon id={item.id} />
                            <span>{item.label}</span>
                        </button>
                    ))}

                    <div className="st-sidebar-footer">
                        <span className="st-status-pill" />
                        <span>Overlay đang chạy</span>
                    </div>
                </nav>

                {/* Main content */}
                <main className="st-main">
                    <div className="st-scroll">
                        {tab === "general" && (
                            <>
                                <h1 className="st-page-title">Chung</h1>
                                <p className="st-page-sub">Âm thanh đầu vào, hội thoại, zoom và cửa sổ overlay.</p>

                                <div className="st-section-label">Âm thanh & hội thoại</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Mic đầu vào</div>
                                            <div className="st-row-desc">Thiết bị thu giọng nói cho STT streaming.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            value={
                                                micDevices.some(
                                                    (device) =>
                                                        device.deviceId === draft.micDevice ||
                                                        device.label === draft.micDevice
                                                )
                                                    ? micDevices.find(
                                                        (device) =>
                                                            device.deviceId === draft.micDevice ||
                                                            device.label === draft.micDevice
                                                    )?.deviceId
                                                    : draft.micDevice
                                            }
                                            onChange={(e) => update("micDevice", e.target.value)}
                                        >
                                            <option value="default">Mic mặc định của hệ thống</option>
                                            {draft.micDevice !== "default" &&
                                                !micDevices.some(
                                                    (device) =>
                                                        device.deviceId === draft.micDevice ||
                                                        device.label === draft.micDevice
                                                ) && (
                                                    <option value={draft.micDevice} disabled>
                                                        {draft.micDevice} (không khả dụng)
                                                    </option>
                                                )}
                                            {micDevices.map((device, index) => (
                                                <option key={device.deviceId} value={device.deviceId}>
                                                    {device.label || `Microphone ${index + 1}`}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Kiểm tra tín hiệu mic</div>
                                            <div className="st-row-desc">Đo tín hiệu đầu vào từ thiết bị đang chọn.</div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                            <div className="st-meter">
                                                <div className="st-meter-fill" style={{ width: `${micLevel}%` }} />
                                            </div>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                onClick={() => setTestingMic((v) => !v)}
                                            >
                                                {testingMic ? "Dừng" : "Thử mic"}
                                            </button>
                                        </div>
                                    </div>
                                    {micError && (
                                        <div className="st-row-desc" role="alert" style={{ color: "var(--st-danger, #ef4444)" }}>
                                            {micError}
                                        </div>
                                    )}

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Barge-in (ngắt lời)</div>
                                            <div className="st-row-desc">Tự ngắt TTS và bong bóng thoại khi bạn nói chen vào.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.bargeInEnabled}
                                            onChange={(v) => update("bargeInEnabled", v)}
                                        />
                                    </div>
                                </div>

                                <div className="st-section-label">Cửa sổ overlay & zoom</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Luôn nổi trên cùng</div>
                                            <div className="st-row-desc">Giữ nhân vật phía trên cửa sổ IDE và trình duyệt.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.alwaysOnTop}
                                            onChange={(v) => update("alwaysOnTop", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Khóa vị trí (positionLocked)</div>
                                            <div className="st-row-desc">Chặn kéo thả hoặc tự trượt cửa sổ khi vô tình chạm chuột.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.positionLocked}
                                            onChange={(v) => update("positionLocked", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Tỉ lệ phóng to (Zoom)</div>
                                            <div className="st-row-desc">Đồng bộ với Ctrl + cuộn chuột trên nhân vật (0.4x – 1.65x).</div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <div className="st-range-wrap">
                                                <input
                                                    className="st-range"
                                                    type="range"
                                                    min={0.4}
                                                    max={1.65}
                                                    step={0.05}
                                                    value={draft.zoomScale}
                                                    onChange={(e) => update("zoomScale", Number(e.target.value))}
                                                />
                                                <span className="st-range-val">{draft.zoomScale.toFixed(2)}x</span>
                                            </div>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                onClick={() => update("zoomScale", 1)}
                                            >
                                                1.0x
                                            </button>
                                        </div>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Hiện nút debug dưới đáy</div>
                                            <div className="st-row-desc">Cụm 3 nút Idle / Chớp mắt / Thử nói ở mép dưới overlay.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.showDebugButtons}
                                            onChange={(v) => update("showDebugButtons", v)}
                                        />
                                    </div>
                                </div>

                                <div className="st-section-label">Bong bóng thoại</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Hiện bong bóng thoại</div>
                                            <div className="st-row-desc">Hiển thị phụ đề ngắn trên đầu Stheno khi nói hoặc phản ứng.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.speechBubbleEnabled}
                                            onChange={(v) => update("speechBubbleEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.speechBubbleEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Độ dài tối đa mỗi câu</div>
                                            <div className="st-row-desc">Số ký tự trước khi tự tách sang nhịp bong bóng tiếp theo.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={40}
                                                max={160}
                                                step={10}
                                                disabled={!draft.speechBubbleEnabled}
                                                value={draft.subtitleMaxChars}
                                                onChange={(e) => update("subtitleMaxChars", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.subtitleMaxChars}</span>
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.speechBubbleEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Thời gian ẩn bong bóng thoại</div>
                                            <div className="st-row-desc">Số giây giữ phụ đề sau khi nói xong câu cuối.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={1}
                                                max={8}
                                                step={0.5}
                                                disabled={!draft.speechBubbleEnabled}
                                                value={draft.subtitleHideSec}
                                                onChange={(e) => update("subtitleHideSec", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.subtitleHideSec}s</span>
                                        </div>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Khôi phục mặc định</div>
                                            <div className="st-row-desc">Đưa toàn bộ tùy chọn về giá trị ban đầu.</div>
                                        </div>
                                        <button
                                            type="button"
                                            className="st-btn danger"
                                            onClick={() => setDraft({ ...DEFAULT_SETTINGS })}
                                        >
                                            Đặt lại
                                        </button>
                                    </div>
                                </div>
                            </>
                        )}

                        {tab === "ai" && (
                            <>
                                <h1 className="st-page-title">AI Model</h1>
                                <p className="st-page-sub">Kết nối Ollama local, giọng nói TTS và nhận diện giọng nói STT.</p>

                                <div className="st-section-label">LLM (Ollama)</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Model Ollama</div>
                                            <div className="st-row-desc">Tự động cập nhật danh sách khi bấm Kiểm tra kết nối.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            value={draft.ollamaModel}
                                            onChange={(e) => update("ollamaModel", e.target.value)}
                                        >
                                            {modelOptions.map((m) => (
                                                <option key={m} value={m}>
                                                    {m}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Endpoint Ollama</div>
                                            <div className="st-row-desc">Mặc định chạy cục bộ cổng 11434.</div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <input
                                                className="st-input"
                                                style={{ width: 195 }}
                                                value={draft.ollamaUrl}
                                                onChange={(e) => update("ollamaUrl", e.target.value)}
                                            />
                                            <button type="button" className="st-btn" onClick={handleTestOllama}>
                                                Kiểm tra
                                            </button>
                                        </div>
                                    </div>

                                    {connState !== "idle" && (
                                        <div className="st-row">
                                            <span className="st-row-desc">Trạng thái kết nối</span>
                                            <span
                                                className={`st-conn-badge ${connState === "ok" ? "ok" : connState === "err" ? "err" : ""
                                                    }`}
                                            >
                                                {connNote}
                                            </span>
                                        </div>
                                    )}

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Temperature</div>
                                            <div className="st-row-desc">Càng cao câu trả lời càng ngẫu hứng.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={0.1}
                                                max={1.2}
                                                step={0.05}
                                                value={draft.temperature}
                                                onChange={(e) => update("temperature", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.temperature.toFixed(2)}</span>
                                        </div>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Cửa sổ ngữ cảnh (tin gần nhất)</div>
                                            <div className="st-row-desc">Giữ sliding window gọn để tối ưu KV cache.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={4}
                                                max={20}
                                                step={2}
                                                value={draft.contextWindow}
                                                onChange={(e) => update("contextWindow", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.contextWindow}</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="st-section-label">Giọng nói & nghe hiểu</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Bật giọng nói (TTS)</div>
                                            <div className="st-row-desc">{draft.ttsEngine}</div>
                                        </div>
                                        <Toggle
                                            checked={draft.ttsEnabled}
                                            onChange={(v) => update("ttsEnabled", v)}
                                        />
                                    </div>
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Mô hình STT</div>
                                            <div className="st-row-desc">Nhận diện giọng nói tiếng Việt theo thời gian thực.</div>
                                        </div>
                                        <span className="st-conn-badge">{draft.sttEngine}</span>
                                    </div>
                                </div>
                            </>
                        )}

                        {tab === "avatar" && (
                            <>
                                <h1 className="st-page-title">Avatar</h1>
                                <p className="st-page-sub">Chọn engine hiển thị, chuyển động, tương tác chuột và VFX.</p>

                                <div className="st-section-label">Engine nhân vật</div>
                                <div className="st-engine-grid">
                                    <button
                                        type="button"
                                        className={`st-engine-card ${draft.avatarEngine === "live2d" ? "selected" : ""}`}
                                        onClick={() => update("avatarEngine", "live2d")}
                                    >
                                        <div className="st-engine-head">
                                            <span>Live2D (2D)</span>
                                            <span className="st-radio-dot" />
                                        </div>
                                        <div className="st-row-desc">Đang dùng PixiJS + Cubism SDK. Nhẹ VRAM.</div>
                                    </button>

                                    <button
                                        type="button"
                                        className={`st-engine-card ${draft.avatarEngine === "vrm" ? "selected" : ""}`}
                                        onClick={() => update("avatarEngine", "vrm")}
                                    >
                                        <div className="st-engine-head">
                                            <span>3D VRM</span>
                                            <span className="st-radio-dot" />
                                        </div>
                                        <div className="st-row-desc">Dành cho mở rộng Three.js / three-vrm sau này.</div>
                                    </button>
                                </div>

                                <div className="st-section-label">Cấu hình hiển thị</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Model Live2D</div>
                                            <div className="st-row-desc">Thư mục trong frontend/public/avatars/.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            value={draft.live2dModel}
                                            disabled={draft.avatarEngine !== "live2d"}
                                            onChange={(e) => update("live2dModel", e.target.value)}
                                        >
                                            <option value="stheno_original">stheno_original</option>
                                        </select>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Chuyển động tự nhiên (Idle)</div>
                                            <div className="st-row-desc">Thở, nghiêng đầu, đảo mắt và chớp đôi ngẫu nhiên.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.idleMotionEnabled}
                                            onChange={(v) => update("idleMotionEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Nhìn theo chuột toàn màn hình</div>
                                            <div className="st-row-desc">Dùng tọa độ global từ Rust kể cả ngoài cửa sổ.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.gazeTrackingEnabled}
                                            onChange={(v) => update("gazeTrackingEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Giới hạn FPS</div>
                                            <div className="st-row-desc">Hạ xuống 30 FPS nếu muốn tiết kiệm GPU khi chơi game.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            style={{ minWidth: 110 }}
                                            value={draft.maxFps}
                                            onChange={(e) => update("maxFps", Number(e.target.value))}
                                        >
                                            <option value={30}>30 FPS</option>
                                            <option value={60}>60 FPS</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="st-section-label">Tương tác & VFX</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Xoa đầu (Headpat)</div>
                                            <div className="st-row-desc">Phản ứng thích thú, đỏ mặt và thả tim khi rê chuột trên đầu.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.headpatEnabled}
                                            onChange={(v) => update("headpatEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Chọt dỗi (Poke / Pout)</div>
                                            <div className="st-row-desc">Click liên tiếp khiến Stheno giật mình, phồng má và dỗi.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.pokeEnabled}
                                            onChange={(v) => update("pokeEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Nựng cằm (Chin Grab)</div>
                                            <div className="st-row-desc">Cho phép kéo nhẹ cằm để Stheno ngại ngùng và đổi biểu cảm.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.chinGrabEnabled}
                                            onChange={(v) => update("chinGrabEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Chọt tai (Ear Poke)</div>
                                            <div className="st-row-desc">Cho phép chọt tai để Stheno giật mình và cụp tai.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.earPokeEnabled}
                                            onChange={(v) => update("earPokeEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Tư thế cầm mic khi TTS</div>
                                            <div className="st-row-desc">Bật/tắt tư thế đưa mic lên khi giọng TTS đang phát.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.ttsMicPoseEnabled}
                                            onChange={(v) => update("ttsMicPoseEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.pokeEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Bỏ chạy khi dỗi (Runaway)</div>
                                            <div className="st-row-desc">Trượt trốn sang chỗ khác nếu bạn tiếp tục chọc lúc đang dỗi.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.runawayEnabled}
                                            disabled={!draft.pokeEnabled}
                                            onChange={(v) => update("runawayEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Chóng mặt khi lắc mạnh (Dizzy)</div>
                                            <div className="st-row-desc">Hiện vòng sao xoay trên đầu nếu lắc cửa sổ liên tục.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.dizzyEnabled}
                                            onChange={(v) => update("dizzyEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Hiệu ứng VFX trên đầu</div>
                                            <div className="st-row-desc">Bật các ký hiệu tim, gân xanh, Zzz, ?, ♪, ✦ trên overlay.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.vfxEnabled}
                                            onChange={(v) => update("vfxEnabled", v)}
                                        />
                                    </div>
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Nhún nhảy theo nhạc</div>
                                            <div className="st-row-desc">
                                                Stheno lắc lư và nhún theo nhịp bass khi bật; tắt sẽ ngừng chuyển động theo nhạc.
                                            </div>
                                        </div>
                                        <Toggle
                                            checked={draft.musicDanceEnabled}
                                            onChange={(v) => update("musicDanceEnabled", v)}
                                        />
                                    </div>
                                    <div className="st-row" style={dimStyle(draft.pokeEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Trốn taskbar khi dỗi</div>
                                            <div className="st-row-desc">
                                                Tụt xuống taskbar và nháy 💢 khi chọc liên tục lúc đang dỗi (cần tắt Khóa vị trí).
                                            </div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                disabled={draft.positionLocked}
                                                onClick={() => void triggerPreview("taskbar_angry")}
                                            >
                                                Thử
                                            </button>
                                            <Toggle
                                                checked={draft.taskbarHideAngryEnabled}
                                                disabled={!draft.pokeEnabled}
                                                onChange={(v) => update("taskbarHideAngryEnabled", v)}
                                            />
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.idleMotionEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Tự lặn taskbar khi rảnh (idle)</div>
                                            <div className="st-row-desc">
                                                Ngẫu nhiên lặn xuống taskbar, rê chuột vào tai để Stheno ngoi lên kèm ? / ...
                                            </div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                disabled={draft.positionLocked}
                                                onClick={() => void triggerPreview("taskbar_idle")}
                                            >
                                                Thử
                                            </button>
                                            <Toggle
                                                checked={draft.taskbarHideIdleEnabled}
                                                disabled={!draft.idleMotionEnabled}
                                                onChange={(v) => update("taskbarHideIdleEnabled", v)}
                                            />
                                        </div>
                                    </div>

                                    <div
                                        className="st-row"
                                        style={dimStyle(
                                            draft.taskbarHideAngryEnabled || draft.taskbarHideIdleEnabled
                                        )}
                                    >
                                        <div className="st-row-info">
                                            <div className="st-row-title">Thời gian núp dưới taskbar</div>
                                            <div className="st-row-desc">
                                                Đồng bộ thời lượng tự trồi lên cho cả trạng thái dỗi và rảnh.
                                            </div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={8}
                                                max={30}
                                                step={1}
                                                disabled={
                                                    !draft.taskbarHideAngryEnabled &&
                                                    !draft.taskbarHideIdleEnabled
                                                }
                                                value={draft.taskbarHideDurationSec}
                                                onChange={(e) =>
                                                    update("taskbarHideDurationSec", Number(e.target.value))
                                                }
                                            />
                                            <span className="st-range-val">
                                                {draft.taskbarHideDurationSec}s
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}

                        {tab === "effects" && (
                            <>
                                <h1 className="st-page-title">Hiệu ứng & Tracking</h1>
                                <p className="st-page-sub">
                                    Hiệu ứng xuất hiện, Audio Visualizer và theo dõi cửa sổ đang mở.
                                </p>

                                <div className="st-section-label">Hiệu ứng xuất hiện (Entrance)</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Bật hoạt ảnh xuất hiện</div>
                                            <div className="st-row-desc">Chạy hiệu ứng mỗi lần khởi động app thay vì hiện đột ngột.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.entranceEnabled}
                                            onChange={(v) => update("entranceEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.entranceEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Kiểu xuất hiện</div>
                                            <div className="st-row-desc">Ngẫu nhiên hoặc cố định một kiểu yêu thích.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            disabled={!draft.entranceEnabled}
                                            value={draft.entranceMode}
                                            onChange={(e) =>
                                                update("entranceMode", e.target.value as EntranceSettingMode)
                                            }
                                        >
                                            <option value="random">Ngẫu nhiên (Random)</option>
                                            <option value="hop">Bật nhảy từ taskbar</option>
                                            <option value="curtain">Vén màn hai bên</option>
                                            <option value="slide-left">Lao từ mép trái</option>
                                            <option value="slide-right">Lao từ mép phải</option>
                                            <option value="slide-auto">Tự chọn mép gần nhất</option>
                                        </select>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.entranceEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Lao từ ngoài mép màn hình thật</div>
                                            <div className="st-row-desc">Tắt nếu muốn trượt CSS gọn trong khung cửa sổ.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.entranceUseScreenEdge}
                                            disabled={!draft.entranceEnabled}
                                            onChange={(v) => update("entranceUseScreenEdge", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.entranceEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Câu chào khi mở app</div>
                                            <div className="st-row-desc">Chọn lời chào theo thời gian vắng mặt và giờ trong ngày.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.entranceGreetingEnabled}
                                            disabled={!draft.entranceEnabled}
                                            onChange={(v) => update("entranceGreetingEnabled", v)}
                                        />
                                    </div>
                                </div>

                                <div className="st-section-label">Audio Visualizer (WASAPI)</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Bật sóng nhạc / giọng nói</div>
                                            <div className="st-row-desc">Bắt âm thanh hệ thống từ Rust loopback (0 MB VRAM).</div>
                                        </div>
                                        <Toggle
                                            checked={draft.visualizerEnabled}
                                            onChange={(v) => update("visualizerEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.visualizerEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Vị trí hiển thị</div>
                                            <div className="st-row-desc">Thanh sóng sát đáy chân hoặc vòng tròn sau lưng đầu.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            disabled={!draft.visualizerEnabled}
                                            value={draft.visualizerMode}
                                            onChange={(e) =>
                                                update("visualizerMode", e.target.value as VisualizerSettingMode)
                                            }
                                        >
                                            <option value="bars">Thanh sóng dưới chân (bars)</option>
                                            <option value="halo">Vòng tròn sau đầu (halo)</option>
                                        </select>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.visualizerEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Màu khi phát nhạc / nền</div>
                                            <div className="st-row-desc">Dải chuyển màu chính của Visualizer.</div>
                                        </div>
                                        <ColorPair
                                            start={draft.visualizerColorStart}
                                            end={draft.visualizerColorEnd}
                                            disabled={!draft.visualizerEnabled}
                                            onChangeStart={(v) => update("visualizerColorStart", v)}
                                            onChangeEnd={(v) => update("visualizerColorEnd", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.visualizerEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Màu khi Stheno nói</div>
                                            <div className="st-row-desc">Tách màu riêng để phân biệt giọng nói với nhạc nền.</div>
                                        </div>
                                        <ColorPair
                                            start={draft.visualizerSpeakColorStart}
                                            end={draft.visualizerSpeakColorEnd}
                                            disabled={!draft.visualizerEnabled}
                                            onChangeStart={(v) => update("visualizerSpeakColorStart", v)}
                                            onChangeEnd={(v) => update("visualizerSpeakColorEnd", v)}
                                        />
                                    </div>

                                    <div
                                        className="st-row"
                                        style={dimStyle(draft.visualizerEnabled && draft.visualizerMode === "bars")}
                                    >
                                        <div className="st-row-info">
                                            <div className="st-row-title">Ghim thanh bars trên taskbar</div>
                                            <div className="st-row-desc">Tự đẩy bars lên mép trên taskbar kể cả khi kéo chân xuống sâu.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.pinBarsAboveTaskbar}
                                            disabled={!draft.visualizerEnabled || draft.visualizerMode !== "bars"}
                                            onChange={(v) => update("pinBarsAboveTaskbar", v)}
                                        />
                                    </div>

                                    <div
                                        className="st-row"
                                        style={dimStyle(
                                            draft.visualizerEnabled &&
                                            draft.visualizerMode === "bars" &&
                                            draft.pinBarsAboveTaskbar
                                        )}
                                    >
                                        <div className="st-row-info">
                                            <div className="st-row-title">Khoảng hở trên taskbar</div>
                                            <div className="st-row-desc">Đệm pixel giữa đáy thanh sóng và mép trên taskbar.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={0}
                                                max={24}
                                                step={1}
                                                disabled={
                                                    !draft.visualizerEnabled ||
                                                    draft.visualizerMode !== "bars" ||
                                                    !draft.pinBarsAboveTaskbar
                                                }
                                                value={draft.taskbarGapPx}
                                                onChange={(e) => update("taskbarGapPx", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.taskbarGapPx}px</span>
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.visualizerEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Ngưỡng chống nhiễu</div>
                                            <div className="st-row-desc">Tăng nếu thanh sóng tự nhích nhẹ khi máy im lặng.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={0.01}
                                                max={0.15}
                                                step={0.01}
                                                disabled={!draft.visualizerEnabled}
                                                value={draft.audioThreshold}
                                                onChange={(e) => update("audioThreshold", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.audioThreshold.toFixed(2)}</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="st-section-label">Theo dõi cửa sổ đang mở (Win32)</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Bật theo dõi cửa sổ</div>
                                            <div className="st-row-desc">Nhận diện app đang focus để Stheno đổi mood và phản ứng.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.windowTrackingEnabled}
                                            onChange={(v) => update("windowTrackingEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Nhận diện tab trình duyệt</div>
                                            <div className="st-row-desc">Phân biệt YouTube, Gemini, Facebook, GitHub, TikTok...</div>
                                        </div>
                                        <Toggle
                                            checked={draft.browserSiteTracking}
                                            disabled={!draft.windowTrackingEnabled}
                                            onChange={(v) => update("browserSiteTracking", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Hành vi khi vào game</div>
                                            <div className="st-row-desc">Cách Stheno nhường tài nguyên lúc mở game nặng.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            disabled={!draft.windowTrackingEnabled}
                                            value={draft.gamingBehavior}
                                            onChange={(e) =>
                                                update("gamingBehavior", e.target.value as GamingWindowBehavior)
                                            }
                                        >
                                            <option value="disable_idle">Tắt chuyển động rảnh</option>
                                            <option value="peek">Trốn dưới taskbar (thỉnh thoảng ngoi nhẹ)</option>
                                            <option value="minimize">Tạm ẩn overlay</option>
                                            <option value="keep">Giữ nguyên bình thường</option>
                                        </select>
                                    </div>
                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Tự trốn khi mở tab riêng tư</div>
                                            <div className="st-row-desc">
                                                Lặn nhanh dưới taskbar, tắt halo và thỉnh thoảng ngoi lên khi khớp từ khóa riêng tư.
                                            </div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                disabled={draft.positionLocked}
                                                onClick={() => void triggerPreview("taskbar_private")}
                                            >
                                                Thử
                                            </button>
                                            <Toggle
                                                checked={draft.privateHideEnabled}
                                                disabled={!draft.windowTrackingEnabled}
                                                onChange={(v) => update("privateHideEnabled", v)}
                                            />
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Nép mép màn hình khi code</div>
                                            <div className="st-row-desc">
                                                Trượt sát mép gần nhất khi dùng VS Code / IntelliJ / Terminal và thỉnh thoảng ngó vào cười lệch.
                                            </div>
                                        </div>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <button
                                                type="button"
                                                className="st-btn"
                                                disabled={draft.positionLocked}
                                                onClick={() => void triggerPreview("edge_tuck")}
                                            >
                                                Thử
                                            </button>
                                            <Toggle
                                                checked={draft.codingEdgeTuckEnabled}
                                                disabled={!draft.windowTrackingEnabled}
                                                onChange={(v) => update("codingEdgeTuckEnabled", v)}
                                            />
                                        </div>
                                    </div>

                                    <div
                                        className="st-row"
                                        style={dimStyle(
                                            draft.windowTrackingEnabled && draft.browserSiteTracking
                                        )}
                                    >
                                        <div className="st-row-info">
                                            <div className="st-row-title">Tự trốn khi xem YouTube toàn màn hình</div>
                                            <div className="st-row-desc">
                                                Núp dưới taskbar giống chế độ game khi bấm F hoặc F11 trên YouTube.
                                            </div>
                                        </div>
                                        <Toggle
                                            checked={draft.youtubeFullscreenHideEnabled}
                                            disabled={
                                                !draft.windowTrackingEnabled || !draft.browserSiteTracking
                                            }
                                            onChange={(v) => update("youtubeFullscreenHideEnabled", v)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Độ trễ chuyển cảnh (dwell)</div>
                                            <div className="st-row-desc">Thời gian ở lại app mới trước khi kích hoạt phản ứng.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={1000}
                                                max={15000}
                                                step={500}
                                                disabled={!draft.windowTrackingEnabled}
                                                value={draft.windowDwellMs}
                                                onChange={(e) => update("windowDwellMs", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{(draft.windowDwellMs / 1000).toFixed(1)}s</span>
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Cooldown phản ứng lặp</div>
                                            <div className="st-row-desc">Thời gian nghỉ giữa 2 lần phản ứng cùng loại app/site.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={10000}
                                                max={120000}
                                                step={5000}
                                                disabled={!draft.windowTrackingEnabled}
                                                value={draft.windowCooldownMs}
                                                onChange={(e) => update("windowCooldownMs", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{Math.round(draft.windowCooldownMs / 1000)}s</span>
                                        </div>
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Ngưỡng tính AFK (idle)</div>
                                            <div className="st-row-desc">Số giây không thao tác phím/chuột trước khi ngủ gật.</div>
                                        </div>
                                        <div className="st-range-wrap">
                                            <input
                                                className="st-range"
                                                type="range"
                                                min={60}
                                                max={600}
                                                step={30}
                                                disabled={!draft.windowTrackingEnabled}
                                                value={draft.idleThresholdSec}
                                                onChange={(e) => update("idleThresholdSec", Number(e.target.value))}
                                            />
                                            <span className="st-range-val">{draft.idleThresholdSec}s</span>
                                        </div>
                                    </div>

                                    <div
                                        className="st-row"
                                        style={{
                                            ...dimStyle(draft.windowTrackingEnabled),
                                            alignItems: "flex-start",
                                            flexDirection: "column",
                                            gap: 8,
                                        }}
                                    >
                                        <div className="st-row-info">
                                            <div className="st-row-title">Từ khóa chặn riêng tư</div>
                                            <div className="st-row-desc">
                                                Phân cách bằng dấu phẩy — các cửa sổ khớp từ khóa sẽ bị ẩn title.
                                            </div>
                                        </div>
                                        <input
                                            className="st-input"
                                            style={{ width: "100%" }}
                                            disabled={!draft.windowTrackingEnabled}
                                            value={draft.privateKeywords}
                                            onChange={(e) => update("privateKeywords", e.target.value)}
                                        />
                                    </div>

                                    <div className="st-row" style={dimStyle(draft.windowTrackingEnabled)}>
                                        <div className="st-row-info">
                                            <div className="st-row-title">Log cửa sổ ra DevTools</div>
                                            <div className="st-row-desc">In tên file .exe và site vào Console khi cần dò app mới.</div>
                                        </div>
                                        <Toggle
                                            checked={draft.windowDebugLog}
                                            disabled={!draft.windowTrackingEnabled}
                                            onChange={(v) => update("windowDebugLog", v)}
                                        />
                                    </div>
                                </div>
                            </>
                        )}

                        {tab === "memory" && (
                            <>
                                <h1 className="st-page-title">Bộ nhớ</h1>
                                <p className="st-page-sub">
                                    Ký ức và aliases được lưu trực tiếp trong SQLite của Stheno.
                                </p>
                                {memoryError && (
                                    <div
                                        role="alert"
                                        style={{
                                            marginBottom: 10,
                                            padding: "9px 11px",
                                            borderRadius: 8,
                                            color: "#fecaca",
                                            background: "rgba(248, 113, 113, 0.12)",
                                            border: "1px solid rgba(248, 113, 113, 0.3)",
                                            fontSize: 12,
                                        }}
                                    >
                                        {memoryError}
                                        <button
                                            type="button"
                                            className="st-btn"
                                            style={{ marginLeft: 8 }}
                                            onClick={() => void refreshMemories()}
                                        >
                                            Thử lại
                                        </button>
                                    </div>
                                )}

                                <div className="st-mem-add" style={{ flexWrap: "wrap" }}>
                                    <select
                                        className="st-select"
                                        style={{ minWidth: 118 }}
                                        value={newMemSubject}
                                        onChange={(e) => setNewMemSubject(e.target.value as MemorySubject)}
                                    >
                                        <option value="user">Người dùng</option>
                                        <option value="stheno">Stheno</option>
                                        <option value="other">Khác</option>
                                        <option value="unknown">Chưa phân loại</option>
                                    </select>
                                    <select
                                        className="st-select"
                                        style={{ minWidth: 125 }}
                                        aria-label="Phân loại ký ức"
                                        value={newMemCategory}
                                        onChange={(e) => setNewMemCategory(e.target.value as MemoryCategory)}
                                    >
                                        <option value="fact">fact</option>
                                        <option value="preference">preference</option>
                                        <option value="goal">goal</option>
                                        <option value="project">project</option>
                                        <option value="event">event</option>
                                        <option value="general">general</option>
                                    </select>
                                    <select
                                        className="st-select"
                                        style={{ minWidth: 90 }}
                                        aria-label="Độ quan trọng"
                                        value={newMemImportance}
                                        onChange={(e) => setNewMemImportance(Number(e.target.value) as MemoryImportance)}
                                    >
                                        <option value={1}>Mức 1</option>
                                        <option value={2}>Mức 2</option>
                                        <option value={3}>Mức 3</option>
                                        <option value={4}>Mức 4</option>
                                        <option value={5}>Mức 5</option>
                                    </select>
                                    <input
                                        className="st-input"
                                        placeholder="Thêm ký ức mới..."
                                        value={newMemText}
                                        onChange={(e) => setNewMemText(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && handleSubmitMemory()}
                                    />
                                    <input
                                        className="st-input"
                                        style={{ minWidth: 165 }}
                                        placeholder="Aliases (vd: Dũng, cậu)"
                                        value={newMemAliases}
                                        onChange={(e) => setNewMemAliases(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && handleSubmitMemory()}
                                    />
                                    <button type="button" className="st-btn primary" onClick={handleSubmitMemory}>
                                        {selectedMemoryId === null ? "Thêm" : "Sửa"}
                                    </button>
                                    {selectedMemoryId !== null && (
                                        <button type="button" className="st-btn" onClick={cancelMemoryEdit}>
                                            Hủy
                                        </button>
                                    )}
                                </div>

                                <div className="st-mem-toolbar" style={{ flexWrap: "wrap" }}>
                                    {(
                                        [
                                            ["all", "Tất cả"],
                                            ["pinned", "Đã ghim"],
                                            ["user", "Người dùng"],
                                            ["stheno", "Stheno"],
                                            ["other", "Khác"],
                                            ["unknown", "Chưa phân loại"],
                                        ] as const
                                    ).map(([val, label]) => (
                                        <button
                                            key={val}
                                            type="button"
                                            className={`st-chip ${memFilter === val ? "active" : ""}`}
                                            onClick={() => setMemFilter(val)}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                    <input
                                        className="st-input"
                                        style={{ marginLeft: "auto", width: 190 }}
                                        placeholder="Tìm ký ức hoặc alias..."
                                        value={memQuery}
                                        onChange={(e) => setMemQuery(e.target.value)}
                                    />
                                    {memories.length > 0 && (
                                        <button
                                            type="button"
                                            className="st-btn danger"
                                            onClick={handleClearAllMemories}
                                        >
                                            {confirmClearMem ? "Bấm lần nữa để xóa" : "Xóa hết"}
                                        </button>
                                    )}
                                </div>

                                <div className="st-card">
                                    {memoriesLoading ? (
                                        <div className="st-row">
                                            <span className="st-row-desc">Đang tải ký ức từ SQLite...</span>
                                        </div>
                                    ) : filteredMemories.length === 0 ? (
                                        <div className="st-row">
                                            <span className="st-row-desc">Không có ký ức nào khớp bộ lọc.</span>
                                        </div>
                                    ) : (
                                        filteredMemories.map((m) => (
                                            <div
                                                key={m.id}
                                                className={`st-row ${selectedMemoryId === m.id ? "st-mem-selected" : ""}`}
                                                style={{ cursor: "pointer" }}
                                                onClick={() => selectMemoryForEdit(m)}
                                            >
                                                <div
                                                    className="st-row-info"
                                                    role="button"
                                                    tabIndex={0}
                                                    aria-label={`Chọn ký ức để sửa: ${m.text}`}
                                                    onClick={() => selectMemoryForEdit(m)}
                                                    onKeyDown={(event) => {
                                                        if (event.key === "Enter" || event.key === " ") {
                                                            event.preventDefault();
                                                            selectMemoryForEdit(m);
                                                        }
                                                    }}
                                                >
                                                    <div className="st-row-title">
                                                        <span className={`st-badge ${m.subject}`}>
                                                            {m.subject === "user"
                                                                ? "Dũng"
                                                                : m.subject === "stheno"
                                                                    ? "Stheno"
                                                                    : m.subject === "other"
                                                                        ? "Khác"
                                                                        : "Chưa phân loại"}
                                                        </span>
                                                        {m.text}
                                                    </div>
                                                    <div className="st-row-desc">
                                                        {m.pinned ? "Đã ghim · " : ""}
                                                        {m.createdAt}
                                                        {m.category !== "general" ? ` · ${m.category}` : ""}
                                                        {` · Mức quan trọng ${m.importance}/5`}
                                                        {m.aliases && m.aliases.length > 0
                                                            ? ` · Aliases: ${m.aliases.join(", ")}`
                                                            : ""}
                                                    </div>
                                                </div>
                                                <div className="st-mem-actions">
                                                    <button
                                                        type="button"
                                                        className="st-btn"
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            void handleToggleMemoryPin(m);
                                                        }}
                                                    >
                                                        {m.pinned ? "Bỏ ghim" : "Ghim"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="st-btn danger"
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            void handleDeleteMemory(m.id);
                                                        }}
                                                    >
                                                        Xóa
                                                    </button>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </>
                        )}
                    </div>

                    {isDirty && (
                        <div className="st-savebar">
                            <span style={{ fontSize: 12.5 }}>Có thay đổi chưa lưu</span>
                            <div style={{ display: "flex", gap: 8 }}>
                                <button type="button" className="st-btn" onClick={handleRevert}>
                                    Hoàn tác
                                </button>
                                <button type="button" className="st-btn primary" onClick={handleSave}>
                                    Lưu cấu hình
                                </button>
                            </div>
                        </div>
                    )}

                    {!isDirty && toast && <div className="st-toast">{toast}</div>}
                </main>
            </div>
        </div>
    );
}