import { listen } from "@tauri-apps/api/event";
import type { NaturalMotionController } from "./naturalMotion";
import { isDesktopDragging } from "./desktopCursor"

interface CursorPayload {
    x: number;
    y: number;
    width: number;
    height: number;
    inside: boolean;
}

export interface HeadZone {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
}

interface HeadpatDetectorOptions {
    canvas: HTMLCanvasElement;
    controller: NaturalMotionController;
    /** Vùng đầu theo tỷ lệ 0..1 của cửa sổ */
    headZone?: HeadZone;
    /** Lấy lại vùng đầu nếu kích thước/vị trí model thay đổi theo zoom */
    getHeadZone?: () => HeadZone;
    /** Ngưỡng alpha tối thiểu để tính là chạm vào lưới đầu/tóc */
    alphaThreshold?: number;
    /** Bật/tắt lọc alpha WebGL (mặc định true) */
    useAlphaCheck?: boolean;
    /** Thời gian chờ giữa 2 lần phát câu thoại headpat (ms) */
    replyCooldownMs?: number;
    /** Bật true để hiện khung đỏ đứt nét + thông số y / alpha / nhịp */
    debug?: boolean;
    onPatStart?: () => void;
    onPatEnd?: () => void;
    isEnabled?: () => boolean;
}

const DEFAULT_HEAD_ZONE: HeadZone = {
    xMin: 0.18,
    xMax: 0.82,
    yMin: 0.09,
    yMax: 0.28,
};

const MISS_GRACE_MS = 220;
const MIN_DIR_RUN_PX = 8;
const STROKE_WINDOW_MS = 1500;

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
    getHeadZone,
    alphaThreshold = 20,
    useAlphaCheck = true,
    replyCooldownMs = 7000,
    debug = false,
    onPatStart,
    onPatEnd,
    isEnabled = () => true,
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
            left: `${headZone.xMin * 100}%`,
            top: `${headZone.yMin * 100}%`,
            width: `${(headZone.xMax - headZone.xMin) * 100}%`,
            height: `${(headZone.yMax - headZone.yMin) * 100}%`,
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
        debugLabel.textContent = `y:${headZone.yMin}..${headZone.yMax}`;
        debugEl.appendChild(debugLabel);
        document.body.appendChild(debugEl);
    }

    let disposed = false;
    let patting = false;

    let lastX: number | null = null;
    let lastMoveAt: number | null = null;
    let lastDir: -1 | 0 | 1 = 0;
    let dirRunPx = 0;
    let strokeTimes: number[] = [];
    let lastHitAt = 0;
    let lastReplyAt = 0;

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
        if (!isEnabled()) {
            stopPatting();
            return;
        }
        if (isDesktopDragging()) return;

        const { x, y, width, height, inside } = event.payload;
        if (width <= 0 || height <= 0) return;

        const now = performance.now();
        const nx = x / width;
        const ny = y / height;
        const currentHeadZone = getHeadZone?.() ?? headZone;
        const inHeadRect =
            inside &&
            nx >= currentHeadZone.xMin &&
            nx <= currentHeadZone.xMax &&
            ny >= currentHeadZone.yMin &&
            ny <= currentHeadZone.yMax;

        const inBubble = inside && isInsideVisibleBubble(x, y);
        const hasValidGl = Boolean(gl && !gl.isContextLost());
        const needAlpha = useAlphaCheck || debug;
        const alpha =
            needAlpha && hasValidGl && gl && (inHeadRect || (debug && inside))
                ? readCanvasAlpha(canvas, gl, x, y, pixel)
                : 0;

        const alphaOk = !useAlphaCheck || (hasValidGl && alpha >= alphaThreshold);
        const blockedByBubble = inBubble && !patting;
        const touchesMesh = inHeadRect && !blockedByBubble && alphaOk;

        if (touchesMesh) {
            lastHitAt = now;
        }

        const inGrace = inHeadRect && !blockedByBubble && lastHitAt > 0 && now - lastHitAt <= MISS_GRACE_MS;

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
            debugLabel.textContent = `y:${ny.toFixed(2)} a:${alpha} s:${strokeTimes.length} ${tag}`;
        }

        if (!touchesMesh) {
            // Lướt qua khe trống nhỏ trong phạm vi grace -> giữ nguyên nhịp, không reset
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

        const centerX = (currentHeadZone.xMin + currentHeadZone.xMax) / 2;
        const halfW = Math.max(0.01, (currentHeadZone.xMax - currentHeadZone.xMin) / 2);
        const strokeX = clamp((nx - centerX) / halfW, -1, 1);

        if (lastX === null) {
            lastX = x;
            if (patting) {
                controller.setHeadpat(true, strokeX);
                refreshStopTimer();
            }
            return;
        }

        const dx = x - lastX;
        lastX = x;
        if (Math.abs(dx) < 2) return;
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

        if (lastDir === 0) {
            lastDir = dir;
            dirRunPx = Math.abs(dx);
            return;
        }

        if (dirRunPx < MIN_DIR_RUN_PX) return;

        lastDir = dir;
        dirRunPx = Math.abs(dx);
        strokeTimes.push(now);
        strokeTimes = strokeTimes.filter((t) => now - t <= STROKE_WINDOW_MS);

        if (!patting && strokeTimes.length >= 2) {
            patting = true;
            console.info("[Stheno] Headpat: ON");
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
        debugEl?.remove();
        unlisten();
        controller.setHeadpat(false, 0);
    };
}
