import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { NaturalMotionController } from "./naturalMotion";

export type TaskbarHideState = "idle" | "dropping" | "hidden" | "returning";
export type TaskbarHideReason = "none" | "angry" | "idle" | "private" | "gaming";

export interface TaskbarHideOptions {
    controller: NaturalMotionController;
    /** Trả về Y mép trên taskbar (px vật lý) trên màn hình chứa cửa sổ hiện tại */
    getTaskbarTopY?: () => Promise<number | null>;
    isPositionLocked?: () => boolean;
    /** Có tụt hẳn 0px thay vì ló nửa trên 2 tai mèo hay không */
    fullyHide?: boolean;
    /** Khoảng nghỉ ngẫu nhiên giữa 2 lần ngoi lên nhìn khi dỗi (ms) */
    peekIntervalMs?: [number, number];
    /** Thời lượng mỗi lần ngoi lên nhìn & vẫy tai khi dỗi (ms) */
    peekDurationMs?: [number, number];
    /** Thời gian tối đa trốn do dỗi trước khi tự nguôi trồi lên (ms) */
    angryMaxHideMs?: number;
    /** Tổng thời gian xoa đầu cần tích lũy để hết dỗi (ms) */
    angrySootheMs?: number;
    /** Thời lượng trốn trong trạng thái idle (ms) */
    idleHideDurationMs?: [number, number];
    /** Đọc động thời lượng trốn khi dỗi (ms) theo Settings */
    getAngryMaxHideMs?: () => number;
    /** Đọc động thời lượng trốn khi idle (ms) theo Settings */
    getIdleHideDurationMs?: () => [number, number];
    /** Thời gian giữ ngoi tối đa thêm nếu user đậu chuột trên đầu lúc hết giờ idle (ms) */
    idleHoverGraceMs?: number;
    /** Độ trễ trước khi tụt xuống lại sau khi rời chuột ở chế độ idle (ms) */
    idleLeaveDelayMs?: number;
    /** Khoảng nghỉ & thời lượng ngoi lén khi mở tab riêng tư (ms) */
    privatePeekIntervalMs?: [number, number];
    privatePeekDurationMs?: [number, number];
    /** Khoảng nghỉ & thời lượng ngoi nhẹ khi chơi game (ms) */
    gamingPeekIntervalMs?: [number, number];
    gamingPeekDurationMs?: [number, number];
    onStateChange?: (state: TaskbarHideState, reason: TaskbarHideReason) => void;
    onSoothingChange?: (soothing: boolean, progress: number) => void;
    onAngrySootheMid?: () => void;
    onAngrySoothed?: () => void;
    onIdleHoverPeek?: (side: -1 | 1) => void;
    onPrivatePeek?: (side: -1 | 1) => void;
}

export interface TaskbarHideHandle {
    hide: (
        reason?: Exclude<TaskbarHideReason, "none">,
        opts?: { force?: boolean; returnPosOverride?: { x: number; y: number } | null }
    ) => Promise<void>;
    peekNow: (durationMs?: number) => void;
    show: () => Promise<void>;
    toggle: () => Promise<void>;
    setPatting: (active: boolean) => void;
    setIdleHover: (hovering: boolean, side?: -1 | 1) => void;
    /** Gọi khi người dùng nắm kéo trực tiếp khỏi taskbar (không kéo cửa sổ quay lại returnPos) */
    cancelForUserDrag: () => void;
    getState: () => TaskbarHideState;
    getReason: () => TaskbarHideReason;
    dispose: () => void;
}

