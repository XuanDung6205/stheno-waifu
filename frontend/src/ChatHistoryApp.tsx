import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type FormEvent,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
    CHAT_HISTORY_EVENTS,
    type ChatHistoryAction,
    type ChatHistorySnapshot,
    type ChatSession,
} from "./types/chatHistory";

const DAY_MS = 24 * 60 * 60 * 1000;

// Dữ liệu xem trước khi backend chưa gửi event stheno://chat-history-state
function createPreviewSessions(): ChatSession[] {
    const now = Date.now();
    return [
        {
            id: "preview-1",
            title: "Test biểu cảm mắt trắng & miệng ^",
            isPinned: true,
            updatedAt: now - 15 * 60 * 1000,
            messages: [
                {
                    id: "m1",
                    role: "user",
                    content: "Thử mặt mất kết nối kiểu mắt trắng với miệng caret xem.",
                    createdAt: now - 20 * 60 * 1000,
                },
                {
                    id: "m2",
                    role: "assistant",
                    content: "Xong rồi nha, giờ rớt WS là nhìn đúng kiểu mất hồn luôn.",
                    createdAt: now - 15 * 60 * 1000,
                },
            ],
        },
        {
            id: "preview-2",
            title: "Chuyện buổi tối & nghỉ xả hơi",
            isPinned: false,
            updatedAt: now - DAY_MS - 30 * 60 * 1000,
            messages: [
                {
                    id: "m3",
                    role: "user",
                    content: "Tối nay hơi mệt nhẹ, nên làm gì cho đỡ chán?",
                    createdAt: now - DAY_MS - 35 * 60 * 1000,
                },
                {
                    id: "m4",
                    role: "assistant",
                    content: "Đừng cày code nặng nữa, làm ván nhẹ rồi đi ngủ sớm đi.",
                    createdAt: now - DAY_MS - 30 * 60 * 1000,
                },
            ],
        },
    ];
}

function getGroupLabel(session: ChatSession, startOfToday: number): string {
    if (session.isPinned) return "Ghim";
    if (session.updatedAt >= startOfToday) return "Hôm nay";
    if (session.updatedAt >= startOfToday - DAY_MS) return "Hôm qua";
    if (session.updatedAt >= startOfToday - 7 * DAY_MS) return "7 ngày trước";
    return "Cũ hơn";
}

