import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { EdgeTuckSide, NaturalMotionController } from "./naturalMotion";

export type EdgeTuckState = "idle" | "tucking" | "tucked" | "returning";

export interface EdgeTuckOptions {
    controller: NaturalMotionController;
    isPositionLocked?: () => boolean;
    /** Độ trễ lần ngó đầu tiên sau khi nép vào mép (ms) */
    firstPeekDelayMs?: [number, number];
    /** Khoảng nghỉ giữa các lần nghiêng đầu ngó vào khi code (ms) */
    peekIntervalMs?: [number, number];
    /** Thời lượng mỗi lần nghiêng đầu ngó vào (ms) */
    peekDurationMs?: [number, number];
    onStateChange?: (state: EdgeTuckState, side: EdgeTuckSide) => void;
    onPeek?: (side: Exclude<EdgeTuckSide, "none">) => void;
}

export interface EdgeTuckHandle {
    tuck: (preferredSide?: Exclude<EdgeTuckSide, "none">) => Promise<void>;
    peekNow: (durationMs?: number) => void;
    show: () => Promise<void>;
    cancelForUserDrag: () => void;
    /** Hủy nép mép ngay lập tức và trả về tọa độ gốc để chuyển giao cho taskbarHide */
    cancelAndGetReturnPos: () => { x: number; y: number } | null;
    getState: () => EdgeTuckState;
    getSide: () => EdgeTuckSide;
    dispose: () => void;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const randRange = (min: number, max: number) => min + Math.random() * (max - min);
const easeInOutCubic = (t: number) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function createEdgeTuckController({
    controller,
    isPositionLocked = () => false,
    firstPeekDelayMs = [12000, 20000],
    peekIntervalMs = [30000, 60000],
    peekDurationMs = [2800, 3800],
    onStateChange,
    onPeek,
}: EdgeTuckOptions): EdgeTuckHandle {
    let disposed = false;
    let state: EdgeTuckState = "idle";
    let side: EdgeTuckSide = "none";
    let runId = 0;
    let returnPos: { x: number; y: number } | null = null;
    let peekTimer: number | null = null;
    let returnTimer: number | null = null;

    const setState = (next: EdgeTuckState) => {
        if (next === state) return;
        state = next;
        onStateChange?.(next, side);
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
    };

    const animateWindowTo = async (
        targetX: number,
        targetY: number,
        scale: number,
        myRun: number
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

        const durationMs = clamp(dist / 1.9, 200, 560);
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

            const dtSec = Math.max(0.012, (now - prevAt) / 1000);
            controller.pushDragVelocity(
                (nextX - prevX) / scale / dtSec,
                (nextY - prevY) / scale / dtSec,
                0
            );
            prevX = nextX;
            prevY = nextY;
            prevAt = now;

            if (t >= 1) break;
            await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        }

        if (!disposed && myRun === runId) {
            controller.notifyDragStop(280);
        }
        return !disposed && myRun === runId;
    };

    const scheduleNextPeek = (range: [number, number] = peekIntervalMs) => {
        if (peekTimer !== null) window.clearTimeout(peekTimer);
        if (disposed || state !== "tucked" || side === "none") return;
        peekTimer = window.setTimeout(() => {
            peekTimer = null;
            peekNow();
        }, randRange(range[0], range[1]));
    };

    const peekNow = (durationMs?: number) => {
        if (disposed || state !== "tucked" || side === "none") return;
        if (peekTimer !== null) {
            window.clearTimeout(peekTimer);
            peekTimer = null;
        }
        if (returnTimer !== null) {
            window.clearTimeout(returnTimer);
            returnTimer = null;
        }
        const activeSide = side;
        controller.setEdgeTuck(activeSide, "peek");
        onPeek?.(activeSide);

        const holdMs = durationMs ?? randRange(peekDurationMs[0], peekDurationMs[1]);
        returnTimer = window.setTimeout(() => {
            returnTimer = null;
            if (disposed || state !== "tucked" || side === "none") return;
            controller.setEdgeTuck(side, "tucked");
            scheduleNextPeek(peekIntervalMs);
        }, holdMs);
    };

