import type React from "react";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { NaturalMotionController } from "./naturalMotion";
import {
    invalidateCursorIgnore,
    setDesktopDragging,
} from "./desktopCursor";

export interface DragInertiaHandle {
    /** Gọi trong onPointerDown thay cho startDragging() */
    beginDrag: (e: React.PointerEvent<HTMLElement>) => void;
    /** Hủy cưỡng bức nếu cần */
    endDrag: () => void;
    dispose: () => void;
}

interface DragInertiaOptions {
    controller: NaturalMotionController;
    onDragStart?: () => void;
    /** Ngưỡng điểm lắc để kích hoạt chóng mặt khi thả (~2.5-3 nhịp lắc qua lại nhanh) */
    dizzyThreshold?: number;
    /** Thời gian chờ giữa 2 lần phát câu thoại chóng mặt (ms) */
    replyCooldownMs?: number;
    isDizzyEnabled?: () => boolean;
    onDizzyStart?: () => void;
}

const SHAKE_MIN_SPEED = 360; // logical px/s
const SHAKE_REVERSAL_TRAVEL_PX = 18;
const MIN_VEL_SAMPLE_MS = 8;
const DRAG_START_THRESHOLD_PX = 6;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function createDragInertia({
    controller,
    onDragStart,
    dizzyThreshold = 2.3,
    replyCooldownMs = 4500,
    isDizzyEnabled = () => true,
    onDizzyStart,
}: DragInertiaOptions): DragInertiaHandle {
    const win = getCurrentWindow();

    let disposed = false;
    let pointerActive = false;
    let dragging = false;
    let dragId = 0;
    let originReady = false;
    let inFlight = false;
    let warnedSetPos = false;

    let captureEl: HTMLElement | null = null;
    let pointerId: number | null = null;
    let rafId: number | null = null;

    let scaleFactor = window.devicePixelRatio || 1;
    let startWinX = 0;
    let startWinY = 0;
    let startScreenX = 0;
    let startScreenY = 0;
    let latestScreenX = 0;
    let latestScreenY = 0;
    let lastSentX = 0;
    let lastSentY = 0;

    let lastVelX = 0;
    let lastVelY = 0;
    let lastVelAt = 0;
    let lastTickAt = 0;
    let lastVx = 0;
    let lastVy = 0;

    let lastDirX: -1 | 0 | 1 = 0;
    let runPxX = 0;
    let lastDirY: -1 | 0 | 1 = 0;
    let runPxY = 0;
    let shakeEnergy = 0;
    let lastReplyAt = 0;

    const stopRaf = () => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
    };

    const detachWindowListeners = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("blur", onWindowBlur);
        if (captureEl) {
            captureEl.removeEventListener("lostpointercapture", onLostCapture);
            if (pointerId !== null) {
                try {
                    if (captureEl.hasPointerCapture(pointerId)) {
                        captureEl.releasePointerCapture(pointerId);
                    }
                } catch {
                    // Bỏ qua nếu pointer đã giải phóng
                }
            }
            captureEl = null;
        }
        pointerId = null;
    };

    const tick = (now: number) => {
        if (!dragging || disposed) return;

        const dt = clamp((now - lastTickAt) / 1000, 0, 0.05);
        lastTickAt = now;

        // Nếu ngừng lắc nhưng vẫn giữ chuột: giảm nhẹ điểm lắc & vận tốc xem trước
        if (now - lastVelAt > 75) {
            shakeEnergy = Math.max(0, shakeEnergy - dt * 1.15);
            lastVx *= Math.exp(-10 * dt);
            lastVy *= Math.exp(-10 * dt);
            controller.pushDragVelocity(
                lastVx,
                lastVy,
                clamp(shakeEnergy / dizzyThreshold, 0, 1)
            );
        }

        // Gom các event pointermove về tối đa 1 lệnh setPosition mỗi frame
        if (originReady && !inFlight) {
            const targetX = Math.round(
                startWinX + (latestScreenX - startScreenX) * scaleFactor
            );
            const targetY = Math.round(
                startWinY + (latestScreenY - startScreenY) * scaleFactor
            );
            if (targetX !== lastSentX || targetY !== lastSentY) {
                inFlight = true;
                lastSentX = targetX;
                lastSentY = targetY;
                void win
                    .setPosition(new PhysicalPosition(targetX, targetY))
                    .catch((err) => {
                        if (!warnedSetPos) {
                            warnedSetPos = true;
                            console.error(
                                "[Stheno] setPosition lỗi (kiểm tra core:window:allow-set-position trong capabilities):",
                                err
                            );
                        }
                    })
                    .finally(() => {
                        inFlight = false;
                    });
            }
        }

        rafId = requestAnimationFrame(tick);
    };

    const onPointerMove = (e: PointerEvent) => {
        if (!pointerActive || disposed) return;
        if ((e.buttons & 1) === 0) {
            endDrag();
            return;
        }

        latestScreenX = e.screenX;
        latestScreenY = e.screenY;

        const now = performance.now();
        if (!dragging) {
            if (
                Math.hypot(e.screenX - startScreenX, e.screenY - startScreenY) <=
                DRAG_START_THRESHOLD_PX
            ) {
                return;
            }

            dragging = true;
            setDesktopDragging(true);
            onDragStart?.();
            lastVelX = e.screenX;
            lastVelY = e.screenY;
            lastVelAt = now;
            lastTickAt = now;
            rafId = requestAnimationFrame(tick);
            return;
        }

        const gapMs = now - lastVelAt;
        if (gapMs < MIN_VEL_SAMPLE_MS) return;

        const dtSec = clamp(gapMs / 1000, 0.008, 0.12);
        const ldx = e.screenX - lastVelX;
        const ldy = e.screenY - lastVelY;
        lastVelX = e.screenX;
        lastVelY = e.screenY;
        lastVelAt = now;

        if (ldx === 0 && ldy === 0) return;

        const vx = ldx / dtSec;
        const vy = ldy / dtSec;
        const speed = Math.hypot(vx, vy);
        lastVx = vx;
        lastVy = vy;

        // Cộng điểm lắc khi đảo chiều ngang nhanh
        if (Math.abs(vx) >= SHAKE_MIN_SPEED) {
            const dirX: -1 | 1 = vx > 0 ? 1 : -1;
            if (lastDirX === 0) {
                lastDirX = dirX;
                runPxX = Math.abs(ldx);
            } else if (dirX === lastDirX) {
                runPxX += Math.abs(ldx);
            } else if (runPxX >= SHAKE_REVERSAL_TRAVEL_PX) {
                const boost = clamp((Math.abs(vx) - SHAKE_MIN_SPEED) / 1400, 0, 0.6);
                shakeEnergy = clamp(shakeEnergy + 0.9 + boost, 0, 6.5);
                lastDirX = dirX;
                runPxX = Math.abs(ldx);
            }
        }

        // Cộng điểm lắc khi đảo chiều dọc nhanh
        if (Math.abs(vy) >= SHAKE_MIN_SPEED) {
            const dirY: -1 | 1 = vy > 0 ? 1 : -1;
            if (lastDirY === 0) {
                lastDirY = dirY;
                runPxY = Math.abs(ldy);
            } else if (dirY === lastDirY) {
                runPxY += Math.abs(ldy);
            } else if (runPxY >= SHAKE_REVERSAL_TRAVEL_PX) {
                const boost = clamp((Math.abs(vy) - SHAKE_MIN_SPEED) / 1400, 0, 0.5);
                shakeEnergy = clamp(shakeEnergy + 0.78 + boost, 0, 6.5);
                lastDirY = dirY;
                runPxY = Math.abs(ldy);
            }
        }

        // Quay vòng liên tục tốc độ cao cũng tích điểm chóng mặt
        if (speed > 900) {
            shakeEnergy = clamp(
                shakeEnergy + clamp((speed - 900) / 1500, 0, 2.0) * dtSec * 1.55,
                0,
                6.5
            );
        }

        const preview = clamp(shakeEnergy / dizzyThreshold, 0, 1);
        controller.pushDragVelocity(vx, vy, preview);
    };

    const endDrag = () => {
        if (!pointerActive) return;
        const didDrag = dragging;
        pointerActive = false;
        dragging = false;
        dragId += 1;
        stopRaf();
        detachWindowListeners();
        if (!didDrag) return;
        setDesktopDragging(false);
        invalidateCursorIgnore();

        const dropSpeed = Math.hypot(lastVx, lastVy);
        const shouldDizzy =
            shakeEnergy >= dizzyThreshold && isDizzyEnabled();

        controller.notifyDragStop(dropSpeed);

        if (shouldDizzy) {
            const excess = shakeEnergy - dizzyThreshold;
            const intensity = clamp(0.78 + excess / 2.8, 0.78, 1.0);
            const durationSec = clamp(2.8 + excess * 0.45, 2.8, 4.6);
            controller.triggerDizzy(durationSec, intensity);

            const now = performance.now();
            if (now - lastReplyAt >= replyCooldownMs) {
                lastReplyAt = now;
                onDizzyStart?.();
            }
        }

        shakeEnergy = 0;
        lastVx = 0;
        lastVy = 0;
        lastDirX = 0;
        runPxX = 0;
        lastDirY = 0;
        runPxY = 0;
    };

    const onPointerUp = () => endDrag();
    const onWindowBlur = () => endDrag();
    const onLostCapture = () => endDrag();

    const beginDrag = (e: React.PointerEvent<HTMLElement>) => {
        if (disposed || pointerActive) return;
        const myId = ++dragId;
        pointerActive = true;
        dragging = false;
        originReady = false;
        inFlight = false;

        const now = performance.now();
        startScreenX = e.screenX;
        startScreenY = e.screenY;
        latestScreenX = e.screenX;
        latestScreenY = e.screenY;
        lastVelX = e.screenX;
        lastVelY = e.screenY;
        lastVelAt = now;
        lastTickAt = now;
        lastVx = 0;
        lastVy = 0;
        lastDirX = 0;
        runPxX = 0;
        lastDirY = 0;
        runPxY = 0;

        captureEl = e.currentTarget;
        pointerId = e.pointerId;
        try {
            captureEl.setPointerCapture(e.pointerId);
        } catch {
            // Bỏ qua nếu môi trường không hỗ trợ pointer capture
        }
        captureEl.addEventListener("lostpointercapture", onLostCapture);
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerUp);
        window.addEventListener("blur", onWindowBlur);

        void Promise.all([win.outerPosition(), win.scaleFactor()])
            .then(([outer, sf]) => {
                if (!pointerActive || disposed || myId !== dragId) return;
                startWinX = outer.x;
                startWinY = outer.y;
                lastSentX = outer.x;
                lastSentY = outer.y;
                scaleFactor = sf > 0 ? sf : window.devicePixelRatio || 1;
                originReady = true;
            })
            .catch(() => { });
    };

    return {
        beginDrag,
        endDrag,
        dispose: () => {
            disposed = true;
            endDrag();
        },
    };
}