const ANGRY_SOOTHE_DECAY = 0.45;
const SOOTHE_TICK_MS = 50;
const IDLE_HOVER_VFX_COOLDOWN_MS = 1500;
const REASON_PRIORITY: Record<TaskbarHideReason, number> = {
    none: 0,
    idle: 1,
    angry: 2,
    gaming: 3,
    private: 4,
};

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const randRange = (min: number, max: number) => min + Math.random() * (max - min);
const easeInOutCubic = (t: number) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function createTaskbarHideController({
    controller,
    getTaskbarTopY,
    isPositionLocked = () => false,
    fullyHide = false,
    peekIntervalMs = [6000, 9000],
    peekDurationMs = [2200, 3000],
    angryMaxHideMs = 15000,
    angrySootheMs = 1500,
    idleHideDurationMs = [15000, 15000],
    getAngryMaxHideMs,
    getIdleHideDurationMs,
    idleHoverGraceMs = 4500,
    idleLeaveDelayMs = 380,
    privatePeekIntervalMs = [9000, 16000],
    privatePeekDurationMs = [2000, 2800],
    gamingPeekIntervalMs = [28000, 45000],
    gamingPeekDurationMs = [2000, 2800],
    onStateChange,
    onSoothingChange,
    onAngrySootheMid,
    onAngrySoothed,
    onIdleHoverPeek,
    onPrivatePeek,
}: TaskbarHideOptions): TaskbarHideHandle {
    let disposed = false;
    const resolveAngryMaxMs = () => getAngryMaxHideMs?.() ?? angryMaxHideMs;
    const resolveIdleHideRange = () => getIdleHideDurationMs?.() ?? idleHideDurationMs;
    let state: TaskbarHideState = "idle";
    let reason: TaskbarHideReason = "none";
    let runId = 0;
    let returnPos: { x: number; y: number } | null = null;
    let lastReturnPos: { x: number; y: number } | null = null;

    let peekTimer: number | null = null;
    let returnTimer: number | null = null;
    let autoReturnTimer: number | null = null;
    let angerPulseTimer: number | null = null;
    let leaveHoverTimer: number | null = null;
    let sootheTickTimer: number | null = null;

    let angryRemainingMs = 0;
    let angryTimerStartedAt = 0;
    let patting = false;
    let sootheMs = 0;
    let sootheLastAt = 0;
    let midSootheFired = false;

    let idleHovering = false;
    let idleBaseExpired = false;
    let idleMaxReturnAt = 0;
    let lastIdlePeekVfxAt = -Infinity;

    const restMode = () => (fullyHide ? "hidden" : "tucked");

    const setState = (next: TaskbarHideState) => {
        if (next === state) return;
        state = next;
        onStateChange?.(next, reason);
    };

    const stopSootheLoop = () => {
        if (sootheTickTimer !== null) {
            window.clearInterval(sootheTickTimer);
            sootheTickTimer = null;
        }
    };

    const clearTimers = () => {
        if (peekTimer !== null) {
            window.clearTimeout(peekTimer);
            peekTimer = null;
        }
        if (returnTimer !== null) {
            window.clearTimeout(returnTimer);
            returnTimer = null;
        }
        if (autoReturnTimer !== null) {
            window.clearTimeout(autoReturnTimer);
            autoReturnTimer = null;
        }
        if (angerPulseTimer !== null) {
            window.clearTimeout(angerPulseTimer);
            angerPulseTimer = null;
        }
        if (leaveHoverTimer !== null) {
            window.clearTimeout(leaveHoverTimer);
            leaveHoverTimer = null;
        }
        stopSootheLoop();
    };

    const resetSessionFlags = () => {
        patting = false;
        sootheMs = 0;
        midSootheFired = false;
        angryRemainingMs = 0;
        idleHovering = false;
        idleBaseExpired = false;
    };

    const resolveTaskbarTopY = async (scale: number): Promise<number | null> => {
        if (getTaskbarTopY) {
            const custom = await getTaskbarTopY();
            if (typeof custom === "number" && Number.isFinite(custom)) return custom;
        }
        const monitor = await currentMonitor();
        if (!monitor) return null;
        return monitor.position.y + monitor.size.height - Math.round(48 * scale);
    };

    const animateWindowTo = async (
        targetX: number,
        targetY: number,
        scale: number,
        myRun: number,
        feedPhysics: boolean
    ): Promise<boolean> => {
        const win = getCurrentWindow();
        const startPos = await win.innerPosition();
        if (disposed || myRun !== runId) return false;

        const startX = startPos.x;
        const startY = startPos.y;
        const dist = Math.hypot(targetX - startX, targetY - startY);
        if (dist < 2) {
            await win.setPosition(new PhysicalPosition(targetX, targetY));
            return !disposed && myRun === runId;
        }

        const durationMs = clamp(dist / 1.8, 220, 620);
        const startAt = performance.now();
        let prevX = startX;
        let prevY = startY;
        let prevAt = startAt;

        while (!disposed && myRun === runId) {
            const now = performance.now();
            const t = clamp((now - startAt) / durationMs, 0, 1);
            const eased = easeInOutCubic(t);
            const nextX = Math.round(startX + (targetX - startX) * eased);
            const nextY = Math.round(startY + (targetY - startY) * eased);

            await win.setPosition(new PhysicalPosition(nextX, nextY));
            if (disposed || myRun !== runId) return false;

            if (feedPhysics) {
                const dtSec = Math.max(0.012, (now - prevAt) / 1000);
                controller.pushDragVelocity(
                    (nextX - prevX) / scale / dtSec,
                    (nextY - prevY) / scale / dtSec,
                    0
                );
            }
            prevX = nextX;
            prevY = nextY;
            prevAt = now;

            if (t >= 1) break;
            await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        }

        if (feedPhysics && !disposed && myRun === runId) {
            controller.notifyDragStop(360);
        }
        return !disposed && myRun === runId;
    };

    const startTimersForReason = (r: TaskbarHideReason) => {
        angryRemainingMs = resolveAngryMaxMs();
        if (r === "angry") {
            angryRemainingMs = angryMaxHideMs;
            startAngryAutoReturnTimer();
            scheduleNextPeek();
            scheduleAngerPulse();
        } else if (r === "idle") {
            startIdleAutoReturnTimer();
        } else if (r === "private" || r === "gaming") {
            scheduleNextPeek();
        }
    };

    const scheduleNextPeek = () => {
        if (peekTimer !== null) window.clearTimeout(peekTimer);
        if (disposed || state !== "hidden") return;
        if (reason === "angry" && patting) return;
        if (reason !== "angry" && reason !== "private" && reason !== "gaming") return;

        const range =
            reason === "private"
                ? privatePeekIntervalMs
                : reason === "gaming"
                    ? gamingPeekIntervalMs
                    : peekIntervalMs;
        peekTimer = window.setTimeout(() => {
            peekTimer = null;
            if (disposed || state !== "hidden") return;
            if (reason === "angry" && patting) return;
            peekNow();
        }, randRange(range[0], range[1]));
    };

    const peekNow = (durationMs?: number) => {
        if (disposed || state !== "hidden") return;
        if (peekTimer !== null) {
            window.clearTimeout(peekTimer);
            peekTimer = null;
        }
        if (returnTimer !== null) {
            window.clearTimeout(returnTimer);
            returnTimer = null;
        }
        controller.setTaskbarMode("peek");
        if (reason === "private") {
            onPrivatePeek?.(Math.random() < 0.5 ? -1 : 1);
        }
        const range =
            reason === "private"
                ? privatePeekDurationMs
                : reason === "gaming"
                    ? gamingPeekDurationMs
                    : peekDurationMs;
        const holdMs = durationMs ?? randRange(range[0], range[1]);
        returnTimer = window.setTimeout(() => {
            returnTimer = null;
            if (disposed || state !== "hidden") return;
            if (reason === "idle" && idleHovering) return;
            controller.setTaskbarMode(restMode());
            if (reason === "angry" || reason === "private" || reason === "gaming") {
                scheduleNextPeek();
            }
        }, holdMs);
    };

    const scheduleAngerPulse = () => {
        if (angerPulseTimer !== null) window.clearTimeout(angerPulseTimer);
        if (disposed || state !== "hidden" || reason !== "angry") return;
        const interval = patting || midSootheFired ? 3600 : 2100;
        angerPulseTimer = window.setTimeout(() => {
            angerPulseTimer = null;
            if (disposed || state !== "hidden" || reason !== "angry") return;
            controller.pulseAngry();
            scheduleAngerPulse();
        }, interval);
    };

    const startAngryAutoReturnTimer = () => {
        if (autoReturnTimer !== null) window.clearTimeout(autoReturnTimer);
        if (disposed || state !== "hidden" || reason !== "angry" || patting) return;
        const waitMs = Math.max(0, angryRemainingMs);
        angryTimerStartedAt = performance.now();
        autoReturnTimer = window.setTimeout(() => {
            autoReturnTimer = null;
            if (disposed || state !== "hidden" || reason !== "angry") return;
            void show();
        }, waitMs);
    };

    const ensureSootheLoop = () => {
        if (sootheTickTimer !== null) return;
        sootheLastAt = performance.now();
        sootheTickTimer = window.setInterval(() => {
            const now = performance.now();
            const dt = clamp(now - sootheLastAt, 0, 150);
            sootheLastAt = now;

            if (disposed || state !== "hidden" || reason !== "angry") {
                stopSootheLoop();
                return;
            }

            if (patting) {
                sootheMs = Math.min(angrySootheMs, sootheMs + dt);
                const progress = sootheMs / angrySootheMs;
                if (!midSootheFired && sootheMs >= Math.min(550, angrySootheMs * 0.38)) {
                    midSootheFired = true;
                    onAngrySootheMid?.();
                }
                onSoothingChange?.(true, progress);
                if (sootheMs >= angrySootheMs) {
                    const done = onAngrySoothed;
                    resetSessionFlags();
                    stopSootheLoop();
                    onSoothingChange?.(false, 0);
                    done?.();
                    void show();
                }
            } else if (sootheMs > 0) {
                sootheMs = Math.max(0, sootheMs - dt * ANGRY_SOOTHE_DECAY);
                if (midSootheFired && sootheMs < Math.min(300, angrySootheMs * 0.2)) {
                    midSootheFired = false;
                }
                onSoothingChange?.(false, sootheMs / angrySootheMs);
                if (sootheMs === 0) stopSootheLoop();
            } else {
                stopSootheLoop();
            }
        }, SOOTHE_TICK_MS);
    };

    const startIdleAutoReturnTimer = () => {
        const idleRange = resolveIdleHideRange();
        const holdMs = randRange(idleRange[0], idleRange[1]);
        idleBaseExpired = false;
        idleMaxReturnAt = performance.now() + holdMs + idleHoverGraceMs;
        autoReturnTimer = window.setTimeout(() => {
            autoReturnTimer = null;
            if (disposed || state !== "hidden" || reason !== "idle") return;
            idleBaseExpired = true;
            if (!idleHovering) {
                void show();
                return;
            }
            const extraMs = Math.max(0, idleMaxReturnAt - performance.now());
            if (extraMs <= 50) {
                void show();
                return;
            }
            autoReturnTimer = window.setTimeout(() => {
                autoReturnTimer = null;
                if (disposed || state !== "hidden" || reason !== "idle") return;
                void show();
            }, extraMs);
        }, holdMs);
    };

    const hide = async (
        nextReason: Exclude<TaskbarHideReason, "none"> = "angry",
        opts?: { force?: boolean; returnPosOverride?: { x: number; y: number } | null }
    ) => {
        if (disposed || isPositionLocked()) return;
        const curPriority = REASON_PRIORITY[reason];
        const nextPriority = REASON_PRIORITY[nextReason];

        if (state === "hidden") {
            if (!opts?.force && nextPriority <= curPriority) return;
            clearTimers();
            const prevReason = reason;
            resetSessionFlags();
            reason = nextReason;
            if (opts?.returnPosOverride) {
                returnPos = opts.returnPosOverride;
                lastReturnPos = returnPos;
            }
            if (prevReason === "angry" && nextReason !== "angry") {
                controller.setPoutHold(false);
                controller.clearPout();
            }
            if (nextReason === "angry") {
                if (!controller.isPouting()) {
                    controller.triggerPout(angryMaxHideMs / 1000, 1);
                }
                controller.setPoutHold(true);
            }
            onStateChange?.("hidden", reason);
            controller.setTaskbarMode(restMode());
            startTimersForReason(reason);
            return;
        }

        if (state === "dropping") {
            if (!opts?.force && nextPriority <= curPriority) return;
            const prevReason = reason;
            reason = nextReason;
            if (opts?.returnPosOverride) {
                returnPos = opts.returnPosOverride;
                lastReturnPos = returnPos;
            }
            if (prevReason === "angry" && nextReason !== "angry") {
                controller.setPoutHold(false);
                controller.clearPout();
            }
            if (nextReason === "angry") {
                if (!controller.isPouting()) {
                    controller.triggerPout(resolveAngryMaxMs() / 1000, 1);
                }
                controller.setPoutHold(true);
            }
            onStateChange?.("dropping", reason);
            return;
        }

        if (
            state === "returning" &&
            !opts?.force &&
            nextReason !== "private" &&
            nextReason !== "gaming"
        ) {
            return;
        }

        const savedReturnPos =
            opts?.returnPosOverride ?? (state === "returning" ? lastReturnPos : null);
        clearTimers();
        resetSessionFlags();
        const myRun = ++runId;
        reason = nextReason;
        setState("dropping");

        if (nextReason === "angry") {
            if (!controller.isPouting()) {
                controller.triggerPout(angryMaxHideMs / 1000, 1);
            }
            controller.setPoutHold(true);
        }

        try {
            const win = getCurrentWindow();
            const [curPos, scale, monitor] = await Promise.all([
                win.innerPosition(),
                win.scaleFactor(),
                currentMonitor(),
            ]);
            if (disposed || myRun !== runId) return;

            const safeScale = Math.max(1, scale);
            const taskbarTopY = await resolveTaskbarTopY(safeScale);
            if (disposed || myRun !== runId || taskbarTopY === null) {
                if (reason === "angry") controller.setPoutHold(false);
                reason = "none";
                setState("idle");
                return;
            }

            const winW = Math.round(window.innerWidth * safeScale);
            const winH = Math.round(window.innerHeight * safeScale);
            const minX = monitor ? monitor.position.x : curPos.x;
            const maxX = monitor
                ? monitor.position.x + Math.max(0, monitor.size.width - winW)
                : curPos.x;
            const parkX = clamp(curPos.x, minX, maxX);
            const parkY = Math.round(taskbarTopY - winH);

            returnPos = savedReturnPos ?? { x: curPos.x, y: curPos.y };
            lastReturnPos = returnPos;
            controller.setHeadpat(false, 0);

            const landed = await animateWindowTo(parkX, parkY, safeScale, myRun, true);
            if (!landed || disposed || myRun !== runId) return;

            setState("hidden");
            controller.setTaskbarMode(restMode());
            startTimersForReason(reason);
        } catch (err) {
            console.warn("[Stheno] taskbarHide.hide lỗi:", err);
            if (myRun === runId && !disposed) {
                if (reason === "angry") controller.setPoutHold(false);
                controller.setTaskbarMode("none");
                reason = "none";
                setState("idle");
            }
        }
    };

    const show = async () => {
        if (disposed || state === "idle" || state === "returning") return;
        clearTimers();
        const prevReason = reason;
        resetSessionFlags();
        const myRun = ++runId;
        const targetReturn = returnPos;
        lastReturnPos = targetReturn;
        returnPos = null;

        if (prevReason === "angry") {
            controller.setPoutHold(false);
            controller.clearPout();
        }
        reason = "none";
        setState("returning");
        controller.setTaskbarMode("none");

        try {
            if (!targetReturn || isPositionLocked()) {
                setState("idle");
                return;
            }
            await new Promise<void>((resolve) => {
                window.setTimeout(resolve, 260);
            });
            if (disposed || myRun !== runId) return;

            const scale = Math.max(1, await getCurrentWindow().scaleFactor());
            if (disposed || myRun !== runId) return;
            await animateWindowTo(targetReturn.x, targetReturn.y, scale, myRun, true);
        } catch (err) {
            console.warn("[Stheno] taskbarHide.show lỗi:", err);
        } finally {

            if (myRun === runId && !disposed) {
                lastReturnPos = null;
                reason = "none";
                setState("idle");
            }
        }
    };

    const setPatting = (active: boolean) => {
        if (disposed || state !== "hidden" || reason !== "angry") return;
        if (active === patting) return;
        patting = active;

        if (active) {
            if (autoReturnTimer !== null) {
                window.clearTimeout(autoReturnTimer);
                autoReturnTimer = null;
                angryRemainingMs = Math.max(
                    1500,
                    angryRemainingMs - (performance.now() - angryTimerStartedAt)
                );
            }
            if (peekTimer !== null) {
                window.clearTimeout(peekTimer);
                peekTimer = null;
            }
            if (returnTimer !== null) {
                window.clearTimeout(returnTimer);
                returnTimer = null;
            }
            onSoothingChange?.(true, clamp(sootheMs / angrySootheMs, 0, 1));
            ensureSootheLoop();
        } else {
            onSoothingChange?.(false, clamp(sootheMs / angrySootheMs, 0, 1));
            startAngryAutoReturnTimer();
            scheduleNextPeek();
        }
    };

    const setIdleHover = (hovering: boolean, side: -1 | 1 = 1) => {
        if (disposed || state !== "hidden" || reason !== "idle") return;
        if (hovering) {
            if (leaveHoverTimer !== null) {
                window.clearTimeout(leaveHoverTimer);
                leaveHoverTimer = null;
            }
            if (!idleHovering) {
                idleHovering = true;
                controller.setTaskbarMode("peek");
                const now = performance.now();
                if (now - lastIdlePeekVfxAt >= IDLE_HOVER_VFX_COOLDOWN_MS) {
                    lastIdlePeekVfxAt = now;
                    onIdleHoverPeek?.(side);
                }
            }
            return;
        }

        if (!idleHovering || leaveHoverTimer !== null) return;
        leaveHoverTimer = window.setTimeout(() => {
            leaveHoverTimer = null;
            if (disposed || state !== "hidden" || reason !== "idle") return;
            idleHovering = false;
            if (idleBaseExpired) {
                void show();
            } else {
                controller.setTaskbarMode(restMode());
            }
        }, idleLeaveDelayMs);
    };

    const toggle = async () => {
        if (state === "hidden" || state === "dropping") await show();
        else await hide("angry");
    };

    const cancelForUserDrag = () => {
        if (state === "idle") return;
        clearTimers();
        resetSessionFlags();
        ++runId;
        returnPos = null;
        lastReturnPos = null;
        controller.setPoutHold(false);
        reason = "none";
        controller.setTaskbarMode("none");
        setState("idle");
    };

    return {
        hide,
        peekNow,
        show,
        toggle,
        setPatting,
        setIdleHover,
        cancelForUserDrag,
        getState: () => state,
        getReason: () => reason,
        dispose() {
            disposed = true;
            clearTimers();
            resetSessionFlags();
            ++runId;
            returnPos = null;
            lastReturnPos = null;
            controller.setPoutHold(false);
            reason = "none";
            controller.setTaskbarMode("none");
            state = "idle";
        },
    };
}