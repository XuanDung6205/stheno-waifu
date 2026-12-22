export type SettingsTab = "general" | "ai" | "avatar" | "memory";
export type AvatarEngine = "live2d" | "vrm";
export type MemorySubject = "user" | "stheno";

export interface MemoryItem {
    id: string;
    subject: MemorySubject;
    text: string;
    pinned: boolean;
    createdAt: string;
}

export interface SthenoSettings {
    // Chung
    micDevice: string;
    bargeInEnabled: boolean;
    alwaysOnTop: boolean;
    startMinimized: boolean;
    subtitleHideSec: number;
    // AI Model
    ollamaModel: string;
    ollamaUrl: string;
    temperature: number;
    contextWindow: number;
    ttsEnabled: boolean;
    ttsEngine: string;
    sttEngine: string;
    // Avatar
    avatarEngine: AvatarEngine;
    live2dModel: string;
    idleMotionEnabled: boolean;
    gazeTrackingEnabled: boolean;
    maxFps: number;
}

export const SETTINGS_STORAGE_KEY = "stheno_settings_v1";
export const MEMORIES_STORAGE_KEY = "stheno_memories_v1";

export const DEFAULT_SETTINGS: SthenoSettings = {
    micDevice: "Microphone Array (Realtek)",
    bargeInEnabled: true,
    alwaysOnTop: true,
    startMinimized: false,
    subtitleHideSec: 3,
    ollamaModel: "stheno-v2-q6:latest",
    ollamaUrl: "http://127.0.0.1:11434",
    temperature: 0.7,
    contextWindow: 8,
    ttsEnabled: true,
    ttsEngine: "OmniVoice TTS",
    sttEngine: "VietNote-Zipformer-78M",
    avatarEngine: "live2d",
    live2dModel: "stheno_original",
    idleMotionEnabled: true,
    gazeTrackingEnabled: true,
    maxFps: 60,
};

export const DEFAULT_MEMORIES: MemoryItem[] = [
    {
        id: "m1",
        subject: "user",
        text: "Dũng đang làm đồ án Spring Boot",
        pinned: true,
        createdAt: "2026-12-14",
    },
    {
        id: "m2",
        subject: "user",
        text: "Dũng hay chơi Wuthering Waves",
        pinned: false,
        createdAt: "2026-12-15",
    },
    {
        id: "m3",
        subject: "stheno",
        text: "Thích trà đào, bánh mì và trò chuyện buổi tối",
        pinned: false,
        createdAt: "2026-12-16",
    },
    {
        id: "m4",
        subject: "user",
        text: "Đang dựng lâu đài trong Minecraft",
        pinned: false,
        createdAt: "2026-12-16",
    },
];

export function loadStoredSettings(): SthenoSettings {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (!raw) return DEFAULT_SETTINGS;
        return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
        return DEFAULT_SETTINGS;
    }
}

export function loadStoredMemories(): MemoryItem[] {
    try {
        const raw = localStorage.getItem(MEMORIES_STORAGE_KEY);
        if (!raw) return DEFAULT_MEMORIES;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : DEFAULT_MEMORIES;
    } catch {
        return DEFAULT_MEMORIES;
    }
}