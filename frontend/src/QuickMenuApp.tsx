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
};

export default function QuickMenuApp() {
    const [snapshot, setSnapshot] = useState<QuickMenuSnapshot>(INITIAL_SNAPSHOT);
    const [draft, setDraft] = useState("");
    const [sttPartial, setSttPartial] = useState("");

    const sttPartialRef = useRef("");
    const cardRef = useRef<HTMLDivElement | null>(null);
    const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
    const lastWinHeightRef = useRef(0);
    const openedAtRef = useRef(0);

    const sendAction = (action: QuickMenuAction) => {
        void emit(QUICK_MENU_EVENTS.action, action);
    };

    const hideMenu = () => {
        void getCurrentWindow().hide();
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
                requestAnimationFrame(() => chatInputRef.current?.focus());
            });
            if (cancelled) return uOpened();
            unlisteners.push(uOpened);

            const uFocus = await win.onFocusChanged(({ payload: focused }) => {
                if (focused) {
                    openedAtRef.current = performance.now();
                    requestAnimationFrame(() => chatInputRef.current?.focus());
                } else if (performance.now() - openedAtRef.current > 180) {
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

    const { micStatus, isSpeaking, sttError } = snapshot;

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
                }}
            >
                <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                    <button
                        type="button"
                        onClick={() => sendAction({ type: "toggle_mic" })}
                        style={{
                            ...pillBtnStyle,
                            flex: 1,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 6,
                            borderRadius: 8,
                            padding: "6px 8px",
                        }}
                    >
                        <span
                            style={{
                                width: 8,
                                height: 8,
                                borderRadius: "50%",
                                background:
                                    micStatus === "active"
                                        ? "#34d399"
                                        : micStatus === "waiting"
                                            ? "#fbbf24"
                                            : micStatus === "error"
                                                ? "#f87171"
                                                : "#94a3b8",
                            }}
                        />
                        {micStatus === "active"
                            ? "Mic: Bật"
                            : micStatus === "waiting"
                                ? "Mic: Chờ chạm"
                                : micStatus === "error"
                                    ? "Mic: Lỗi"
                                    : "Mic: Tắt"}
                    </button>

                    <button
                        type="button"
                        onClick={() => {
                            sendAction({ type: "stop_speaking" });
                            hideMenu();
                        }}
                        style={{
                            ...pillBtnStyle,
                            borderRadius: 8,
                            padding: "6px 10px",
                            opacity: isSpeaking ? 1 : 0.65,
                        }}
                    >
                        Dừng nói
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
                        justifyContent: "space-between",
                        marginTop: 8,
                        paddingTop: 6,
                        borderTop: "1px solid rgba(255, 255, 255, 0.1)",
                    }}
                >
                    <button
                        type="button"
                        onClick={() => void openSettings()}
                        title="Mở cài đặt"
                        aria-label="Mở cài đặt"
                        style={{
                            background: "transparent",
                            border: "none",
                            color: "rgba(244, 246, 251, 0.7)",
                            fontSize: 11,
                            cursor: "pointer",
                            padding: 0,
                        }}
                    >
                        ⚙ Cài đặt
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
                        }}
                    >
                        Đóng (Esc)
                    </button>
                </div>
            </div>
        </div>
    );
}