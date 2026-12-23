import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";

export interface PinBarsOptions {
    /** Tên biến CSS gắn vào thuộc tính `bottom` của thanh bars */
    cssVar?: string;
    /** Vị trí bottom mặc định khi cửa sổ nằm gọn trên taskbar (CSS px) */
    baseBottomPx?: number;
    /** Khoảng hở tối thiểu phía trên mép trên taskbar (CSS px) */
    taskbarGapPx?: number;
    /** Chiều cao thanh bars để kẹp không tràn lên đỉnh cửa sổ (CSS px) */
    barHeightPx?: number;
}

interface MonitorBounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
    workAreaBottom: number;
    scale: number;
}

export function startPinBarsAboveTaskbar(options: PinBarsOptions = {}): () => void {
    const cssVar = options.cssVar ?? "--stheno-bars-bottom";
    const baseBottomPx = options.baseBottomPx ?? 44;
    const taskbarGapPx = options.taskbarGapPx ?? 6;
    const barHeightPx = options.barHeightPx ?? 42;

    const rootStyle = document.documentElement.style;
    let disposed = false;
    let rafId = 0;
    let monitorRefreshInFlight = false;
    let lastBottomCss = "";

    let bounds: MonitorBounds | null = null;
    let winPos = { x: 0, y: 0 };
    let winSize = { width: 0, height: 0 };
    const unlisteners: UnlistenFn[] = [];

    const applyBottom = () => {
        rafId = 0;
        if (disposed || !bounds || winSize.height <= 0) return;

        const scale = bounds.scale > 0 ? bounds.scale : 1;
        const winBottomPhys = winPos.y + winSize.height;
        // > 0 nghĩa là đáy cửa sổ đã chìm xuống dưới mép trên taskbar
        const overflowCss = Math.max(0, (winBottomPhys - bounds.workAreaBottom) / scale);

        const winHeightCss = winSize.height / scale;
        const maxBottomCss = Math.max(baseBottomPx, winHeightCss - barHeightPx - 6);
        const nextBottomCss = Math.min(
            maxBottomCss,
            Math.max(baseBottomPx, overflowCss + taskbarGapPx)
        );

        const value = `${nextBottomCss.toFixed(1)}px`;
        if (value !== lastBottomCss) {
            lastBottomCss = value;
            rootStyle.setProperty(cssVar, value);
        }
    };

    const scheduleApply = () => {
        if (!rafId && !disposed) {
            rafId = window.requestAnimationFrame(applyBottom);
        }
    };

    const refreshMonitor = async () => {
        if (disposed || monitorRefreshInFlight) return;
        monitorRefreshInFlight = true;
        try {
            const mon = await currentMonitor();
            if (disposed || !mon) return; // Giữ bounds cũ nếu đang bay tạm ngoài màn hình

            const scale = mon.scaleFactor > 0 ? mon.scaleFactor : window.devicePixelRatio || 1;
            // Monitor.workArea có từ @tauri-apps/api 2.6.0; fallback dùng screen.availHeight nếu bản cũ hơn
            const taskbarFallbackPhys = Math.max(
                0,
                (window.screen.height - window.screen.availHeight) * scale
            );
            const workAreaBottom =
                mon.workArea != null
                    ? mon.workArea.position.y + mon.workArea.size.height
                    : mon.position.y + mon.size.height - taskbarFallbackPhys;

            bounds = {
                left: mon.position.x,
                right: mon.position.x + mon.size.width,
                top: mon.position.y,
                bottom: mon.position.y + mon.size.height,
                workAreaBottom,
                scale,
            };
            scheduleApply();
        } catch {
            // Bỏ qua nếu chạy ngoài môi trường Tauri
        } finally {
            monitorRefreshInFlight = false;
        }
    };

    const maybeRefreshMonitorForPos = () => {
        if (!bounds) {
            void refreshMonitor();
            return;
        }
        const cx = winPos.x + winSize.width / 2;
        const probeY = winPos.y + Math.min(40, winSize.height / 2);
        if (
            cx < bounds.left ||
            cx >= bounds.right ||
            probeY < bounds.top ||
            probeY >= bounds.bottom
        ) {
            void refreshMonitor();
        }
    };

    const onWindowFocus = () => {
        void refreshMonitor(); // Cập nhật lại nếu người dùng vừa bật/tắt auto-hide taskbar
    };
    window.addEventListener("focus", onWindowFocus);

    (async () => {
        try {
            const win = getCurrentWindow();
            const [pos, size] = await Promise.all([win.innerPosition(), win.innerSize()]);
            if (disposed) return;

            winPos = { x: pos.x, y: pos.y };
            winSize = { width: size.width, height: size.height };
            await refreshMonitor();

            const uMove = await win.onMoved(({ payload }) => {
                winPos = { x: payload.x, y: payload.y };
                maybeRefreshMonitorForPos();
                scheduleApply();
            });
            if (disposed) uMove();
            else unlisteners.push(uMove);

            const uResize = await win.onResized(({ payload }) => {
                winSize = { width: payload.width, height: payload.height };
                void refreshMonitor();
                scheduleApply();
            });
            if (disposed) uResize();
            else unlisteners.push(uResize);

            const uScale = await win.onScaleChanged(({ payload }) => {
                winSize = { width: payload.size.width, height: payload.size.height };
                if (bounds) bounds.scale = payload.scaleFactor;
                void refreshMonitor();
                scheduleApply();
            });
            if (disposed) uScale();
            else unlisteners.push(uScale);
        } catch {
            // Bỏ qua nếu mở trực tiếp trên trình duyệt thường
        }
    })();

    return () => {
        disposed = true;
        window.removeEventListener("focus", onWindowFocus);
        if (rafId) window.cancelAnimationFrame(rafId);
        unlisteners.forEach((u) => u());
        rootStyle.removeProperty(cssVar);
    };
}