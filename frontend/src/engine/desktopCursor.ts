import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ModelUVZone, NaturalMotionController } from "./naturalMotion";

interface CursorPayload {
    x: number;
    y: number;
    width: number;
    height: number;
    inside: boolean;
}

interface DesktopCursorOptions {
    canvas: HTMLCanvasElement;
    controller: NaturalMotionController;
    /** Ngưỡng alpha (0..255) coi là trúng nhân vật. */
    alphaThreshold?: number;
    /** Vị trí khuôn mặt trong khung (tỉ lệ 0..1) dùng làm tâm lookAt. */
    faceAnchor?: { x: number; y: number };
    /** Vùng mặt theo tọa độ UV chuẩn hóa của model (0..1) để bắt lia chuột né */
    faceZone?: ModelUVZone;
    /** Bật/tắt phản xạ giật mình khi lia chuột trước mặt */
    isFlinchEnabled?: () => boolean;
    /** Bật true để in log hit / alpha / ignore (giới hạn 4 lần/giây) */
    debug?: boolean;
}

const DEFAULT_FACE_ZONE: ModelUVZone = {
    uMin: 0.22,
    uMax: 0.78,
    vMin: 0.13,
    vMax: 0.34,
};
const FLINCH_MIN_SPEED_PX_S = 680; // tự nhân theo zoom
const FLINCH_REVERSALS_NEEDED = 2; // 2 lần đảo chiều (trái -> phải -> trái)
const FLINCH_WINDOW_MS = 900;
const FLINCH_COOLDOWN_MS = 2200;
const FLINCH_MIN_DX_PX = 8; // tự nhân theo zoom

let activeGeneration = 0;
let invalidateHandler: (() => void) | null = null;
let desktopDragging = false;
let chinGrabbing = false;

export function setChinGrabbing(active: boolean) {
    chinGrabbing = active;
}

export function isChinGrabbing(): boolean {
    return chinGrabbing;
}

export function setDesktopDragging(active: boolean) {
    desktopDragging = active;
}

export function isDesktopDragging(): boolean {
    return desktopDragging;
}

/** Gọi ngay sau khi startDragging() kết thúc để đồng bộ lại trạng thái click-through */
export function invalidateCursorIgnore() {
    invalidateHandler?.();
}

function isInsideUVZone(
    controller: NaturalMotionController,
    px: number,
    py: number,
    zone: ModelUVZone
): boolean {
    const uv = controller.screenToModelUV(px, py);
    if (!uv) return false;
    return uv.u >= zone.uMin && uv.u <= zone.uMax && uv.v >= zone.vMin && uv.v <= zone.vMax;
}

function findHitTarget(x: number, y: number): HTMLElement | null {
    const targets = document.querySelectorAll<HTMLElement>("[data-hit-target]");
    for (const el of targets) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            return el;
        }
    }
    return null;
}

