export interface ZoomControllerOptions {
    /** Tỉ lệ thu nhỏ tối đa (0.4 = bé xíu ngồi gọn sát taskbar) */
    min?: number;
    /** Tỉ lệ phóng to tối đa (1.65 = nửa người to rõ để nói chuyện) */
    max?: number;
    /** Tỉ lệ mặc định nếu chưa có giá trị đã lưu */
    initial?: number;
    /** Độ cứng lò xo (càng lớn phản hồi càng nhanh) */
    stiffness?: number;
    /** Độ cản (nhỏ hơn = nảy nhiều hơn) */
    damping?: number;
    /** Key lưu localStorage (để "" nếu không muốn lưu) */
    storageKey?: string;
    /** Bắn tia lấp lánh ✦ khi đổi cỡ đủ ngưỡng */
    onSparkle?: (side: -1 | 1) => void;
}

export interface ZoomController {
    setTarget: (next: number, immediate?: boolean) => void;
    scaleBy: (factor: number) => void;
    reset: () => void;
    /** Gọi mỗi tick trong app.ticker (trả về scale hiện tại đã nội suy lò xo) */
    step: (dt: number) => number;
    getCurrent: () => number;
    getTarget: () => number;
    isAnimating: () => boolean;
    /** Độ lệch Y (px) cần cộng vào baseY để neo đáy khi thu nhỏ / neo đầu khi phóng to */
    getOffsetY: (baseHeight: number) => number;
    /** Độ dịch chuyển của đỉnh đầu (px) so với lúc zoom = 1 (dùng nếu muốn kéo VFX theo đầu) */
    getHeadDeltaY: (baseHeight: number) => number;
    destroy: () => void;
}

const clamp = (v: number, min: number, max: number) =>
    Math.max(min, Math.min(max, v));

export function calcZoomOffsetY(zoom: number, baseHeight: number): number {
    if (zoom <= 1) {
        // Thu nhỏ: kéo tâm xuống để chân bám sát đáy cửa sổ (gần taskbar)
        return (1 - zoom) * baseHeight * 0.48;
    }
    // Phóng to: kéo tâm xuống để đỉnh đầu/tai mèo vẫn nằm gọn trong khung 300x680
    return (zoom - 1) * baseHeight * 0.39;
}

function readStoredZoom(key: string, fallback: number, min: number, max: number): number {
    if (!key) return fallback;
    try {
        const raw = window.localStorage.getItem(key);
        const val = raw ? Number.parseFloat(raw) : Number.NaN;
        return Number.isFinite(val) ? clamp(val, min, max) : fallback;
    } catch {
        return fallback;
    }
}

export function createZoomController(
    options: ZoomControllerOptions = {}
): ZoomController {
    const min = options.min ?? 0.4;
    const max = options.max ?? 1.65;
    const stiffness = options.stiffness ?? 165;
    const damping = options.damping ?? 19; // ~0.74 damping ratio: nhạy và hơi nảy nhẹ
    const storageKey = options.storageKey ?? "stheno.zoom.v1";

    const startZoom = clamp(
        readStoredZoom(storageKey, options.initial ?? 1, min, max),
        min,
        max
    );

    let current = startZoom;
    let target = startZoom;
    let velocity = 0;

    let saveTimer: number | null = null;
    let lastSparkleAt = -Infinity;
    let lastSparkleTarget = startZoom;
    let sparkleSide: -1 | 1 = 1;

    const scheduleSave = () => {
        if (!storageKey) return;
        if (saveTimer !== null) window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
            saveTimer = null;
            try {
                window.localStorage.setItem(storageKey, target.toFixed(3));
            } catch {
                // Bỏ qua nếu storage bị chặn
            }
        }, 250);
    };

    const maybeSparkle = () => {
        if (!options.onSparkle) return;
        const now = performance.now();
        if (Math.abs(target - lastSparkleTarget) >= 0.075 && now - lastSparkleAt >= 240) {
            lastSparkleTarget = target;
            lastSparkleAt = now;
            sparkleSide = sparkleSide === 1 ? -1 : 1;
            options.onSparkle(sparkleSide);
        }
    };

    const setTarget = (next: number, immediate = false) => {
        const clamped = clamp(next, min, max);
        if (immediate) {
            current = clamped;
            target = clamped;
            velocity = 0;
            lastSparkleTarget = clamped;
            scheduleSave();
            return;
        }
        if (Math.abs(clamped - target) < 0.0005) return;
        target = clamped;
        maybeSparkle();
        scheduleSave();
    };

    return {
        setTarget,
        scaleBy(factor: number) {
            if (!Number.isFinite(factor) || factor <= 0) return;
            setTarget(target * factor);
        },
        reset() {
            setTarget(1);
        },
        step(rawDt: number) {
            const dt = clamp(rawDt, 0, 0.05);
            if (Math.abs(target - current) < 0.0005 && Math.abs(velocity) < 0.002) {
                current = target;
                velocity = 0;
                return current;
            }
            const accel = (target - current) * stiffness - velocity * damping;
            velocity += accel * dt;
            // Cho phép vượt biên một chút để có cảm giác lò xo nhưng không bị biến dạng
            current = clamp(current + velocity * dt, min * 0.9, max * 1.06);
            return current;
        },
        getCurrent: () => current,
        getTarget: () => target,
        isAnimating: () =>
            Math.abs(target - current) >= 0.0005 || Math.abs(velocity) >= 0.002,
        getOffsetY(baseHeight: number) {
            return calcZoomOffsetY(current, baseHeight);
        },
        getHeadDeltaY(baseHeight: number) {
            return calcZoomOffsetY(current, baseHeight) + (1 - current) * baseHeight * 0.5;
        },
        destroy() {
            if (saveTimer !== null) {
                window.clearTimeout(saveTimer);
                saveTimer = null;
            }
        },
    };
}

/** Gắn lắng nghe Ctrl + Cuộn (và Ctrl + 0 reset về 1.0). Trả về hàm cleanup. */
export function bindCtrlWheelZoom(
    zoom: ZoomController,
    options?: {
        sensitivity?: number;
        isEnabled?: () => boolean;
        target?: Window | HTMLElement;
    }
): () => void {
    const wheelTarget = options?.target ?? window;
    const sensitivity = options?.sensitivity ?? 0.0011;
    const isEnabled = options?.isEnabled ?? (() => true);

    const onWheel = (rawEvent: Event) => {
        const e = rawEvent as WheelEvent;
        if (!(e.ctrlKey || e.metaKey)) return;
        // Chặn WebView2 tự phóng to/thu nhỏ nguyên trang HTML
        e.preventDefault();
        if (!isEnabled()) return;

        const unitScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
        const dy = e.deltaY * unitScale;
        if (dy === 0) return;

        zoom.scaleBy(Math.exp(-dy * sensitivity));
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (!(e.ctrlKey || e.metaKey) || e.key !== "0") return;
        e.preventDefault();
        if (!isEnabled()) return;
        zoom.reset();
    };

    wheelTarget.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);

    return () => {
        wheelTarget.removeEventListener("wheel", onWheel);
        window.removeEventListener("keydown", onKeyDown);
    };
}