    const tuck = async (preferredSide?: Exclude<EdgeTuckSide, "none">) => {
        if (disposed || state !== "idle" || isPositionLocked()) return;
        clearTimers();
        const myRun = ++runId;
        setState("tucking");

        try {
            const win = getCurrentWindow();
            const [curPos, scale, monitor] = await Promise.all([
                win.innerPosition(),
                win.scaleFactor(),
                currentMonitor(),
            ]);
            if (disposed || myRun !== runId) return;

            const safeScale = Math.max(1, scale);
            const winW = Math.round(window.innerWidth * safeScale);
            const winH = Math.round(window.innerHeight * safeScale);

            if (!monitor) {
                setState("idle");
                return;
            }

            const centerX = curPos.x + winW * 0.5;
            const monCenterX = monitor.position.x + monitor.size.width * 0.5;
            const chosenSide: Exclude<EdgeTuckSide, "none"> =
                preferredSide ?? (centerX < monCenterX ? "left" : "right");

            const parkX =
                chosenSide === "left"
                    ? monitor.position.x
                    : monitor.position.x + Math.max(0, monitor.size.width - winW);
            const parkY = clamp(
                curPos.y,
                monitor.position.y,
                monitor.position.y + Math.max(0, monitor.size.height - winH)
            );

            returnPos = { x: curPos.x, y: curPos.y };
            side = chosenSide;
            controller.setHeadpat(false, 0);

            const landed = await animateWindowTo(parkX, parkY, safeScale, myRun);
            if (!landed || disposed || myRun !== runId) return;

            setState("tucked");
            controller.setEdgeTuck(chosenSide, "tucked");
            scheduleNextPeek(firstPeekDelayMs);
        } catch (err) {
            console.warn("[Stheno] edgeTuck.tuck lỗi:", err);
            if (myRun === runId && !disposed) {
                side = "none";
                controller.setEdgeTuck("none", "none");
                setState("idle");
            }
        }
    };

    const show = async () => {
        if (disposed || state === "idle" || state === "returning") return;
        clearTimers();
        const myRun = ++runId;
        const targetReturn = returnPos;
        returnPos = null;
        side = "none";
        setState("returning");
        controller.setEdgeTuck("none", "none");

        try {
            if (!targetReturn || isPositionLocked()) {
                setState("idle");
                return;
            }
            await new Promise<void>((resolve) => {
                window.setTimeout(resolve, 220);
            });
            if (disposed || myRun !== runId) return;

            const scale = Math.max(1, await getCurrentWindow().scaleFactor());
            if (disposed || myRun !== runId) return;
            await animateWindowTo(targetReturn.x, targetReturn.y, scale, myRun);
        } catch (err) {
            console.warn("[Stheno] edgeTuck.show lỗi:", err);
        } finally {
            if (myRun === runId && !disposed) {
                side = "none";
                setState("idle");
            }
        }
    };

    const cancelForUserDrag = () => {
        if (state === "idle") return;
        clearTimers();
        ++runId;
        returnPos = null;
        side = "none";
        controller.setEdgeTuck("none", "none");
        setState("idle");
    };

    const cancelAndGetReturnPos = () => {
        if (state === "idle") return null;
        const saved = returnPos;
        clearTimers();
        ++runId;
        returnPos = null;
        side = "none";
        controller.setEdgeTuck("none", "none");
        setState("idle");
        return saved;
    };

    return {
        tuck,
        peekNow,
        show,
        cancelForUserDrag,
        cancelAndGetReturnPos,
        getState: () => state,
        getSide: () => side,
        dispose() {
            disposed = true;
            clearTimers();
            ++runId;
            returnPos = null;
            side = "none";
            controller.setEdgeTuck("none", "none");
            state = "idle";
        },
    };
}