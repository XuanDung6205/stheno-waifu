import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type FormEvent,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
    QUICK_MENU_CARD_W,
    QUICK_MENU_EVENTS,
    QUICK_MENU_PAD,
    QUICK_MENU_WIN_W,
    splitTranscriptWords,
    type QuickMenuAction,
    type QuickMenuSnapshot,
} from "./types/quickMenu";
import { AssistantState } from "./types/quickMenu";
import { CHAT_HISTORY_EVENTS } from "./types/chatHistory";


const pillBtnStyle: CSSProperties = {
    border: "1px solid rgba(255, 255, 255, 0.25)",
    background: "rgba(20, 24, 34, 0.65)",
    color: "#f4f6fb",
    fontSize: 12,
    padding: "4px 10px",
    borderRadius: 999,
    cursor: "pointer",
    backdropFilter: "blur(6px)",
    whiteSpace: "nowrap",
};

const INITIAL_SNAPSHOT: QuickMenuSnapshot = {
    micStatus: "waiting",
    isSpeaking: false,
    sttStatus: "idle",
    sttPartial: "",
    sttError: "",
    wsStatus: "connecting",
    assistantState: "connecting",
};

const STATUS_META: Record<
    AssistantState,
    { label: string; color: string }
> = {
    standalone: { label: "Pet mode", color: "#94a3b8" },
    connecting: { label: "Đang kết nối...", color: "#fbbf24" },
    idle: { label: "Sẵn sàng", color: "#34d399" },
    listening: { label: "Đang nghe...", color: "#38bdf8" },
    thinking: { label: "Đang nghĩ...", color: "#c084fc" },
    speaking: { label: "Đang nói...", color: "#34d399" },
    disconnected: { label: "Mất kết nối WS", color: "#f87171" },
};

