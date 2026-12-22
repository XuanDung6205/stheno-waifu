import { useEffect, useMemo, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
    DEFAULT_SETTINGS,
    MEMORIES_STORAGE_KEY,
    SETTINGS_STORAGE_KEY,
    loadStoredMemories,
    loadStoredSettings,
    type MemoryItem,
    type MemorySubject,
    type SettingsTab,
    type SthenoSettings,
} from "./types/settings";
import "./Settings.css";

const NAV_ITEMS: { id: SettingsTab; label: string }[] = [
    { id: "general", label: "Chung" },
    { id: "ai", label: "AI Model" },
    { id: "avatar", label: "Avatar" },
    { id: "memory", label: "Bộ nhớ" },
];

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
    onChange,
}: {
    checked: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            className={`st-switch ${checked ? "on" : ""}`}
            onClick={() => onChange(!checked)}
        />
    );
}

export default function SettingsApp() {
    const [tab, setTab] = useState<SettingsTab>("general");
    const [saved, setSaved] = useState<SthenoSettings>(() => loadStoredSettings());
    const [draft, setDraft] = useState<SthenoSettings>(() => loadStoredSettings());
    const [toast, setToast] = useState<string | null>(null);

    // Mic test state
    const [testingMic, setTestingMic] = useState(false);
    const [micLevel, setMicLevel] = useState(0);

    // Ollama connection test state
    const [connState, setConnState] = useState<"idle" | "checking" | "ok" | "err">("idle");
    const [connNote, setConnNote] = useState("");

    // Memory state
    const [memories, setMemories] = useState<MemoryItem[]>(() => loadStoredMemories());
    const [memFilter, setMemFilter] = useState<"all" | "pinned" | MemorySubject>("all");
    const [memQuery, setMemQuery] = useState("");
    const [newMemText, setNewMemText] = useState("");
    const [newMemSubject, setNewMemSubject] = useState<MemorySubject>("user");

    const isDirty = JSON.stringify(draft) !== JSON.stringify(saved);

    const update = <K extends keyof SthenoSettings>(key: K, value: SthenoSettings[K]) => {
        setDraft((prev) => ({ ...prev, [key]: value }));
    };

    const showToast = (msg: string) => {
        setToast(msg);
        window.setTimeout(() => setToast(null), 2200);
    };

    // Persist memories immediately (sau này đổi thành API SQLite backend)
    useEffect(() => {
        localStorage.setItem(MEMORIES_STORAGE_KEY, JSON.stringify(memories));
    }, [memories]);

    // Giả lập thanh tín hiệu mic (sau này thay bằng Web Audio API / PyAudio)
    useEffect(() => {
        if (!testingMic) {
            setMicLevel(0);
            return;
        }
        const timer = window.setInterval(() => {
            setMicLevel(Math.round(18 + Math.random() * 72));
        }, 100);
        return () => window.clearInterval(timer);
    }, [testingMic]);

    const filteredMemories = useMemo(() => {
        const q = memQuery.trim().toLowerCase();
        return [...memories]
            .filter((m) => {
                if (memFilter === "pinned" && !m.pinned) return false;
                if ((memFilter === "user" || memFilter === "stheno") && m.subject !== memFilter) {
                    return false;
                }
                if (q && !m.text.toLowerCase().includes(q)) return false;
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

    const handleTestOllama = async () => {
        setConnState("checking");
        setConnNote("Đang kiểm tra...");
        try {
            const res = await fetch(`${draft.ollamaUrl.replace(/\/$/, "")}/api/tags`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as { models?: { name: string }[] };
            const hasModel = data.models?.some((m) => m.name === draft.ollamaModel);
            setConnState("ok");
            setConnNote(
                hasModel ? `Sẵn sàng (${draft.ollamaModel})` : "Đã kết nối Ollama (chưa thấy model này)"
            );
        } catch {
            setConnState("err");
            setConnNote("Chưa kết nối được Ollama trên máy");
        }
    };

    const handleAddMemory = () => {
        const cleaned = newMemText.trim();
        if (!cleaned) return;
        const item: MemoryItem = {
            id: `m-${Date.now()}`,
            subject: newMemSubject,
            text: cleaned,
            pinned: false,
            createdAt: new Date().toISOString().slice(0, 10),
        };
        setMemories((prev) => [item, ...prev]);
        setNewMemText("");
    };

    const winMinimize = () => void getCurrentWindow().minimize().catch(() => { });
    const winToggleMax = () => void getCurrentWindow().toggleMaximize().catch(() => { });
    const winHide = () => void getCurrentWindow().hide().catch(() => { });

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
                    <button type="button" className="st-win-btn close" onClick={winHide} aria-label="Ẩn">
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
                                <p className="st-page-sub">Âm thanh đầu vào, hành vi ngắt lời và cửa sổ overlay.</p>

                                <div className="st-section-label">Âm thanh & hội thoại</div>
                                <div className="st-card">
                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Mic đầu vào</div>
                                            <div className="st-row-desc">Thiết bị thu giọng nói cho STT streaming.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            value={draft.micDevice}
                                            onChange={(e) => update("micDevice", e.target.value)}
                                        >
                                            <option value="Microphone Array (Realtek)">Microphone Array (Realtek)</option>
                                            <option value="Default Windows Mic">Default Windows Mic</option>
                                            <option value="Bluetooth Hands-Free">Bluetooth Hands-Free</option>
                                        </select>
                                    </div>

                                    <div className="st-row">
                                        <div className="st-row-info">
                                            <div className="st-row-title">Kiểm tra tín hiệu mic</div>
                                            <div className="st-row-desc">Thử thanh mức âm lượng (giả lập).</div>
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

                                <div className="st-section-label">Hiển thị overlay</div>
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
                                            onClick={() => setDraft(DEFAULT_SETTINGS)}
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
                                            <div className="st-row-desc">Model hội thoại chạy cục bộ trên RTX 4060.</div>
                                        </div>
                                        <select
                                            className="st-select"
                                            value={draft.ollamaModel}
                                            onChange={(e) => update("ollamaModel", e.target.value)}
                                        >
                                            <option value="stheno-v2-q6:latest">stheno-v2-q6:latest</option>
                                            <option value="qwen3.5:4b">qwen3.5:4b</option>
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
                                <p className="st-page-sub">Chọn engine hiển thị, model và hành vi chuyển động.</p>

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
                            </>
                        )}

                        {tab === "memory" && (
                            <>
                                <h1 className="st-page-title">Bộ nhớ</h1>
                                <p className="st-page-sub">
                                    Log ký ức gần đây (tạm lưu trình duyệt; sau này nối thẳng SQLite backend).
                                </p>

                                <div className="st-mem-add">
                                    <select
                                        className="st-select"
                                        style={{ minWidth: 118 }}
                                        value={newMemSubject}
                                        onChange={(e) => setNewMemSubject(e.target.value as MemorySubject)}
                                    >
                                        <option value="user">Người dùng</option>
                                        <option value="stheno">Stheno</option>
                                    </select>
                                    <input
                                        className="st-input"
                                        placeholder="Thêm ký ức mới..."
                                        value={newMemText}
                                        onChange={(e) => setNewMemText(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && handleAddMemory()}
                                    />
                                    <button type="button" className="st-btn primary" onClick={handleAddMemory}>
                                        Thêm
                                    </button>
                                </div>

                                <div className="st-mem-toolbar">
                                    {(
                                        [
                                            ["all", "Tất cả"],
                                            ["pinned", "Đã ghim"],
                                            ["user", "Người dùng"],
                                            ["stheno", "Stheno"],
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
                                        style={{ marginLeft: "auto", width: 200 }}
                                        placeholder="Tìm kiếm ký ức..."
                                        value={memQuery}
                                        onChange={(e) => setMemQuery(e.target.value)}
                                    />
                                </div>

                                <div className="st-card">
                                    {filteredMemories.length === 0 ? (
                                        <div className="st-row">
                                            <span className="st-row-desc">Không có ký ức nào khớp bộ lọc.</span>
                                        </div>
                                    ) : (
                                        filteredMemories.map((m) => (
                                            <div key={m.id} className="st-row">
                                                <div className="st-row-info">
                                                    <div className="st-row-title">
                                                        <span className={`st-badge ${m.subject}`}>
                                                            {m.subject === "user" ? "Dũng" : "Stheno"}
                                                        </span>
                                                        {m.text}
                                                    </div>
                                                    <div className="st-row-desc">
                                                        {m.pinned ? "Đã ghim · " : ""}
                                                        {m.createdAt}
                                                    </div>
                                                </div>
                                                <div className="st-mem-actions">
                                                    <button
                                                        type="button"
                                                        className="st-btn"
                                                        onClick={() =>
                                                            setMemories((prev) =>
                                                                prev.map((it) =>
                                                                    it.id === m.id ? { ...it, pinned: !it.pinned } : it
                                                                )
                                                            )
                                                        }
                                                    >
                                                        {m.pinned ? "Bỏ ghim" : "Ghim"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="st-btn danger"
                                                        onClick={() =>
                                                            setMemories((prev) => prev.filter((it) => it.id !== m.id))
                                                        }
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