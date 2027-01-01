import type React from "react";
import type { ModelUVZone, NaturalMotionController } from "./naturalMotion";
import type { RunawayControllerHandle } from "./runawayController";

export interface PokeInfo {
    count: number;
    escalated: boolean;
    side: -1 | 1;
    zone: "ear" | "head" | "cheek" | "body";
}

export interface PokeDetectorHandle {
    /** Gọi trong onPointerDown (song song với dragHandle.beginDrag) */
    handlePointerDown: (e: React.PointerEvent<HTMLElement>) => void;
    dispose: () => void;
}

export interface PokeDetectorOptions {
    controller: NaturalMotionController;
    /** Số lần chọt liên tiếp trong cửa sổ thời gian để chuyển sang dỗi */
    angryThreshold?: number;
    /** Cửa sổ tính spam-click (ms) */
    windowMs?: number;
    /** Vùng má theo tọa độ UV chuẩn hóa của model (0..1) */
    cheekZone?: ModelUVZone;
    /** Vùng tai mèo trái/phải theo tọa độ UV chuẩn hóa của model */
    earLeftZone?: ModelUVZone;
    earRightZone?: ModelUVZone;
    /** Chốt đang dỗi hay không để click tiếp khi còn dỗi sẽ gia hạn & nảy 💢 */
    isPouting?: () => boolean;
    /** Cho phép dùng cú chọt khi đang dỗi để kích hoạt runaway */
    isRunawayEnabled?: () => boolean;
    runaway?: RunawayControllerHandle;
    onPoke?: (info: PokeInfo) => void;
}

const MAX_TAP_MOVE_PX = 6;
const MAX_TAP_DURATION_MS = 320;
const DEFAULT_EAR_LEFT_ZONE: ModelUVZone = {
    uMin: 0.29,
    uMax: 0.44,
    vMin: -0.01,
    vMax: 0.095,
};
const DEFAULT_EAR_RIGHT_ZONE: ModelUVZone = {
    uMin: 0.56,
    uMax: 0.71,
    vMin: -0.01,
    vMax: 0.095,
};
const DEFAULT_CHEEK_ZONE: ModelUVZone = {
    uMin: 0.26,
    uMax: 0.74,
    vMin: 0.17,
    vMax: 0.29,
};

export function createPokeDetector({
    controller,
    angryThreshold = 3,
    windowMs = 2400,
    cheekZone = DEFAULT_CHEEK_ZONE,
    earLeftZone = DEFAULT_EAR_LEFT_ZONE,
    earRightZone = DEFAULT_EAR_RIGHT_ZONE,
    isPouting,
    isRunawayEnabled = () => true,
    runaway,
    onPoke,
}: PokeDetectorOptions): PokeDetectorHandle {
    let disposed = false;
    let tracking = false;
    let pointerId: number | null = null;
    let startScreenX = 0;
    let startScreenY = 0;
    let startClientX = 0;
    let startClientY = 0;
    let startAt = 0;
    let maxMovePx = 0;
    let targetRect: DOMRect | null = null;
    let pokeTimes: number[] = [];

    const detachListeners = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onCancel);
        tracking = false;
        pointerId = null;
        targetRect = null;
    };

    const onPointerMove = (e: PointerEvent) => {
        if (!tracking || e.pointerId !== pointerId) return;
        const dist = Math.hypot(e.screenX - startScreenX, e.screenY - startScreenY);
        if (dist > maxMovePx) maxMovePx = dist;
    };

    const onCancel = (e: PointerEvent) => {
        if (!tracking || e.pointerId !== pointerId) return;
        detachListeners();
    };

    const onPointerUp = (e: PointerEvent) => {
        if (!tracking || e.pointerId !== pointerId) return;

        const finalDist = Math.hypot(e.screenX - startScreenX, e.screenY - startScreenY);
        if (finalDist > maxMovePx) maxMovePx = finalDist;

        const dt = performance.now() - startAt;
        const rect = targetRect;
        const clientX = startClientX;
        const clientY = startClientY;
        detachListeners();

        if (disposed || maxMovePx > MAX_TAP_MOVE_PX || dt > MAX_TAP_DURATION_MS) {
            return;
        }

        const now = performance.now();
        if (runaway?.isFleeing()) return;

        pokeTimes.push(now);
        pokeTimes = pokeTimes.filter((t) => now - t <= windowMs);

        const uv = controller.screenToModelUV(clientX, clientY);
        const fallbackNormX = (clientX - (rect?.left ?? 0)) / (rect?.width || window.innerWidth || 1);
        const fallbackNormY = (clientY - (rect?.top ?? 0)) / (rect?.height || window.innerHeight || 1);

        const isEarLeft =
            uv !== null &&
            uv.u >= earLeftZone.uMin &&
            uv.u <= earLeftZone.uMax &&
            uv.v >= earLeftZone.vMin &&
            uv.v <= earLeftZone.vMax;
        const isEarRight =
            uv !== null &&
            uv.u >= earRightZone.uMin &&
            uv.u <= earRightZone.uMax &&
            uv.v >= earRightZone.vMin &&
            uv.v <= earRightZone.vMax;
        const isEar = isEarLeft || isEarRight;

        const side: -1 | 1 = isEarLeft
            ? -1
            : isEarRight
                ? 1
                : uv
                    ? uv.u >= 0.5 ? 1 : -1
                    : fallbackNormX >= 0.5 ? 1 : -1;
        const isCheek =
            !isEar &&
            uv !== null &&
            uv.u >= cheekZone.uMin &&
            uv.u <= cheekZone.uMax &&
            uv.v >= cheekZone.vMin &&
            uv.v <= cheekZone.vMax;
        const zone: PokeInfo["zone"] = isEar
            ? "ear"
            : isCheek
                ? "cheek"
                : uv !== null
                    ? uv.v < cheekZone.vMin
                        ? "head"
                        : "body"
                    : fallbackNormY <= 0.3
                        ? "head"
                        : "body";
        const wasAlreadyPouting = Boolean(isPouting?.());
        const escalated = wasAlreadyPouting || pokeTimes.length >= angryThreshold;

        if (zone === "ear" && !escalated) {
            controller.triggerPoke(side, false);
            controller.triggerEarSlump(side);
        } else if (zone === "cheek" && !escalated) {
            controller.triggerCheekPoke(side);
        } else {
            controller.triggerPoke(side, escalated);
        }

        if (wasAlreadyPouting && isRunawayEnabled()) {
            runaway?.notifyPokeWhilePouting(side);
        }
        onPoke?.({
            count: pokeTimes.length,
            escalated,
            side,
            zone,
        });
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
        if (disposed || e.button !== 0) return;
        if (tracking) detachListeners();

        tracking = true;
        pointerId = e.pointerId;
        startScreenX = e.screenX;
        startScreenY = e.screenY;
        startClientX = e.clientX;
        startClientY = e.clientY;
        startAt = performance.now();
        maxMovePx = 0;
        targetRect = e.currentTarget.getBoundingClientRect();

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onCancel);
    };

    return {
        handlePointerDown,
        dispose() {
            disposed = true;
            detachListeners();
        },
    };
}