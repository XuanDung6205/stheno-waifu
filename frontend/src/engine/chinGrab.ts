import type React from "react";
import { invalidateCursorIgnore, setChinGrabbing } from "./desktopCursor";
import type { ChinGrabMood, ModelUVZone, NaturalMotionController } from "./naturalMotion";

export type ActiveChinMood = Exclude<ChinGrabMood, "none">;

export interface ChinGrabHandle {
    /** Trả về true nếu bấm trúng vùng cằm (App.tsx bỏ qua poke & kéo cửa sổ) */
    tryStart: (e: React.PointerEvent<HTMLElement>) => boolean;
    /** Hủy thao tác đang giữ mà không phát phản ứng kết thúc */
    cancel: () => void;
    dispose: () => void;
}

export interface ChinGrabOptions {
    controller: NaturalMotionController;
    /** Vùng cằm theo tọa độ UV chuẩn hóa của model (0..1) */
    chinZone?: ModelUVZone;
    /** Bật/tắt kéo cằm */
    isEnabled?: () => boolean;
    onGrabStart?: (mood: ActiveChinMood) => void;
    onMoodChange?: (mood: ActiveChinMood) => void;
    onGrabEnd?: (heldMs: number, mood: ActiveChinMood) => void;
}

const DEFAULT_CHIN_ZONE: ModelUVZone = {
    uMin: 0.45,
    uMax: 0.58,
    vMin: 0.170,
    vMax: 0.204,
};
const BASE_REACH_PX = 85; // kéo 85px ở zoom 1.0 là hết biên góc mặt (±30° / ±26°)
const PLAYFUL_DELAY_MS = 1350;
const PLAYFUL_REROLL_MS = 2600;
const POUT_HOLD_MS = 4600;
const SHAKE_MIN_SPEED_PX_S = 460;
const SHAKE_MIN_RUN_PX = 18;
const SHAKE_REVERSALS_FOR_POUT = 3;
const SHAKE_WINDOW_MS = 900;