function formatTime(ts: number): string {
    const d = new Date(ts);
    return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

const iconBtnStyle: CSSProperties = {
    border: "1px solid rgba(255, 255, 255, 0.14)",
    background: "rgba(255, 255, 255, 0.05)",
    color: "rgba(244, 246, 251, 0.85)",
    borderRadius: 7,
    padding: "4px 8px",
    fontSize: 11,
    cursor: "pointer",
    whiteSpace: "nowrap",
};

export default function ChatHistoryApp() {
    const [sessions, setSessions] = useState<ChatSession[]>(() => createPreviewSessions());
    const [activeSessionId, setActiveSessionId] = useState<string | null>("preview-1");
    const [selectedId, setSelectedId] = useState<string | null>("preview-1");
    const [syncedWithBackend, setSyncedWithBackend] = useState(false);

    const [search, setSearch] = useState("");
    const [draft, setDraft] = useState("");
    const [isPinnedWindow, setIsPinnedWindow] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingTitle, setEditingTitle] = useState("");
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [deleteMemories, setDeleteMemories] = useState(false);
    const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

    const openedAtRef = useRef(performance.now());
    const pinnedRef = useRef(false);
    const editingRef = useRef<string | null>(null);
    const confirmDeleteRef = useRef<string | null>(null);
    const msgEndRef = useRef<HTMLDivElement | null>(null);

    pinnedRef.current = isPinnedWindow;
    editingRef.current = editingId;
    confirmDeleteRef.current = confirmDeleteId;

    const emitAction = (action: ChatHistoryAction) => {
        void emit(CHAT_HISTORY_EVENTS.action, action);
    };

    const closeAllPopups = async () => {
        try {
            const qm = await WebviewWindow.getByLabel("quick-menu");
            await qm?.hide();
        } catch {
            // Bỏ qua nếu quick-menu không khả dụng
        }
        try {
            await getCurrentWindow().hide();
        } catch (error) {
            console.error("[Stheno] Không thể ẩn cửa sổ lịch sử:", error);
        }
    };

    // Giữ nền trong suốt để bo góc sạch sẽ
    useEffect(() => {
        document.documentElement.style.background = "transparent";
        document.body.style.background = "transparent";
        document.body.style.margin = "0";
        document.body.style.padding = "0";
        document.body.style.overflow = "hidden";
        const root = document.getElementById("root");
        if (root) root.style.background = "transparent";
    }, []);

    // Lắng nghe state, mở lại, mất focus (click ngoài đóng tất cả) & Esc
    useEffect(() => {
        let cancelled = false;
        const win = getCurrentWindow();
        const unlisteners: Array<() => void> = [];
        openedAtRef.current = performance.now();

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (editingRef.current) {
                setEditingId(null);
                return;
            }
            if (confirmDeleteRef.current) {
                setConfirmDeleteId(null);
                return;
            }
            void closeAllPopups();
        };
        window.addEventListener("keydown", onKeyDown);

        void (async () => {
            const uState = await listen<ChatHistorySnapshot>(
                CHAT_HISTORY_EVENTS.state,
                (event) => {
                    const next = event.payload;
                    setSyncedWithBackend(true);
                    setSessions(next.sessions);
                    setActiveSessionId(next.activeSessionId);
                    setSelectedId((prev) =>
                        prev && next.sessions.some((s) => s.id === prev)
                            ? prev
                            : next.activeSessionId ?? next.sessions[0]?.id ?? null
                    );
                }
            );
            if (cancelled) return uState();
            unlisteners.push(uState);

            const uOpened = await listen(CHAT_HISTORY_EVENTS.opened, () => {
                openedAtRef.current = performance.now();
                setEditingId(null);
                setConfirmDeleteId(null);
            });
            if (cancelled) return uOpened();
            unlisteners.push(uOpened);

            const uFocus = await win.onFocusChanged(({ payload: focused }) => {
                if (focused) {
                    openedAtRef.current = performance.now();
                    return;
                }
                if (pinnedRef.current) return;
                if (performance.now() - openedAtRef.current > 250) {
                    void closeAllPopups();
                }
            });
            if (cancelled) return uFocus();
            unlisteners.push(uFocus);

            await emit(CHAT_HISTORY_EVENTS.ready);
        })();

        return () => {
            cancelled = true;
            window.removeEventListener("keydown", onKeyDown);
            unlisteners.forEach((fn) => fn());
        };
    }, []);

    const selectedSession = useMemo(
        () => sessions.find((s) => s.id === selectedId) ?? null,
        [sessions, selectedId]
    );

    useEffect(() => {
        msgEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [selectedSession?.id, selectedSession?.messages.length]);

    const groupedSessions = useMemo(() => {
        const q = search.trim().toLowerCase();
        const filtered = sessions
            .filter((s) => {
                if (!q) return true;
                if (s.title.toLowerCase().includes(q)) return true;
                return s.messages.some((m) => m.content.toLowerCase().includes(q));
            })
            .sort((a, b) => {
                if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
                return b.updatedAt - a.updatedAt;
            });

        const d = new Date();
        d.setHours(0, 0, 0, 0);
        const startOfToday = d.getTime();
        const order = ["Ghim", "Hôm nay", "Hôm qua", "7 ngày trước", "Cũ hơn"];
        const buckets = new Map<string, ChatSession[]>();

        for (const item of filtered) {
            const label = getGroupLabel(item, startOfToday);
            const list = buckets.get(label) ?? [];
            list.push(item);
            buckets.set(label, list);
        }

        return order
            .map((label) => ({ label, items: buckets.get(label) ?? [] }))
            .filter((g) => g.items.length > 0);
    }, [sessions, search]);

    const handleNewSession = () => {
        emitAction({ type: "new_session" });
        if (!syncedWithBackend) {
            const id = `local-${Date.now()}`;
            const created: ChatSession = {
                id,
                title: "Đoạn chat mới",
                isPinned: false,
                updatedAt: Date.now(),
                messages: [],
            };
            setSessions((prev) => [created, ...prev]);
            setActiveSessionId(id);
            setSelectedId(id);
        }
    };

    const handleSelectSession = (id: string) => {
        setSelectedId(id);
        setConfirmDeleteId(null);
    };

    const handleSetActive = (id: string) => {
        setActiveSessionId(id);
        emitAction({ type: "select_session", sessionId: id });
    };

    const handleTogglePin = (session: ChatSession) => {
        emitAction({ type: "toggle_pin", sessionId: session.id });
        if (!syncedWithBackend) {
            setSessions((prev) =>
                prev.map((s) => (s.id === session.id ? { ...s, isPinned: !s.isPinned } : s))
            );
        }
    };

    const startRename = (session: ChatSession) => {
        setEditingId(session.id);
        setEditingTitle(session.title);
        setConfirmDeleteId(null);
    };

    const commitRename = () => {
        const clean = editingTitle.trim();
        if (!editingId || !clean) {
            setEditingId(null);
            return;
        }
        emitAction({ type: "rename_session", sessionId: editingId, title: clean });
        if (!syncedWithBackend) {
            setSessions((prev) =>
                prev.map((s) => (s.id === editingId ? { ...s, title: clean } : s))
            );
        }
        setEditingId(null);
    };

    const handleConfirmDelete = (sessionId: string) => {
        emitAction({ type: "delete_session", sessionId, deleteMemories });
        if (!syncedWithBackend) {
            setSessions((prev) => {
                const rest = prev.filter((s) => s.id !== sessionId);
                if (selectedId === sessionId) setSelectedId(rest[0]?.id ?? null);
                if (activeSessionId === sessionId) setActiveSessionId(rest[0]?.id ?? null);
                return rest;
            });
        }
        setConfirmDeleteId(null);
        setDeleteMemories(false);
    };

    const handleSendReply = (e: FormEvent) => {
        e.preventDefault();
        const text = draft.trim();
        if (!text || !selectedSession) return;
        setDraft("");
        setActiveSessionId(selectedSession.id);
        emitAction({ type: "send_message", sessionId: selectedSession.id, text });

        if (!syncedWithBackend) {
            const now = Date.now();
            setSessions((prev) =>
                prev.map((s) =>
                    s.id === selectedSession.id
                        ? {
                            ...s,
                            title:
                                s.messages.length === 0
                                    ? text.slice(0, 38)
                                    : s.title,
                            updatedAt: now,
                            messages: [
                                ...s.messages,
                                { id: `u-${now}`, role: "user", content: text, createdAt: now },
                            ],
                        }
                        : s
                )
            );
        }
    };

    const handleCopy = async (id: string, content: string) => {
        try {
            await navigator.clipboard.writeText(content);
            setCopiedMsgId(id);
            setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1200);
        } catch {
            // Bỏ qua lỗi quyền clipboard
        }
    };

    return (
        <div
            style={{
                width: "100vw",
                height: "100vh",
                padding: 8,
                boxSizing: "border-box",
            }}
        >
            <div
                style={{
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    borderRadius: 12,
                    overflow: "hidden",
                    background: "rgba(18, 22, 32, 0.95)",
                    border: "1px solid rgba(255, 255, 255, 0.16)",
                    boxShadow: "0 12px 32px rgba(0, 0, 0, 0.5)",
                    backdropFilter: "blur(12px)",
                    color: "#f4f6fb",
                    fontFamily: '"Segoe UI", system-ui, sans-serif',
                    fontSize: 13,
                }}
            >
                {/* Title bar (kéo thả cửa sổ được) */}
                <div
                    data-tauri-drag-region
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "9px 12px",
                        borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
                        userSelect: "none",
                        cursor: "move",
                    }}
                >
                    <span data-tauri-drag-region style={{ fontWeight: 600, fontSize: 13, flex: 1 }}>
                        Lịch sử trò chuyện
                        {!syncedWithBackend && (
                            <span
                                style={{
                                    marginLeft: 8,
                                    fontSize: 10,
                                    fontWeight: 500,
                                    padding: "2px 6px",
                                    borderRadius: 999,
                                    background: "rgba(251, 191, 36, 0.15)",
                                    color: "#fcd34d",
                                }}
                            >
                                Xem trước UI
                            </span>
                        )}
                    </span>

                    <button
                        type="button"
                        onClick={() => setIsPinnedWindow((v) => !v)}
                        title={
                            isPinnedWindow
                                ? "Đang ghim (click ngoài không đóng) — bấm để tắt"
                                : "Ghim cửa sổ (click ngoài sẽ không đóng)"
                        }
                        style={{
                            ...iconBtnStyle,
                            cursor: "pointer",
                            background: isPinnedWindow
                                ? "rgba(99, 102, 241, 0.3)"
                                : iconBtnStyle.background,
                            borderColor: isPinnedWindow
                                ? "rgba(129, 140, 248, 0.6)"
                                : "rgba(255, 255, 255, 0.14)",
                        }}
                    >
                        {isPinnedWindow ? "Đã ghim" : "Ghim"}
                    </button>

                    <button
                        type="button"
                        onClick={() => void closeAllPopups()}
                        title="Đóng (Esc)"
                        style={{ ...iconBtnStyle, padding: "4px 9px" }}
                    >
                        ✕
                    </button>
                </div>

                {/* Khung 2 cột */}
                <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                    {/* Cột trái: Danh sách phiên */}
                    <aside
                        style={{
                            width: 248,
                            flexShrink: 0,
                            display: "flex",
                            flexDirection: "column",
                            borderRight: "1px solid rgba(255, 255, 255, 0.08)",
                            background: "rgba(12, 15, 23, 0.55)",
                            padding: 10,
                            boxSizing: "border-box",
                            gap: 8,
                        }}
                    >
                        <button
                            type="button"
                            onClick={handleNewSession}
                            style={{
                                width: "100%",
                                padding: "8px 10px",
                                borderRadius: 8,
                                border: "1px solid rgba(129, 140, 248, 0.45)",
                                background: "rgba(99, 102, 241, 0.2)",
                                color: "#e0e7ff",
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: "pointer",
                                textAlign: "left",
                            }}
                        >
                            + Đoạn chat mới
                        </button>

                        <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.currentTarget.value)}
                            placeholder="Tìm phiên hoặc tin nhắn..."
                            style={{
                                width: "100%",
                                boxSizing: "border-box",
                                padding: "6px 9px",
                                borderRadius: 8,
                                border: "1px solid rgba(255, 255, 255, 0.12)",
                                background: "rgba(0, 0, 0, 0.3)",
                                color: "#f4f6fb",
                                fontSize: 12,
                                outline: "none",
                            }}
                        />

                        <div style={{ flex: 1, overflowY: "auto", paddingRight: 2 }}>
                            {groupedSessions.length === 0 && (
                                <div
                                    style={{
                                        color: "rgba(244, 246, 251, 0.45)",
                                        fontSize: 12,
                                        textAlign: "center",
                                        marginTop: 24,
                                    }}
                                >
                                    Không có phiên phù hợp
                                </div>
                            )}

                            {groupedSessions.map((group) => (
                                <div key={group.label} style={{ marginBottom: 12 }}>
                                    <div
                                        style={{
                                            fontSize: 10,
                                            textTransform: "uppercase",
                                            letterSpacing: 0.6,
                                            color: "rgba(244, 246, 251, 0.45)",
                                            padding: "0 6px 4px",
                                        }}
                                    >
                                        {group.label}
                                    </div>

                                    {group.items.map((session) => {
                                        const isSelected = session.id === selectedId;
                                        const isActive = session.id === activeSessionId;
                                        return (
                                            <div
                                                key={session.id}
                                                onClick={() => handleSelectSession(session.id)}
                                                style={{
                                                    padding: "7px 8px",
                                                    marginBottom: 3,
                                                    borderRadius: 8,
                                                    cursor: "pointer",
                                                    background: isSelected
                                                        ? "rgba(99, 102, 241, 0.22)"
                                                        : "transparent",
                                                    border: isSelected
                                                        ? "1px solid rgba(129, 140, 248, 0.4)"
                                                        : "1px solid transparent",
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        alignItems: "center",
                                                        gap: 5,
                                                    }}
                                                >
                                                    {isActive && (
                                                        <span
                                                            title="Phiên đang dùng"
                                                            style={{
                                                                width: 6,
                                                                height: 6,
                                                                borderRadius: "50%",
                                                                background: "#34d399",
                                                                flexShrink: 0,
                                                            }}
                                                        />
                                                    )}
                                                    <span
                                                        style={{
                                                            flex: 1,
                                                            minWidth: 0,
                                                            fontSize: 12,
                                                            fontWeight: isSelected ? 600 : 400,
                                                            overflow: "hidden",
                                                            textOverflow: "ellipsis",
                                                            whiteSpace: "nowrap",
                                                        }}
                                                    >
                                                        {session.title}
                                                    </span>
                                                </div>
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        justifyContent: "space-between",
                                                        marginTop: 2,
                                                        fontSize: 10,
                                                        color: "rgba(244, 246, 251, 0.45)",
                                                    }}
                                                >
                                                    <span>{session.messages.length} tin nhắn</span>
                                                    <span>{formatTime(session.updatedAt)}</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                    </aside>

                    {/* Cột phải: Nội dung phiên đang chọn */}
                    <section
                        style={{
                            flex: 1,
                            minWidth: 0,
                            display: "flex",
                            flexDirection: "column",
                        }}
                    >
                        {!selectedSession ? (
                            <div
                                style={{
                                    flex: 1,
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    color: "rgba(244, 246, 251, 0.45)",
                                    fontSize: 13,
                                }}
                            >
                                Chọn một phiên chat bên trái hoặc tạo đoạn mới
                            </div>
                        ) : (
                            <>
                                {/* Header phiên */}
                                <div
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 6,
                                        padding: "10px 14px",
                                        borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
                                    }}
                                >
                                    {editingId === selectedSession.id ? (
                                        <form
                                            onSubmit={(e) => {
                                                e.preventDefault();
                                                commitRename();
                                            }}
                                            style={{ flex: 1, display: "flex", gap: 6 }}
                                        >
                                            <input
                                                autoFocus
                                                value={editingTitle}
                                                onChange={(e) => setEditingTitle(e.currentTarget.value)}
                                                onBlur={commitRename}
                                                style={{
                                                    flex: 1,
                                                    minWidth: 0,
                                                    padding: "4px 8px",
                                                    borderRadius: 6,
                                                    border: "1px solid rgba(129, 140, 248, 0.6)",
                                                    background: "rgba(0, 0, 0, 0.35)",
                                                    color: "#f4f6fb",
                                                    fontSize: 12,
                                                    outline: "none",
                                                }}
                                            />
                                        </form>
                                    ) : (
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div
                                                style={{
                                                    fontWeight: 600,
                                                    fontSize: 13,
                                                    overflow: "hidden",
                                                    textOverflow: "ellipsis",
                                                    whiteSpace: "nowrap",
                                                }}
                                            >
                                                {selectedSession.title}
                                            </div>
                                        </div>
                                    )}

                                    {selectedSession.id !== activeSessionId && (
                                        <button
                                            type="button"
                                            onClick={() => handleSetActive(selectedSession.id)}
                                            style={{
                                                ...iconBtnStyle,
                                                background: "rgba(52, 211, 153, 0.16)",
                                                borderColor: "rgba(52, 211, 153, 0.4)",
                                                color: "#a7f3d0",
                                            }}
                                        >
                                            Tiếp tục phiên này
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => handleTogglePin(selectedSession)}
                                        style={iconBtnStyle}
                                    >
                                        {selectedSession.isPinned ? "Bỏ ghim" : "Ghim"}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => startRename(selectedSession)}
                                        style={iconBtnStyle}
                                    >
                                        Đổi tên
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setConfirmDeleteId(selectedSession.id);
                                            setDeleteMemories(false);
                                        }}
                                        style={{
                                            ...iconBtnStyle,
                                            color: "#fca5a5",
                                            borderColor: "rgba(248, 113, 113, 0.3)",
                                        }}
                                    >
                                        Xóa
                                    </button>
                                </div>

                                {/* Hộp xác nhận xóa inline (không cướp focus cửa sổ) */}
                                {confirmDeleteId === selectedSession.id && (
                                    <div
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 10,
                                            padding: "8px 14px",
                                            background: "rgba(127, 29, 29, 0.32)",
                                            borderBottom: "1px solid rgba(248, 113, 113, 0.3)",
                                            fontSize: 12,
                                        }}
                                    >
                                        <span style={{ flex: 1 }}>Xóa phiên chat này?</span>
                                        <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                                            <input
                                                type="checkbox"
                                                checked={deleteMemories}
                                                onChange={(e) => setDeleteMemories(e.currentTarget.checked)}
                                            />
                                            Xóa luôn ký ức trích xuất
                                        </label>
                                        <button
                                            type="button"
                                            onClick={() => handleConfirmDelete(selectedSession.id)}
                                            style={{
                                                ...iconBtnStyle,
                                                background: "#dc2626",
                                                borderColor: "#ef4444",
                                                color: "#fff",
                                            }}
                                        >
                                            Xác nhận
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setConfirmDeleteId(null)}
                                            style={iconBtnStyle}
                                        >
                                            Hủy
                                        </button>
                                    </div>
                                )}

                                {/* Danh sách tin nhắn */}
                                <div
                                    style={{
                                        flex: 1,
                                        overflowY: "auto",
                                        padding: "14px 16px",
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: 10,
                                    }}
                                >
                                    {selectedSession.messages.length === 0 && (
                                        <div
                                            style={{
                                                color: "rgba(244, 246, 251, 0.4)",
                                                fontSize: 12,
                                                textAlign: "center",
                                                marginTop: 28,
                                            }}
                                        >
                                            Chưa có tin nhắn nào trong phiên này
                                        </div>
                                    )}

                                    {selectedSession.messages.map((msg) => {
                                        const isUser = msg.role === "user";
                                        return (
                                            <div
                                                key={msg.id}
                                                style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    alignItems: isUser ? "flex-end" : "flex-start",
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        maxWidth: "78%",
                                                        padding: "8px 12px",
                                                        borderRadius: 12,
                                                        borderTopRightRadius: isUser ? 4 : 12,
                                                        borderTopLeftRadius: isUser ? 12 : 4,
                                                        background: isUser
                                                            ? "#4f46e5"
                                                            : "rgba(255, 255, 255, 0.08)",
                                                        border: isUser
                                                            ? "none"
                                                            : "1px solid rgba(255, 255, 255, 0.1)",
                                                        lineHeight: 1.45,
                                                        whiteSpace: "pre-wrap",
                                                        wordBreak: "break-word",
                                                    }}
                                                >
                                                    {msg.content}
                                                </div>
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        alignItems: "center",
                                                        gap: 8,
                                                        marginTop: 3,
                                                        fontSize: 10,
                                                        color: "rgba(244, 246, 251, 0.42)",
                                                    }}
                                                >
                                                    <span>{formatTime(msg.createdAt)}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleCopy(msg.id, msg.content)}
                                                        style={{
                                                            background: "transparent",
                                                            border: "none",
                                                            color: "rgba(244, 246, 251, 0.5)",
                                                            fontSize: 10,
                                                            padding: 0,
                                                            cursor: "pointer",
                                                        }}
                                                    >
                                                        {copiedMsgId === msg.id ? "Đã copy" : "Copy"}
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <div ref={msgEndRef} />
                                </div>

                                {/* Nhập tiếp ngay trong cửa sổ lịch sử */}
                                <form
                                    onSubmit={handleSendReply}
                                    style={{
                                        display: "flex",
                                        gap: 8,
                                        padding: "10px 14px",
                                        borderTop: "1px solid rgba(255, 255, 255, 0.08)",
                                    }}
                                >
                                    <input
                                        type="text"
                                        value={draft}
                                        onChange={(e) => setDraft(e.currentTarget.value)}
                                        placeholder="Nhắn tiếp vào phiên này..."
                                        style={{
                                            flex: 1,
                                            minWidth: 0,
                                            padding: "8px 11px",
                                            borderRadius: 8,
                                            border: "1px solid rgba(255, 255, 255, 0.14)",
                                            background: "rgba(0, 0, 0, 0.35)",
                                            color: "#f4f6fb",
                                            fontSize: 13,
                                            outline: "none",
                                        }}
                                    />
                                    <button
                                        type="submit"
                                        disabled={!draft.trim()}
                                        style={{
                                            border: "none",
                                            borderRadius: 8,
                                            padding: "8px 14px",
                                            background: draft.trim()
                                                ? "#6366f1"
                                                : "rgba(99, 102, 241, 0.4)",
                                            color: "#fff",
                                            fontSize: 12,
                                            fontWeight: 600,
                                            cursor: draft.trim() ? "pointer" : "not-allowed",
                                        }}
                                    >
                                        Gửi
                                    </button>
                                </form>
                            </>
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
}