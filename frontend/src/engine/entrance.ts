import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";

export type EntranceMode =
    | "hop"
    | "curtain"
    | "slide-left"
    | "slide-right"
    | "slide-auto";

const LAST_SEEN_KEY = "stheno.lastSeen.v1";
const HEARTBEAT_MS = 15_000;

const ALL_ENTER_CLASSES = [
    "stheno-enter-hidden",
    "stheno-enter-hop",
    "stheno-enter-curtain",
    "stheno-enter-slide-left",
    "stheno-enter-slide-right",
    "stheno-enter-dash-left",
    "stheno-enter-dash-right",
] as const;

let hasPlayedThisLaunch = false;
let heartbeatTimer: number | null = null;
let pagehideBound = false;

// Giữ tọa độ đích khi đang bay để replay liên tục không bị trôi cửa sổ
let activeFlightToken = 0;
let activeFlightTarget: { x: number; y: number } | null = null;

const POOLS = {
    firstTime: [
        "Xin chào! Cuối cùng cũng gọi mình dậy rồi à?",
        "Chào bạn nhé, từ giờ mình sẽ ở đây cùng bạn!",
    ],
    quickRestart: [
        "Ơ, vừa đi đâu quay lại nhanh vậy?",
        "Lại vừa restart à, sửa xong bug chưa đó?",
        "Ủa mới chớp mắt cái đã thấy gọi dậy nữa rồi!",
    ],
    shortBreak: [
        "Mừng bạn trở lại!",
        "Về rồi à, nãy giờ làm gì thế?",
        "Chào mừng quay lại~",
    ],
    longAway: [
        "Chào, lâu quá không gặp!",
        "Cuối cùng cũng nhớ tới mình rồi hả?",
        "Bỏ mình một mình lâu thế, mừng bạn trở lại!",
    ],
    lateNight: [
        "Khuya rồi mà còn bật máy à? Mừng bạn quay lại~",
        "Chào cú đêm nhé, nhớ đừng thức quá muộn đấy.",
    ],
    morning: [
        "Chào buổi sáng! Hôm nay làm gì nào?",
        "Buổi sáng tốt lành~",
    ],
} as const;

const clamp = (v: number, min: number, max: number) =>
    Math.max(min, Math.min(max, v));

const pick = (list: readonly string[]) =>
    list[Math.floor(Math.random() * list.length)];

function easeDash(t: number, dist: number): number {
    // Giảm hệ số overshoot khi bay quãng dài để không văng quá xa mép đối diện
    const s = clamp(2.0 - dist / 1200, 0.72, 1.65);
    const x = t - 1;
    return 1 + (s + 1) * x * x * x + s * x * x;
}

function readLastSeen(): number | null {
    try {
        const raw = window.localStorage.getItem(LAST_SEEN_KEY);
        const num = raw ? Number(raw) : Number.NaN;
        return Number.isFinite(num) && num > 0 ? num : null;
    } catch {
        return null;
    }
}

function writeLastSeen(ts = Date.now()) {
    try {
        window.localStorage.setItem(LAST_SEEN_KEY, String(ts));
    } catch {
        // Bỏ qua nếu storage bị chặn
    }
}