function readCanvasAlpha(
    canvas: HTMLCanvasElement,
    gl: WebGLRenderingContext | WebGL2RenderingContext | null,
    x: number,
    y: number,
    pixel: Uint8Array
): number {
    if (!gl || gl.isContextLost()) return 0;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;

    const cx = x - rect.left;
    const cy = y - rect.top;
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

export async function attachDesktopCursor({
    canvas,
    controller,
    alphaThreshold = 20,
    faceAnchor = { x: 0.5, y: 0.25 },
    faceZone = DEFAULT_FACE_ZONE,
    isFlinchEnabled,
    debug = false,
}: DesktopCursorOptions): Promise<() => void> {
    const myGen = ++activeGeneration;
    const win = getCurrentWindow();
    const gl =
        (canvas.getContext("webgl2") as WebGL2RenderingContext | null) ??
        (canvas.getContext("webgl") as WebGLRenderingContext | null);
    const pixel = new Uint8Array(4);

    const attrs = gl?.getContextAttributes();
    if (!gl || gl.isContextLost() || attrs?.preserveDrawingBuffer === false) {
        console.warn("[Stheno] desktopCursor: kiểm tra WebGL / preserveDrawingBuffer:", {
            hasGl: Boolean(gl),
            contextLost: gl?.isContextLost() ?? null,
            preserveDrawingBuffer: attrs?.preserveDrawingBuffer ?? null,
        });
    }

    let lastIgnore: boolean | null = null;
    let pendingIgnore: boolean | null = null;
    let updating = false;
    let disposed = false;
    let lastLogAt = 0;

    // Theo dõi vẫy/lia chuột nhanh qua lại sát trước mặt
    let prevX = 0;
    let prevY = 0;
    let prevAt = 0;
    let lastSwipeDir: -1 | 0 | 1 = 0;
    let lastSwipeAt = 0;
    let swipeReversalTimes: number[] = [];
    let flinchCooldownUntil = 0;

    const resetSwipe = () => {
        prevAt = 0;
        lastSwipeDir = 0;
        swipeReversalTimes = [];
    };

    const checkFaceFlinch = (x: number, y: number, inside: boolean) => {
        const flinchAllowed =
            inside &&
            !desktopDragging &&
            !chinGrabbing &&
            (isFlinchEnabled?.() ?? true) &&
            !controller.isHeadpatting() &&
            !controller.isChinGrabbing();
        if (!flinchAllowed) {
            resetSwipe();
            return;
        }

        const now = performance.now();
        if (prevAt <= 0 || now - prevAt > 180) {
            prevX = x;
            prevY = y;
            prevAt = now;
            return;
        }

        const dtMs = now - prevAt;
        if (dtMs < 8) return;

        const dx = x - prevX;
        const midX = (prevX + x) * 0.5;
        const midY = (prevY + y) * 0.5;
        prevX = x;
        prevY = y;
        prevAt = now;

        if (now < flinchCooldownUntil) return;

        const nearFace =
            isInsideUVZone(controller, x, y, faceZone) ||
            isInsideUVZone(controller, midX, midY, faceZone);
        if (!nearFace) return;

        const zoom = Math.max(0.4, controller.getZoom().current || 1);
        const minSpeedPxS = FLINCH_MIN_SPEED_PX_S * zoom;
        const minDxPx = FLINCH_MIN_DX_PX * zoom;
        const vx = (dx / dtMs) * 1000;
        if (Math.abs(dx) < minDxPx || Math.abs(vx) < minSpeedPxS) {
            return;
        }

        if (lastSwipeDir !== 0 && now - lastSwipeAt > FLINCH_WINDOW_MS) {
            lastSwipeDir = 0;
            swipeReversalTimes = [];
        }

        const dir: -1 | 1 = vx > 0 ? 1 : -1;
        if (lastSwipeDir === 0) {
            lastSwipeDir = dir;
            lastSwipeAt = now;
            return;
        }

        if (dir !== lastSwipeDir) {
            lastSwipeDir = dir;
            lastSwipeAt = now;
            swipeReversalTimes.push(now);
            swipeReversalTimes = swipeReversalTimes.filter((t) => now - t <= FLINCH_WINDOW_MS);

            if (swipeReversalTimes.length >= FLINCH_REVERSALS_NEEDED) {
                flinchCooldownUntil = now + FLINCH_COOLDOWN_MS;
                resetSwipe();
                controller.triggerFaceFlinch(dir);
            }
        } else {
            lastSwipeAt = now;
        }
    };

    const flushIgnore = async () => {
        if (disposed || myGen !== activeGeneration || updating || pendingIgnore === null) {
            return;
        }
        const next = pendingIgnore;
        pendingIgnore = null;
        if (next === lastIgnore) return;

        updating = true;
        try {
            await win.setIgnoreCursorEvents(next);
            if (myGen === activeGeneration) {
                lastIgnore = next;
            }
        } catch (err) {
            console.error("[Stheno] setIgnoreCursorEvents failed:", err);
        } finally {
            updating = false;
            if (
                !disposed &&
                myGen === activeGeneration &&
                pendingIgnore !== null &&
                pendingIgnore !== lastIgnore
            ) {
                void flushIgnore();
            }
        }
    };

    const applyIgnore = (ignore: boolean, force = false) => {
        if (disposed || myGen !== activeGeneration) return;
        if (desktopDragging || chinGrabbing) return;
        if (force) lastIgnore = null;
        pendingIgnore = ignore;
        void flushIgnore();
    };

    const resetCache = () => {
        lastIgnore = null;
    };
    invalidateHandler = resetCache;
    window.addEventListener("pointerup", resetCache);

    applyIgnore(true, true);

    const unlisten = await listen<CursorPayload>("cursor-global", (event) => {
        if (disposed || myGen !== activeGeneration) return;
        const { x, y, width, height, inside } = event.payload;

        // 1. Nhìn theo chuột toàn màn hình + bắt phản xạ né khi lia nhanh trước mặt
        const faceX = width * faceAnchor.x;
        const faceY = height * faceAnchor.y;
        const horizontalReach = Math.max(1, width * 0.4);
        const verticalReach = Math.max(1, height * 0.4);
        const nx = Math.max(-1, Math.min(1, (x - faceX) / horizontalReach));
        const ny = Math.max(-1, Math.min(1, -(y - faceY) / verticalReach));
        controller.setLookAt(nx, ny);
        checkFaceFlinch(x, y, inside);

        // 2. Click-through
        if (!inside) {
            applyIgnore(true);
            return;
        }

        const hitEl = findHitTarget(x, y);
        if (hitEl) {
            applyIgnore(false);
            if (debug && performance.now() - lastLogAt > 250) {
                lastLogAt = performance.now();
                console.log("[cursor]", { x: Math.round(x), y: Math.round(y), hitEl: hitEl.className || hitEl.tagName, ignore: false });
            }
            return;
        }

        const alpha = readCanvasAlpha(canvas, gl, x, y, pixel);
        const ignore = alpha < alphaThreshold;
        applyIgnore(ignore);

        if (debug && performance.now() - lastLogAt > 250) {
            lastLogAt = performance.now();
            console.log("[cursor]", { x: Math.round(x), y: Math.round(y), alpha, ignore });
        }
    });

    if (myGen !== activeGeneration) {
        unlisten();
        window.removeEventListener("pointerup", resetCache);
        return () => { };
    }

    return () => {
        disposed = true;
        unlisten();
        window.removeEventListener("pointerup", resetCache);
        if (invalidateHandler === resetCache) {
            invalidateHandler = null;
        }
    };
}