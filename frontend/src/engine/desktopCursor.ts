import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { NaturalMotionController } from "./naturalMotion";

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
    /** Ngưỡng alpha (0..255) coi là trúng nhân vật. 20 giúp bỏ qua viền mờ chống răng cưa. */
    alphaThreshold?: number;
    /** Vị trí khuôn mặt trong khung (tỉ lệ 0..1). Mặc định giữa ngang, 30% từ trên xuống. */
    faceAnchor?: { x: number; y: number };
}

function isOverHitTarget(x: number, y: number): boolean {
    const targets = document.querySelectorAll<HTMLElement>("[data-hit-target]");
    for (const el of targets) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            return true;
        }
    }
    return false;
}

function readCanvasAlpha(
    canvas: HTMLCanvasElement,
    gl: WebGLRenderingContext | WebGL2RenderingContext | null,
    x: number,
    y: number,
    pixel: Uint8Array
): number {
    if (!gl) return 0;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;

    const cx = x - rect.left;
    const cy = y - rect.top;
    if (cx < 0 || cy < 0 || cx >= rect.width || cy >= rect.height) return 0;

    const px = Math.floor((cx / rect.width) * canvas.width);
    // WebGL đặt gốc (0, 0) ở dưới-trái -> phải lật trục Y so với CSS
    const py = Math.floor(((rect.height - cy) / rect.height) * canvas.height);
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return 0;

    const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    if (prevFb) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    if (prevFb) gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);

    return pixel[3];
}

export async function attachDesktopCursor({
    canvas,
    controller,
    alphaThreshold = 20,
    faceAnchor = { x: 0.5, y: 0.3 },
}: DesktopCursorOptions): Promise<() => void> {
    const win = getCurrentWindow();
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    const pixel = new Uint8Array(4);

    let lastIgnore: boolean | null = null;
    let pendingIgnore: boolean | null = null;
    let updating = false;
    let disposed = false;

    // Hàng đợi 1 slot: chỉ gọi IPC khi trạng thái đổi, không rớt cú đảo chiều giữa chừng
    const flushIgnore = async () => {
        if (disposed || updating || pendingIgnore === null) return;
        const next = pendingIgnore;
        pendingIgnore = null;
        if (next === lastIgnore) return;

        updating = true;
        try {
            await win.setIgnoreCursorEvents(next);
            lastIgnore = next;
        } catch (err) {
            console.error("[Stheno] setIgnoreCursorEvents failed:", err);
        } finally {
            updating = false;
            if (pendingIgnore !== null && pendingIgnore !== lastIgnore) {
                void flushIgnore();
            }
        }
    };

    const applyIgnore = (ignore: boolean) => {
        if (disposed) return;
        pendingIgnore = ignore;
        void flushIgnore();
    };

    // Fail-safe: mặc định xuyên chuột để không khóa cửa sổ bên dưới khi mới mở
    applyIgnore(true);


    const unlisten = await listen<CursorPayload>("cursor-global", (event) => {
        if (disposed) return;
        const { x, y, width, height, inside } = event.payload;

        // 1. Luôn nhìn theo chuột kể cả khi đang gõ VS Code / chơi game ngoài khung 500x700
        // Chia bán kính 550x400 để đầu quay mượt toàn màn hình thay vì chạm max ngay ở mép khung
        const faceX = width * faceAnchor.x;
        const faceY = height * faceAnchor.y;
        const nx = Math.max(-1, Math.min(1, (x - faceX) / 550));
        const ny = Math.max(-1, Math.min(1, -(y - faceY) / 400));
        controller.setLookAt(nx, ny);

        // 2. Chỉ đọc pixel GPU khi chuột đang ở trong khung 500x700
        if (!inside) {
            applyIgnore(true);
            return;
        }

        if (isOverHitTarget(x, y)) {
            applyIgnore(false);
            return;
        }

        const alpha = readCanvasAlpha(canvas, gl, x, y, pixel);
        console.log("[cursor]", { x: Math.round(x), y: Math.round(y), alpha, ignore: alpha < alphaThreshold });
        applyIgnore(alpha < alphaThreshold);
    });

    return () => {
        disposed = true;
        unlisten();
        void win.setIgnoreCursorEvents(false).catch(() => { });
    };
}