/** Ghi mốc hoạt động định kỳ (an toàn cả khi tắt `npm run tauri dev` bằng Ctrl+C) */
export function startPresenceHeartbeat(): () => void {
    if (heartbeatTimer === null) {
        heartbeatTimer = window.setInterval(() => writeLastSeen(), HEARTBEAT_MS);
    }
    const onHide = () => writeLastSeen();
    if (!pagehideBound) {
        pagehideBound = true;
        window.addEventListener("pagehide", onHide);
    }
    return () => {
        if (heartbeatTimer !== null) {
            window.clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
        if (pagehideBound) {
            pagehideBound = false;
            window.removeEventListener("pagehide", onHide);
        }
    };
}

export function pickEntranceGreeting(elapsedMs: number | null): string {
    const hour = new Date().getHours();

    if (elapsedMs === null) return pick(POOLS.firstTime);
    if (elapsedMs < 3 * 60_000) return pick(POOLS.quickRestart);
    if (elapsedMs >= 12 * 60 * 60_000) return pick(POOLS.longAway);
    if (hour >= 23 || hour < 5) return pick(POOLS.lateNight);
    if (hour >= 5 && hour < 10 && elapsedMs >= 2 * 60 * 60_000) {
        return pick(POOLS.morning);
    }
    return pick(POOLS.shortBreak);
}

function snapBackActiveFlight() {
    if (!activeFlightTarget) return;
    const target = activeFlightTarget;
    activeFlightTarget = null;
    try {
        const win = getCurrentWindow();
        void win.setPosition(
            new PhysicalPosition(Math.round(target.x), Math.round(target.y))
        );
    } catch {
        // Bỏ qua nếu ngoài môi trường Tauri
    }
}

export interface RunEntranceOptions {
    /** Thẻ bao quanh canvas PixiJS (không bọc `.stheno-bubble` để khỏi méo chữ) */
    targetEl: HTMLElement;
    mode?: EntranceMode;
    /** Di chuyển nguyên cửa sổ từ mép màn hình thật (mặc định: true cho slide-*) */
    useScreenEdge?: boolean;
    /** Bắn tia lấp lánh / chớp mắt ngay lúc hạ cánh */
    onLand?: () => void;
    /** Hiện câu chào lên `.stheno-bubble` */
    onGreet?: (text: string) => void;
    /** Bỏ qua chặn StrictMode (dùng khi replay test) */
    force?: boolean;
    /** Ghi đè thời gian vắng mặt giả lập (ms) để test câu chào */
    fakeElapsedMs?: number | null;
}

export function playEntranceAnimation(options: RunEntranceOptions): () => void {
    const {
        targetEl,
        mode = "hop",
        useScreenEdge = true,
        onLand,
        onGreet,
        force = false,
    } = options;

    if (hasPlayedThisLaunch && !force) {
        targetEl.classList.remove("stheno-enter-hidden");
        return () => { };
    }
    hasPlayedThisLaunch = true;

    const prevSeen = readLastSeen();
    const elapsedMs =
        options.fakeElapsedMs !== undefined
            ? options.fakeElapsedMs
            : prevSeen === null
                ? null
                : Math.max(0, Date.now() - prevSeen);
    writeLastSeen();

    const myToken = ++activeFlightToken;
    let cancelled = false;
    let rafId = 0;
    let landTimer: number | null = null;
    let cleanTimer: number | null = null;
    const curtainEls: HTMLElement[] = [];

    const clearTimers = () => {
        if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
        }
        if (landTimer !== null) {
            window.clearTimeout(landTimer);
            landTimer = null;
        }
        if (cleanTimer !== null) {
            window.clearTimeout(cleanTimer);
            cleanTimer = null;
        }
    };

    const playCssSlide = (dir: "left" | "right") => {
        const enterClass =
            dir === "left" ? "stheno-enter-slide-left" : "stheno-enter-slide-right";

        targetEl.classList.remove(...ALL_ENTER_CLASSES);
        void targetEl.offsetWidth;
        targetEl.classList.add(enterClass);

        landTimer = window.setTimeout(() => {
            onLand?.();
            onGreet?.(pickEntranceGreeting(elapsedMs));
        }, 540);

        cleanTimer = window.setTimeout(() => {
            targetEl.classList.remove(enterClass);
        }, 880);
    };

    const isSlideMode =
        mode === "slide-auto" ||
        mode === "slide-left" ||
        mode === "slide-right";

    if (isSlideMode) {
        const fallbackDir: "left" | "right" =
            mode === "slide-right" ? "right" : "left";

        if (!useScreenEdge) {
            snapBackActiveFlight();
            playCssSlide(fallbackDir);
        } else {
            (async () => {
                try {
                    const win = getCurrentWindow();
                    const [mon, winSize] = await Promise.all([
                        currentMonitor(),
                        win.outerSize(),
                    ]);
                    if (cancelled || myToken !== activeFlightToken) return;

                    let targetPos: { x: number; y: number };
                    if (activeFlightTarget) {
                        targetPos = activeFlightTarget;
                    } else {
                        const pos = await win.outerPosition();
                        if (cancelled || myToken !== activeFlightToken) return;
                        targetPos = { x: pos.x, y: pos.y };
                        activeFlightTarget = targetPos;
                    }

                    const dpr = window.devicePixelRatio || 1;
                    const monLeft = mon ? mon.position.x : 0;
                    const monRight = mon
                        ? mon.position.x + mon.size.width
                        : window.screen.width * dpr;

                    let dir: "left" | "right";
                    if (mode === "slide-left") {
                        dir = "left";
                    } else if (mode === "slide-right") {
                        dir = "right";
                    } else {
                        const centerX = targetPos.x + winSize.width / 2;
                        dir =
                            Math.abs(centerX - monLeft) <= Math.abs(monRight - centerX)
                                ? "left"
                                : "right";
                    }

                    const startX =
                        dir === "left" ? monLeft - winSize.width - 20 : monRight + 20;
                    const dist = Math.abs(targetPos.x - startX);
                    const durationMs = Math.round(clamp(420 + dist * 0.16, 500, 740));

                    // Đưa cửa sổ ra ngoài mép màn hình trước khi bật opacity lên
                    await win.setPosition(
                        new PhysicalPosition(Math.round(startX), Math.round(targetPos.y))
                    );
                    if (cancelled || myToken !== activeFlightToken) return;

                    const dashClass =
                        dir === "left"
                            ? "stheno-enter-dash-left"
                            : "stheno-enter-dash-right";

                    targetEl.style.setProperty("--stheno-dash-ms", `${durationMs}ms`);
                    targetEl.classList.remove(...ALL_ENTER_CLASSES);
                    void targetEl.offsetWidth;
                    targetEl.classList.add(dashClass);

                    const startAt = performance.now();
                    let movePending = false;

                    const tick = (now: number) => {
                        if (cancelled || myToken !== activeFlightToken) return;
                        const t = clamp((now - startAt) / durationMs, 0, 1);
                        const eased = easeDash(t, dist);
                        const nextX = startX + (targetPos.x - startX) * eased;

                        if (t >= 1) {
                            activeFlightTarget = null;
                            void win.setPosition(
                                new PhysicalPosition(
                                    Math.round(targetPos.x),
                                    Math.round(targetPos.y)
                                )
                            );
                            return;
                        }

                        if (!movePending) {
                            movePending = true;
                            win
                                .setPosition(
                                    new PhysicalPosition(
                                        Math.round(nextX),
                                        Math.round(targetPos.y)
                                    )
                                )
                                .finally(() => {
                                    movePending = false;
                                });
                        }

                        rafId = window.requestAnimationFrame(tick);
                    };

                    rafId = window.requestAnimationFrame(tick);

                    landTimer = window.setTimeout(() => {
                        onLand?.();
                        onGreet?.(pickEntranceGreeting(elapsedMs));
                    }, Math.round(durationMs * 0.84));

                    cleanTimer = window.setTimeout(() => {
                        targetEl.classList.remove(dashClass);
                        targetEl.style.removeProperty("--stheno-dash-ms");
                    }, durationMs + 120);
                } catch {
                    if (cancelled || myToken !== activeFlightToken) return;
                    activeFlightTarget = null;
                    playCssSlide(fallbackDir);
                }
            })();
        }
    } else {
        snapBackActiveFlight();

        const enterClass =
            mode === "curtain" ? "stheno-enter-curtain" : "stheno-enter-hop";

        if (mode === "curtain" && targetEl.parentElement) {
            const host = targetEl.parentElement;
            for (const side of ["left", "right"] as const) {
                const el = document.createElement("div");
                el.className = `stheno-curtain stheno-curtain-${side}`;
                host.appendChild(el);
                curtainEls.push(el);
            }
        }

        targetEl.classList.remove(...ALL_ENTER_CLASSES);
        void targetEl.offsetWidth;
        targetEl.classList.add(enterClass);

        const landDelay = mode === "curtain" ? 650 : 580;
        const cleanupDelay = mode === "curtain" ? 950 : 900;

        landTimer = window.setTimeout(() => {
            onLand?.();
            onGreet?.(pickEntranceGreeting(elapsedMs));
        }, landDelay);

        cleanTimer = window.setTimeout(() => {
            targetEl.classList.remove(enterClass);
            curtainEls.forEach((el) => el.remove());
        }, cleanupDelay);
    }

    return () => {
        cancelled = true;
        clearTimers();
        curtainEls.forEach((el) => el.remove());
        targetEl.style.removeProperty("--stheno-dash-ms");
        targetEl.classList.remove(...ALL_ENTER_CLASSES.slice(1));
        if (myToken === activeFlightToken) {
            snapBackActiveFlight();
        }
    };
}