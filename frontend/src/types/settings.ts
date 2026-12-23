export type SettingsTab = "general" | "ai" | "avatar" | "effects" | "memory";

export type AvatarEngine = "live2d" | "vrm";

export type EntranceSettingMode =
    | "random"
    | "hop"
    | "curtain"
    | "slide-left"
    | "slide-right"
    | "slide-auto";

export type VisualizerSettingMode = "bars" | "halo";

export type GamingWindowBehavior = "disable_idle" | "minimize" | "keep";

export type MemorySubject = "user" | "stheno";

export interface MemoryItem {
    id: string;
    subject: MemorySubject;
    text: string;
    aliases?: string[];
    pinned: boolean;
    createdAt: string;
}

export interface SthenoSettings {
    // Tab: Chung
    micDevice: string;
    bargeInEnabled: boolean;
    alwaysOnTop: boolean;
    positionLocked: boolean;
    zoomScale: number;
    showDebugButtons: boolean;
    speechBubbleEnabled: boolean;
    subtitleMaxChars: number;
    subtitleHideSec: number;

    // Tab: AI Model
    ollamaModel: string;
    ollamaUrl: string;
    temperature: number;
    contextWindow: number;
    ttsEnabled: boolean;
    ttsEngine: string;
    sttEngine: string;

    // Tab: Avatar (Tương tác & VFX)
    avatarEngine: AvatarEngine;
    live2dModel: string;
    idleMotionEnabled: boolean;
    gazeTrackingEnabled: boolean;
    maxFps: number;
    headpatEnabled: boolean;
    pokeEnabled: boolean;
    runawayEnabled: boolean;
    dizzyEnabled: boolean;
    vfxEnabled: boolean;

    // Tab: Hiệu ứng — Entrance
    entranceEnabled: boolean;
    entranceMode: EntranceSettingMode;
    entranceUseScreenEdge: boolean;
    entranceGreetingEnabled: boolean;

    // Tab: Hiệu ứng — Audio Visualizer
    visualizerEnabled: boolean;
    visualizerMode: VisualizerSettingMode;
    visualizerColorStart: string;
    visualizerColorEnd: string;
    visualizerSpeakColorStart: string;
    visualizerSpeakColorEnd: string;
    pinBarsAboveTaskbar: boolean;
    taskbarGapPx: number;
    audioThreshold: number;

    // Tab: Hiệu ứng — Window Tracking
    windowTrackingEnabled: boolean;
    browserSiteTracking: boolean;
    gamingBehavior: GamingWindowBehavior;
    windowDwellMs: number;
    windowCooldownMs: number;
    idleThresholdSec: number;
    privateKeywords: string;
    windowDebugLog: boolean;
}

export const SETTINGS_STORAGE_KEY = "stheno.settings.v1";
export const MEMORIES_STORAGE_KEY = "stheno.memories.v1";

export const DEFAULT_SETTINGS: SthenoSettings = {
    // Chung
    micDevice: "Microphone Array (Realtek)",
    bargeInEnabled: true,
    alwaysOnTop: true,
    positionLocked: false,
    zoomScale: 1,
    showDebugButtons: true,
    speechBubbleEnabled: true,
    subtitleMaxChars: 90,
    subtitleHideSec: 3,

    // AI Model
    ollamaModel: "stheno-v2-q6:latest",
    ollamaUrl: "http://127.0.0.1:11434",
    temperature: 0.7,
    contextWindow: 10,
    ttsEnabled: true,
    ttsEngine: "OmniVoice (Local)",
    sttEngine: "VietNote-Zipformer-78M-Streaming",

    // Avatar & Tương tác
    avatarEngine: "live2d",
    live2dModel: "stheno_original",
    idleMotionEnabled: true,
    gazeTrackingEnabled: true,
    maxFps: 60,
    headpatEnabled: true,
    pokeEnabled: true,
    runawayEnabled: true,
    dizzyEnabled: true,
    vfxEnabled: true,

    // Hiệu ứng xuất hiện
    entranceEnabled: true,
    entranceMode: "random",
    entranceUseScreenEdge: true,
    entranceGreetingEnabled: true,

    // Audio Visualizer
    visualizerEnabled: true,
    visualizerMode: "bars",
    visualizerColorStart: "#7ad7ff",
    visualizerColorEnd: "#ff9ec9",
    visualizerSpeakColorStart: "#ff9ec9",
    visualizerSpeakColorEnd: "#ffe08a",
    pinBarsAboveTaskbar: true,
    taskbarGapPx: 6,
    audioThreshold: 0.02,

    // Theo dõi cửa sổ
    windowTrackingEnabled: true,
    browserSiteTracking: true,
    gamingBehavior: "disable_idle",
    windowDwellMs: 6000,
    windowCooldownMs: 45000,
    idleThresholdSec: 180,
    privateKeywords: "incognito, inprivate, ẩn danh, bitwarden, keepass, 1password",
    windowDebugLog: false,
};

export function loadStoredSettings(): SthenoSettings {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw) as Partial<SthenoSettings>;
        return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

export function loadStoredMemories(): MemoryItem[] {
    try {
        const raw = localStorage.getItem(MEMORIES_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as MemoryItem[]) : [];
    } catch {
        return [];
    }
}