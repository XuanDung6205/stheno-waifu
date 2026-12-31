export const QUICK_MENU_LABEL = "quick-menu";
export const QUICK_MENU_CARD_W = 270;
export const QUICK_MENU_PAD = 10;
export const QUICK_MENU_WIN_W = QUICK_MENU_CARD_W + QUICK_MENU_PAD * 2;
export const QUICK_MENU_EST_H = 170;


export const QUICK_MENU_EVENTS = {
    ready: "quick-menu:ready",
    opened: "quick-menu:opened",
    state: "quick-menu:state",
    sttFinal: "quick-menu:stt-final",
    action: "quick-menu:action",
} as const;

export type MicStatus = "off" | "waiting" | "active" | "error";
export type SttStatus = "idle" | "listening" | "processing" | "error";

export interface QuickMenuSnapshot {
    micStatus: MicStatus;
    isSpeaking: boolean;
    sttStatus: SttStatus;
    sttPartial: string;
    sttError: string;
    wsStatus: WsStatus;
    assistantState: AssistantState;
}

export type QuickMenuAction =
    | { type: "toggle_mic" }
    | { type: "stop_speaking" }
    | { type: "send_chat"; text: string }
    | { type: "reset_chat" }
    | { type: "set_typing"; typing: boolean }
    | { type: "suppress_partial"; count: number };

export type WsStatus =
    | "disabled"
    | "connecting"
    | "connected"
    | "disconnected";

export type AssistantState =
    | "standalone"
    | "connecting"
    | "idle"
    | "listening"
    | "thinking"
    | "speaking"
    | "disconnected";

export function splitTranscriptWords(text: string): string[] {
    return text.trim().split(/\s+/).filter(Boolean);
}