import { listen } from "@tauri-apps/api/event";
import type { ModelUVZone, NaturalMotionController } from "./naturalMotion";
import { isDesktopDragging } from "./desktopCursor";

interface CursorPayload {
    x: number;
    y: number;
    width: number;
    height: number;
    inside: boolean;
}

interface HeadpatDetectorOptions {
    canvas: HTMLCanvasElement;
    controller: NaturalMotionController;
    /** Vùng đầu theo tọa độ UV chuẩn hóa của model (0..1) */
    headZone?: ModelUVZone;
    /** Ngưỡng alpha tối thiểu để tính là chạm vào lưới đầu/tóc */
    alphaThreshold?: number;
    /** Bật/tắt lọc alpha WebGL (mặc định true) */
    useAlphaCheck?: boolean;
    /** Thời gian chờ giữa 2 lần phát câu thoại headpat (ms) */
    replyCooldownMs?: number;
    /** Bật true để hiện khung đỏ đứt nét + thông số u / v / zoom / alpha */
    debug?: boolean;
    onPatStart?: () => void;
    /** Gọi mỗi lần bắt đầu xoa đầu (không bị chặn bởi replyCooldownMs) */
    onPatActive?: () => void;
    onPatEnd?: () => void;
    isEnabled?: () => boolean;
    /** Vùng kích hoạt hover (có thể rộng hơn headZone để bao 2 tai khi trốn) */
    hoverZone?: ModelUVZone;
    /** Biên UV nới thêm khi đang hover để tránh rung lên tụt xuống ở mép */
    hoverExitPadding?: number;
    /** Bật/tắt hover (độc lập với headpatEnabled) */
    isHoverEnabled?: () => boolean;
    onHeadHoverChange?: (hovering: boolean, side: -1 | 1) => void;
}

const DEFAULT_HEAD_ZONE: ModelUVZone = {
    uMin: 0.15,
    uMax: 0.85,
    vMin: -0.02,
    vMax: 0.11,
};