const PLAYFUL_MOODS: readonly ActiveChinMood[] = ["blep", "star", "bean"];
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function createChinGrab({
    controller,
    chinZone = DEFAULT_CHIN_ZONE,
    isEnabled = () => true,
    onGrabStart,
    onMoodChange,
    onGrabEnd,
}: ChinGrabOptions): ChinGrabHandle {
    let disposed = false;
    let active = false;
    let pointerId: number | null = null;
    let captureEl: HTMLElement | null = null;
    let startClientX = 0;
    let startClientY = 0;
    let startAt = 0;
    let nx = 0;
    let ny = 0;
    let mood: ActiveChinMood = "shy";
    let nextRollAt = 0;

    let lastX = 0;
    let lastMoveAt = 0;
    let lastDir: -1 | 0 | 1 = 0;
    let dirRunPx = 0;
    let shakeReversals: number[] = [];
    let moodTimer: number | null = null;

    const clearMoodTimer = () => {
        if (moodTimer !== null) {
            window.clearInterval(moodTimer);
            moodTimer = null;
        }
    };

    const setMood = (next: ActiveChinMood) => {
        if (next === mood) return;
        mood = next;
        controller.setChinGrab(true, nx, ny, mood);
        onMoodChange?.(mood);
    };

    const pickPlayfulMood = (exclude?: ActiveChinMood): ActiveChinMood => {
        const pool = PLAYFUL_MOODS.filter((m) => m !== exclude);
        return pool[Math.floor(Math.random() * pool.length)];
    };

    const updateMoodByTime = (now: number) => {
        if (!active || mood === "pout") return;
        const heldMs = now - startAt;
        if (heldMs >= POUT_HOLD_MS) {
            setMood("pout");
            return;
        }
        const liftedUpFast = ny > 0.55 && heldMs >= 450 && mood === "shy";
        if (liftedUpFast || (now >= nextRollAt && heldMs >= PLAYFUL_DELAY_MS)) {
            nextRollAt = now + PLAYFUL_REROLL_MS;
            setMood(pickPlayfulMood(mood));
        }
    };

    const detachListeners = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerEnd);
        window.removeEventListener("blur", onWindowBlur);
    };

    const finish = (notify = true) => {
        if (!active) return;
        const heldMs = performance.now() - startAt;
        const endMood = mood;
        active = false;
        clearMoodTimer();
        detachListeners();

        if (captureEl && pointerId !== null) {
            try {
                if (captureEl.hasPointerCapture?.(pointerId)) {
                    captureEl.releasePointerCapture(pointerId);
                }
            } catch {
                // Bỏ qua nếu element đã unmount
            }
        }
        captureEl = null;
        pointerId = null;
        setChinGrabbing(false);
        invalidateCursorIgnore();
        controller.setChinGrab(false, 0, 0);
        if (notify) onGrabEnd?.(heldMs, endMood);
    };

    const onPointerMove = (e: PointerEvent) => {
        if (!active || e.pointerId !== pointerId) return;
        const now = performance.now();
        const zoom = Math.max(0.4, controller.getZoom().current || 1);
        const reachPx = BASE_REACH_PX * zoom;

        nx = clamp((e.clientX - startClientX) / reachPx, -1, 1);
        ny = clamp(-(e.clientY - startClientY) / reachPx, -1, 1);

        const dx = e.clientX - lastX;
        if (Math.abs(dx) >= 4) {
            const dtMs = clamp(now - lastMoveAt, 12, 200);
            const speedPxS = (Math.abs(dx) / dtMs) * 1000;
            const dir: -1 | 1 = dx > 0 ? 1 : -1;
            lastX = e.clientX;
            lastMoveAt = now;

            if (speedPxS >= SHAKE_MIN_SPEED_PX_S * zoom) {
                if (dir === lastDir) {
                    dirRunPx += Math.abs(dx);
                } else if (lastDir === 0 || dirRunPx < SHAKE_MIN_RUN_PX * zoom) {
                    lastDir = dir;
                    dirRunPx = Math.abs(dx);
                } else {
                    lastDir = dir;
                    dirRunPx = Math.abs(dx);
                    shakeReversals.push(now);
                    shakeReversals = shakeReversals.filter((t) => now - t <= SHAKE_WINDOW_MS);
                    if (shakeReversals.length >= SHAKE_REVERSALS_FOR_POUT && mood !== "pout") {
                        setMood("pout");
                    }
                }
            }
        }

        updateMoodByTime(now);
        controller.setChinGrab(true, nx, ny, mood);
    };

    const onPointerEnd = (e: PointerEvent) => {
        if (!active || e.pointerId !== pointerId) return;
        finish(true);
    };

    const onWindowBlur = () => {
        finish(true);
    };

    const tryStart = (e: React.PointerEvent<HTMLElement>): boolean => {
        if (disposed || e.button !== 0 || active || !isEnabled()) return false;
        const uv = controller.screenToModelUV(e.clientX, e.clientY);
        if (
            !uv ||
            uv.u < chinZone.uMin ||
            uv.u > chinZone.uMax ||
            uv.v < chinZone.vMin ||
            uv.v > chinZone.vMax
        ) {
            return false;
        }

        const now = performance.now();
        active = true;
        pointerId = e.pointerId;
        captureEl = e.currentTarget;
        startClientX = e.clientX;
        startClientY = e.clientY;
        startAt = now;
        nx = 0;
        ny = 0;
        lastX = e.clientX;
        lastMoveAt = now;
        lastDir = 0;
        dirRunPx = 0;
        shakeReversals = [];
        nextRollAt = now + PLAYFUL_DELAY_MS;

        if (controller.isPouting()) {
            controller.clearPout();
            mood = "pout";
        } else {
            mood = "shy";
        }

        setChinGrabbing(true);
        try {
            captureEl.setPointerCapture?.(e.pointerId);
        } catch {
            // Bỏ qua nếu webview không hỗ trợ capture
        }

        controller.setChinGrab(true, 0, 0, mood);
        onGrabStart?.(mood);
        onMoodChange?.(mood);

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerEnd);
        window.addEventListener("pointercancel", onPointerEnd);
        window.addEventListener("blur", onWindowBlur);

        clearMoodTimer();
        moodTimer = window.setInterval(() => {
            updateMoodByTime(performance.now());
        }, 180);

        return true;
    };

    return {
        tryStart,
        cancel() {
            finish(false);
        },
        dispose() {
            disposed = true;
            finish(false);
        },
    };
}