export default function QuickMenuApp() {
    const [snapshot, setSnapshot] = useState<QuickMenuSnapshot>(INITIAL_SNAPSHOT);
    const [draft, setDraft] = useState("");
    const [sttPartial, setSttPartial] = useState("");

    const sttPartialRef = useRef("");
    const cardRef = useRef<HTMLDivElement | null>(null);
    const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
    const lastWinHeightRef = useRef(0);
    const isTypingSentRef = useRef(false);
    const draftHasTextRef = useRef(false);
    const openedAtRef = useRef(0);

    const sendAction = (action: QuickMenuAction) => {
        void emit(QUICK_MENU_EVENTS.action, action);
    };

    const reportTyping = (active: boolean) => {
        if (isTypingSentRef.current === active) return;
        isTypingSentRef.current = active;
        sendAction({ type: "set_typing", typing: active });
    };

    const hideMenu = () => {
        reportTyping(false);
        void getCurrentWindow().hide();
    };

    const openChatHistory = async () => {
        try {
            const historyWindow = await WebviewWindow.getByLabel("chat-history");
            if (!historyWindow) {
                console.warn("[Stheno] Chưa khai báo window chat-history.");
                return;
            }
            await historyWindow.show();
            await historyWindow.setFocus();
            await emit(CHAT_HISTORY_EVENTS.opened);
            hideMenu();
        } catch (error) {
            console.error("[Stheno] Không thể mở lịch sử chat:", error);
        }
    };

    const openSettings = async () => {
        try {
            const settingsWindow = await WebviewWindow.getByLabel("settings");
            if (!settingsWindow) {
                console.warn("[Stheno] Chưa khai báo window settings.");
                return;
            }
            await settingsWindow.show();
            await settingsWindow.setFocus();
            hideMenu();
        } catch (error) {
            console.error("[Stheno] Không thể mở cửa sổ cài đặt:", error);
        }
    };

    // Đảm bảo nền cửa sổ phụ hoàn toàn trong suốt để bo góc không bị viền trắng
    useEffect(() => {
        document.documentElement.style.background = "transparent";
        document.body.style.background = "transparent";
        document.body.style.margin = "0";
        document.body.style.padding = "0";
        document.body.style.overflow = "hidden";
        const root = document.getElementById("root");
        if (root) root.style.background = "transparent";
    }, []);

    // Nghe state, STT final, focus và phím Esc
    useEffect(() => {
        let cancelled = false;
        const win = getCurrentWindow();
        const unlisteners: Array<() => void> = [];

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") hideMenu();
        };
        window.addEventListener("keydown", onKeyDown);

        void (async () => {
            const uState = await listen<QuickMenuSnapshot>(
                QUICK_MENU_EVENTS.state,
                (event) => {
                    const next = event.payload;
                    setSnapshot(next);
                    sttPartialRef.current = next.sttPartial;
                    setSttPartial(next.sttPartial);
                }
            );
            if (cancelled) return uState();
            unlisteners.push(uState);

            const uFinal = await listen<{ text: string }>(
                QUICK_MENU_EVENTS.sttFinal,
                (event) => {
                    const recognized = event.payload?.text?.trim();
                    if (!recognized) return;
                    setDraft((prev) =>
                        [prev.trim(), recognized].filter(Boolean).join(" ")
                    );
                    sttPartialRef.current = "";
                    setSttPartial("");
                }
            );
            if (cancelled) return uFinal();
            unlisteners.push(uFinal);

            const uOpened = await listen(QUICK_MENU_EVENTS.opened, () => {
                openedAtRef.current = performance.now();
                if (draftHasTextRef.current) reportTyping(true);
                requestAnimationFrame(() => chatInputRef.current?.focus());
            });
            if (cancelled) return uOpened();
            unlisteners.push(uOpened);

            const uFocus = await win.onFocusChanged(({ payload: focused }) => {
                if (focused) {
                    openedAtRef.current = performance.now();
                    if (draftHasTextRef.current) reportTyping(true);
                    requestAnimationFrame(() => chatInputRef.current?.focus());
                } else if (performance.now() - openedAtRef.current > 180) {
                    reportTyping(false);
                    void win.hide();
                }
            });

            if (cancelled) return uFocus();
            unlisteners.push(uFocus);

            await emit(QUICK_MENU_EVENTS.ready);
        })();

        return () => {
            cancelled = true;
            window.removeEventListener("keydown", onKeyDown);
            unlisteners.forEach((fn) => fn());
        };
    }, []);

    const draftWithTranscript = sttPartial
        ? `${draft}${draft && !/\s$/.test(draft) ? " " : ""}${sttPartial}`
        : draft;
    draftHasTextRef.current = draftWithTranscript.trim().length > 0;

    // Auto-resize textarea + tự co giãn chiều cao cửa sổ popup theo card
    useLayoutEffect(() => {
        const input = chatInputRef.current;
        if (input) {
            const maxHeight = 220;
            input.style.height = "auto";
            input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
            input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
        }

        const card = cardRef.current;
        if (!card) return;
        const nextHeight = Math.ceil(card.getBoundingClientRect().height) + QUICK_MENU_PAD * 2;
        if (Math.abs(nextHeight - lastWinHeightRef.current) >= 1) {
            lastWinHeightRef.current = nextHeight;
            void getCurrentWindow().setSize(
                new LogicalSize(QUICK_MENU_WIN_W, nextHeight)
            );
        }
    }, [draftWithTranscript, snapshot.sttError]);

    const sendQuickChat = () => {
        const text = draftWithTranscript.trim();
        if (!text) return;
        setDraft("");
        setSttPartial("");
        sttPartialRef.current = "";
        hideMenu();
        sendAction({ type: "send_chat", text });
    };

    const handleQuickSend = (e: FormEvent) => {
        e.preventDefault();
        sendQuickChat();
    };

    const { micStatus, isSpeaking, sttError, wsStatus, assistantState } = snapshot;
    const statusMeta = STATUS_META[assistantState];
    const micColor =
        micStatus === "active"
            ? "#34d399"
            : micStatus === "waiting"
                ? "#fbbf24"
                : micStatus === "error"
                    ? "#f87171"
                    : "#94a3b8";
    const micTitle =
        assistantState === "standalone"
            ? "Mic chỉ dùng khi bật AI backend"
            : micStatus === "active"
                ? "Mic đang bật (bấm để tắt)"
                : micStatus === "waiting"
                    ? "Mic đang khởi động (bấm để hủy)"
                    : micStatus === "error"
                        ? "Lỗi mic (bấm để thử lại)"
                        : "Mic đang tắt (bấm để bật)";

    return (
        <div style={{ padding: QUICK_MENU_PAD, boxSizing: "border-box" }}>
            <div
                ref={cardRef}
                onContextMenu={(e) => e.preventDefault()}
                style={{
                    width: QUICK_MENU_CARD_W,
                    borderRadius: 12,
                    padding: 12,
                    background: "rgba(18, 22, 32, 0.92)",
                    border: "1px solid rgba(255, 255, 255, 0.18)",
                    backdropFilter: "blur(10px)",
                    boxShadow: "0 6px 18px rgba(0, 0, 0, 0.4)",
                    color: "#f4f6fb",
                    fontSize: 12,
                    boxSizing: "border-box",
                    fontFamily: '"Segoe UI", system-ui, sans-serif'
                }}
            >
                <div
                    aria-label={`Trạng thái trợ lý: ${statusMeta.label}`}
                    style={{ display: "flex", gap: 6, marginBottom: 10 }}
                >
                    <button
                        type="button"
                        title={micTitle}
                        disabled={assistantState === "standalone"}
                        onClick={() => {
                            // Give immediate feedback while the main window starts
                            // the device and sends its authoritative snapshot.
                            setSnapshot((current) => ({
                                ...current,
                                micStatus:
                                    current.micStatus === "active" ||
                                        current.micStatus === "waiting"
                                        ? "off"
                                        : "waiting",
                            }));
                            sendAction({ type: "toggle_mic" });
                        }}
                        style={{
                            ...pillBtnStyle,
                            position: "relative",
                            width: 38,
                            height: 30,
                            padding: 0,
                            borderRadius: 8,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            opacity: assistantState === "standalone" ? 0.45 : 1,
                            cursor: assistantState === "standalone" ? "not-allowed" : "pointer",
                        }}
                    >
                        <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                            <line x1="12" y1="19" x2="12" y2="22" />
                            {micStatus === "off" && (
                                <line x1="3" y1="3" x2="21" y2="21" stroke="#f87171" />
                            )}
                        </svg>
                        <span
                            style={{
                                position: "absolute",
                                top: 4,
                                right: 4,
                                width: 6,
                                height: 6,
                                borderRadius: "50%",
                                background: micColor,
                                boxShadow: `0 0 4px ${micColor}`,
                            }}
                        />
                    </button>

                    <button
                        type="button"
                        onClick={() => {
                            sendAction({ type: "stop_speaking" });
                            hideMenu();
                        }}
                        style={{
                            ...pillBtnStyle,
                            flex: 1,
                            borderRadius: 8,
                            padding: "6px 8px",
                            opacity: isSpeaking ? 1 : 0.65,
                        }}
                    >
                        Dừng nói
                    </button>

                    <button
                        type="button"
                        title="Cuộc trò chuyện mới"
                        disabled={wsStatus !== "connected"}
                        onClick={() => {
                            setDraft("");
                            setSttPartial("");
                            sttPartialRef.current = "";
                            reportTyping(false);
                            sendAction({ type: "reset_chat" });
                        }}
                        style={{
                            ...pillBtnStyle,
                            borderRadius: 8,
                            padding: "6px 10px",
                            opacity: wsStatus === "connected" ? 1 : 0.45,
                            cursor: wsStatus === "connected" ? "pointer" : "not-allowed",
                        }}
                    >
                        ↻ Mới
                    </button>
                </div>

                <form
                    onSubmit={handleQuickSend}
                    style={{ display: "flex", alignItems: "flex-end", gap: 6 }}
                >
                    <textarea
                        ref={chatInputRef}
                        rows={1}
                        value={draftWithTranscript}
                        onKeyDown={(e) => {
                            if (
                                e.key !== "Enter" ||
                                e.shiftKey ||
                                e.nativeEvent.isComposing
                            ) {
                                return;
                            }
                            e.preventDefault();
                            sendQuickChat();
                        }}
                        onChange={(e) => {
                            const nextValue = e.currentTarget.value;
                            const partialWords = splitTranscriptWords(
                                sttPartialRef.current
                            ).length;
                            if (partialWords > 0) {
                                sttPartialRef.current = "";
                                setSttPartial("");
                                sendAction({ type: "suppress_partial", count: partialWords });
                            }
                            reportTyping(nextValue.trim().length > 0);
                            setDraft(nextValue);
                        }}
                        placeholder="Nhắn Stheno..."
                        style={{
                            flex: 1,
                            minWidth: 0,
                            minHeight: 34,
                            maxHeight: 220,
                            padding: "7px 10px",
                            borderRadius: 8,
                            border: "1px solid rgba(255, 255, 255, 0.16)",
                            background: "rgba(0, 0, 0, 0.35)",
                            color: "#f4f6fb",
                            fontSize: 13,
                            lineHeight: 1.4,
                            fontFamily: "inherit",
                            outline: "none",
                            resize: "none",
                            overflowY: "hidden",
                            boxSizing: "border-box",
                        }}
                    />
                    <button
                        type="submit"
                        disabled={!draftWithTranscript.trim()}
                        style={{
                            border: "none",
                            borderRadius: 8,
                            padding: "7px 12px",
                            background: draftWithTranscript.trim()
                                ? "#6366f1"
                                : "rgba(99, 102, 241, 0.45)",
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: draftWithTranscript.trim() ? "pointer" : "not-allowed",
                        }}
                    >
                        Gửi
                    </button>
                </form>

                {sttError && (
                    <div
                        style={{
                            marginTop: 6,
                            color: "#fca5a5",
                            fontSize: 11,
                            lineHeight: 1.4,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                        }}
                    >
                        {sttError}
                    </div>
                )}

                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        marginTop: 8,
                        paddingTop: 6,
                        borderTop: "1px solid rgba(255, 255, 255, 0.1)",
                    }}
                >
                    <span
                        title={statusMeta.label}
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                            flex: 1,
                            minWidth: 0,
                            fontSize: 11,
                            color: "rgba(244, 246, 251, 0.85)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                        }}
                    >
                        <span
                            style={{
                                width: 7,
                                height: 7,
                                borderRadius: "50%",
                                flexShrink: 0,
                                background: statusMeta.color,
                                boxShadow: `0 0 5px ${statusMeta.color}`,
                            }}
                        />
                        {statusMeta.label}
                    </span>
                    <button
                        type="button"
                        onClick={() => void openChatHistory()}
                        title="Lịch sử chat"
                        aria-label="Mở lịch sử chat"
                        style={{
                            background: "transparent",
                            border: "none",
                            color: "rgba(244, 246, 251, 0.78)",
                            display: "flex",
                            alignItems: "center",
                            cursor: "pointer",
                            padding: 0,
                        }}
                    >
                        <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                            <path d="M3 3v5h5" />
                            <path d="M12 7v5l3 2" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        onClick={() => void openSettings()}
                        title="Cài đặt"
                        aria-label="Mở cài đặt"
                        style={{
                            background: "transparent",
                            border: "none",
                            color: "rgba(244, 246, 251, 0.75)",
                            fontSize: 14,
                            cursor: "pointer",
                            padding: 0,
                            whiteSpace: "nowrap",
                        }}
                    >
                        ⚙
                    </button>
                    <button
                        type="button"
                        onClick={hideMenu}
                        style={{
                            background: "transparent",
                            border: "none",
                            color: "rgba(244, 246, 251, 0.7)",
                            fontSize: 11,
                            cursor: "pointer",
                            padding: 0,
                            whiteSpace: "nowrap",
                        }}
                    >
                        Đóng (Esc)
                    </button>
                </div>
            </div>
        </div>
    );
}
