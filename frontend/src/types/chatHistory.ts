export interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    content: string;
    createdAt: number;
}

export interface ChatSession {
    id: string;
    title: string;
    isPinned: boolean;
    updatedAt: number;
    messages: ChatMessage[];
}

export interface ChatHistorySnapshot {
    sessions: ChatSession[];
    activeSessionId: string | null;
}

export type ChatHistoryAction =
    | { type: "select_session"; sessionId: string }
    | { type: "new_session" }
    | { type: "rename_session"; sessionId: string; title: string }
    | { type: "toggle_pin"; sessionId: string }
    | { type: "delete_session"; sessionId: string; deleteMemories: boolean }
    | { type: "send_message"; sessionId: string; text: string };

export const CHAT_HISTORY_EVENTS = {
    ready: "stheno://chat-history-ready",
    opened: "stheno://chat-history-opened",
    state: "stheno://chat-history-state",
    action: "stheno://chat-history-action",
} as const;