const MISS_GRACE_MS = 220;
const MIN_DIR_RUN_PX = 6;
const STROKE_WINDOW_MS = 1500;
const PRE_PAT_GRACE_MS = 180;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function isInsideVisibleBubble(x: number, y: number): boolean {
    const bubble = document.querySelector<HTMLElement>(".stheno-bubble.is-visible");
    if (!bubble) return false;
    const r = bubble.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function readCanvasAlpha(
    canvas: HTMLCanvasElement,
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    cssX: number,
    cssY: number,
    pixel: Uint8Array
): number {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;

    const cx = cssX - rect.left;
    const cy = cssY - rect.top;
    if (cx < 0 || cy < 0 || cx >= rect.width || cy >= rect.height) return 0;

    const px = Math.floor((cx / rect.width) * canvas.width);
    const py = Math.floor(((rect.height - cy) / rect.height) * canvas.height);
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return 0;

    const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    if (prevFb) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    try {
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    } finally {
        if (prevFb) gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
    }

    return pixel[3];
}

export async function attachHeadpatDetector({
    canvas,
    controller,
    headZone = DEFAULT_HEAD_ZONE,
    alphaThreshold = 20,
    useAlphaCheck = true,
    replyCooldownMs = 7000,
    debug = false,
    onPatStart,
    onPatActive,
    onPatEnd,
    isEnabled = () => true,
    hoverZone,
    hoverExitPadding = 0.045,
    isHoverEnabled = () => false,
    onHeadHoverChange,
}: HeadpatDetectorOptions): Promise<() => void> {
    const gl =
        (canvas.getContext("webgl2") as WebGL2RenderingContext | null) ??
        (canvas.getContext("webgl") as WebGLRenderingContext | null);
    const pixel = new Uint8Array(4);
    const attrs = gl?.getContextAttributes();
    const initRect = canvas.getBoundingClientRect();

    console.info("[Stheno] Headpat init:", {
        hasGl: Boolean(gl),
        contextLost: gl?.isContextLost() ?? null,
        preserveDrawingBuffer: attrs?.preserveDrawingBuffer ?? null,
        canvasSize: [canvas.width, canvas.height],
        rectSize: [Math.round(initRect.width), Math.round(initRect.height)],
        headZone,
        useAlphaCheck,
    });

    if (useAlphaCheck && (!gl || gl.isContextLost() || attrs?.preserveDrawingBuffer === false)) {
        console.warn(
            "[Stheno] Alpha check có thể luôn trả về 0 (kiểm tra preserveDrawingBuffer: true trong App.tsx hoặc WebGL context)."
        );
    }

    let debugEl: HTMLDivElement | null = null;
    let debugLabel: HTMLDivElement | null = null;
    if (debug) {
        debugEl = document.createElement("div");
        Object.assign(debugEl.style, {
            position: "fixed",
            left: "0px",
            top: "0px",
            width: "0px",
            height: "0px",
            border: "1.5px dashed #ff4d4f",
            background: "rgba(255, 77, 79, 0.08)",
            pointerEvents: "none",
            zIndex: "9999",
            boxSizing: "border-box",
        });

        debugLabel = document.createElement("div");
        Object.assign(debugLabel.style, {
            position: "absolute",
            top: "2px",
            left: "2px",
            fontSize: "10px",
            lineHeight: "1.2",
            padding: "1px 4px",
            borderRadius: "3px",
            background: "rgba(0, 0, 0, 0.78)",
            color: "#ffd6d6",
            fontFamily: "monospace",
            whiteSpace: "nowrap",
        });
        debugLabel.textContent = `v:${headZone.vMin}..${headZone.vMax}`;
        debugEl.appendChild(debugLabel);
        document.body.appendChild(debugEl);
    }

    let disposed = false;
    let patting = false;
    let hovering = false;
    const hoverBaseZone = hoverZone ?? headZone;
    const setHovering = (next: boolean, side: -1 | 1 = 1) => {
        if (next === hovering) return;
        hovering = next;
        onHeadHoverChange?.(next, side);
    };

    let lastX: number | null = null;
    let lastMoveAt: number | null = null;
    let lastDir: -1 | 0 | 1 = 0;
    let dirRunPx = 0;
    let strokeTimes: number[] = [];
    let lastHitAt = 0;
    let lastReplyAt = 0;
    // let fastSwipeUntil = 0;

    let stopTimer: number | null = null;
    let leaveTimer: number | null = null;

    const clearStopTimer = () => {
        if (stopTimer !== null) {
            window.clearTimeout(stopTimer);
            stopTimer = null;
        }
    };

    const clearLeaveTimer = () => {
        if (leaveTimer !== null) {
            window.clearTimeout(leaveTimer);
            leaveTimer = null;
        }
    };

    const resetGesture = () => {
        lastX = null;
        lastDir = 0;
        dirRunPx = 0;
        strokeTimes = [];
        lastMoveAt = null;
    };

    const stopPatting = () => {
        clearStopTimer();
        clearLeaveTimer();
        resetGesture();

        if (!patting) return;
        patting = false;
        controller.setHeadpat(false, 0);
        onPatEnd?.();
        console.info("[Stheno] Headpat: OFF");
    };

    const refreshStopTimer = () => {
        clearStopTimer();
        stopTimer = window.setTimeout(() => {
            stopTimer = null;
            stopPatting();
        }, 650);
    };

    const unlisten = await listen<CursorPayload>("cursor-global", (event) => {
        if (disposed) return;
        if (isDesktopDragging() || controller.isChinGrabbing()) {
            if (patting) stopPatting();
            setHovering(false);
            return;
        }

        const { x, y, width, height, inside } = event.payload;
        if (width <= 0 || height <= 0) return;

        const now = performance.now();
        const zoom = Math.max(0.4, controller.getZoom().current || 1);
        const minDirRunPx = MIN_DIR_RUN_PX * zoom;

        const uv = inside ? controller.screenToModelUV(x, y) : null;
        const inBubble = inside && isInsideVisibleBubble(x, y);

        const pad = hovering ? hoverExitPadding : 0;
        const inHoverRect =
            inside &&
            uv !== null &&
            uv.u >= hoverBaseZone.uMin - pad &&
            uv.u <= hoverBaseZone.uMax + pad &&
            uv.v >= hoverBaseZone.vMin - pad &&
            uv.v <= hoverBaseZone.vMax + pad;

        const inHeadRect =
            inside &&
            uv !== null &&
            uv.u >= headZone.uMin &&
            uv.u <= headZone.uMax &&
            uv.v >= headZone.vMin &&
            uv.v <= headZone.vMax;

        const hoverEnabledNow = Boolean(onHeadHoverChange && isHoverEnabled());
        const hasValidGl = Boolean(gl && !gl.isContextLost());
        const needAlpha = useAlphaCheck || debug;
        const alpha =
            needAlpha &&
                hasValidGl &&
                gl &&
                (inHeadRect || (hoverEnabledNow && inHoverRect) || (debug && inside))
                ? readCanvasAlpha(canvas, gl, x, y, pixel)
                : 0;

        const alphaOk = !useAlphaCheck || (hasValidGl && alpha >= alphaThreshold);

        if (hoverEnabledNow) {
            const hoverHit = inHoverRect && !inBubble && (hovering || alphaOk);
            const hoverSide: -1 | 1 = uv && uv.u < 0.5 ? -1 : 1;
            setHovering(hoverHit, hoverSide);
        } else if (hovering) {
            setHovering(false);
        }

        if (!isEnabled()) {
            stopPatting();
            return;
        }
        const blockedByBubble = inBubble && !patting;
        const touchesMesh = inHeadRect && !blockedByBubble && alphaOk;

        if (touchesMesh) {
            lastHitAt = now;
        }

        const graceMs = patting ? MISS_GRACE_MS : PRE_PAT_GRACE_MS;
        const inGrace =
            inside &&
            !blockedByBubble &&
            lastHitAt > 0 &&
            now - lastHitAt <= graceMs &&
            (!patting || inHeadRect);

        if (debugEl && inside) {
            const tl = controller.modelUVToScreen(headZone.uMin, headZone.vMin);
            const tr = controller.modelUVToScreen(headZone.uMax, headZone.vMin);
            const bl = controller.modelUVToScreen(headZone.uMin, headZone.vMax);
            const br = controller.modelUVToScreen(headZone.uMax, headZone.vMax);
            if (tl && tr && bl && br) {
                const left = clamp(Math.min(tl.x, tr.x, bl.x, br.x), 0, width);
                const right = clamp(Math.max(tl.x, tr.x, bl.x, br.x), 0, width);
                const top = clamp(Math.min(tl.y, tr.y, bl.y, br.y), 0, height);
                const bottom = clamp(Math.max(tl.y, tr.y, bl.y, br.y), 0, height);
                debugEl.style.left = `${left}px`;
                debugEl.style.top = `${top}px`;
                debugEl.style.width = `${Math.max(0, right - left)}px`;
                debugEl.style.height = `${Math.max(0, bottom - top)}px`;
            }
        }

        if (debugLabel && inside) {
            const tag = blockedByBubble
                ? "BUBBLE"
                : touchesMesh
                    ? patting
                        ? "PAT"
                        : "HIT"
                    : inGrace
                        ? "GAP"
                        : "-";
            const uStr = uv ? uv.u.toFixed(2) : "-";
            const vStr = uv ? uv.v.toFixed(2) : "-";
            debugLabel.textContent = `u:${uStr} v:${vStr} z:${zoom.toFixed(2)} a:${alpha} s:${strokeTimes.length} ${tag}`;
        }

        if (!touchesMesh || !uv) {
            if (inGrace) {
                if (patting) refreshStopTimer();
                return;
            }

            if (!patting) {
                resetGesture();
            } else if (leaveTimer === null) {
                leaveTimer = window.setTimeout(() => {
                    leaveTimer = null;
                    stopPatting();
                }, MISS_GRACE_MS);
            }
            return;
        }

        clearLeaveTimer();

        const centerU = (headZone.uMin + headZone.uMax) / 2;
        const halfW = Math.max(0.01, (headZone.uMax - headZone.uMin) / 2);
        const strokeX = clamp((uv.u - centerU) / halfW, -1, 1);

        if (lastX === null) {
            lastX = x;
            lastMoveAt = now;
            if (patting) {
                controller.setHeadpat(true, strokeX);
                refreshStopTimer();
            }
            return;
        }

        const dx = x - lastX;
        if (Math.abs(dx) < 2) return;
        lastX = x;
        const dtMs = lastMoveAt === null ? 33 : clamp(now - lastMoveAt, 16, 120);
        lastMoveAt = now;

        const strokeVelX = clamp((dx / dtMs) * 1.8, -1, 1);
        const dir: -1 | 1 = dx > 0 ? 1 : -1;

        if (dir === lastDir) {
            dirRunPx += Math.abs(dx);
            if (patting) {
                controller.setHeadpat(true, strokeX, strokeVelX);
                refreshStopTimer();
            }
            return;
        }

        if (lastDir === 0 || dirRunPx < minDirRunPx) {
            lastDir = dir;
            dirRunPx = Math.abs(dx);
            return;
        }

        lastDir = dir;
        dirRunPx = Math.abs(dx);
        strokeTimes.push(now);
        strokeTimes = strokeTimes.filter((t) => now - t <= STROKE_WINDOW_MS);

        if (!patting && strokeTimes.length >= 2) {
            patting = true;
            console.info("[Stheno] Headpat: ON");
            onPatActive?.();
            if (now - lastReplyAt >= replyCooldownMs) {
                lastReplyAt = now;
                onPatStart?.();
            }
        }

        if (patting) {
            controller.setHeadpat(true, strokeX, strokeVelX);
            refreshStopTimer();
        }
    });

    return () => {
        disposed = true;
        clearStopTimer();
        clearLeaveTimer();
        setHovering(false);
        debugEl?.remove();
        unlisten();
        controller.setHeadpat(false, 0);
    };
}