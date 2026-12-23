import {
    availableMonitors,
    currentMonitor,
    getCurrentWindow,
    PhysicalPosition,
    primaryMonitor,
} from "@tauri-apps/api/window";

export interface RunawayControllerOptions {
    /** Số lần chọt THÊM trong lúc đang dỗi trước khi bỏ chạy (mặc định: 1) */
    pokesWhilePoutingToFlee?: number;
    /** Thời gian nghỉ giữa 2 lần bỏ chạy (ms) để tránh double-click gây giật */
    cooldownMs?: number;
    /** Thời lượng 1 cú trượt cơ bản (ms) — chạy càng nhiều lần càng nhanh hơn chút */
    baseDurationMs?: number;
    /** Khoảng đệm tính theo logical px cách mép màn hình / taskbar */
    edgePaddingPx?: number;
    /** Gọi ngay trước khi bắt đầu trượt */
    onFleeStart?: (side: -1 | 1, escapeCount: number, dirX: -1 | 1) => void;
    /** Gọi mỗi khung hình trượt để đẩy quán tính vào Live2D (logical px/s) */
    onMoveStep?: (vx: number, vy: number) => void;
    /** Gọi khi trượt tới đích để tạo nhịp thắng / nhún nhẹ */
    onFleeEnd?: (stopSpeed: number) => void;
}

export interface RunawayControllerHandle {
    /** Gọi khi phát hiện cú chọt trong lúc nhân vật ĐÃ dỗi sẵn (trả về true nếu vừa bỏ chạy) */
    notifyPokeWhilePouting: (side: -1 | 1) => boolean;
    /** Ép bỏ chạy ngay (tiện test từ Console) */
    flee: (side?: -1 | 1) => Promise<boolean>;
    /** Hủy ngay nếu đang trượt (gọi khi người dùng bắt đầu kéo cửa sổ) */
    cancel: () => void;
    /** Đặt lại bộ đếm khi hết dỗi / đã được dỗ */
    resetEscapes: () => void;
    isFleeing: () => boolean;
    getEscapeCount: () => number;
    destroy: () => void;
}

interface Bounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const randRange = (min: number, max: number) => min + Math.random() * (max - min);

/** Trượt nhanh lúc vọt đi rồi hơi hãm vượt nhẹ (~4%) khi dừng */
function easeOutBackSoft(t: number): number {
    const c1 = 1.15;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

// 8 vùng né rải quanh 4 góc, 2 cạnh bên và đáy màn hình
const ANCHOR_SLOTS: ReadonlyArray<readonly [number, number]> = [
    [0.0, 1.0],
    [1.0, 1.0],
    [0.0, 0.0],
    [1.0, 0.0],
    [0.0, 0.45],
    [1.0, 0.45],
    [0.32, 1.0],
    [0.68, 1.0],
];

function pickTargetSpot(
    bounds: Bounds,
    curX: number,
    curY: number,
    pokedSide: -1 | 1
): { x: number; y: number } | null {
    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;
    const diag = Math.hypot(spanX, spanY);
    if (diag < 80) return null;

    const awaySign = -pokedSide; // Bị chọt bên trái (-1) -> ưu tiên chạy sang phải (+1)
    const candidates = ANCHOR_SLOTS.map(([fx, fy]) => {
        const jx = randRange(-0.04, 0.04) * spanX;
        const jy = randRange(-0.04, 0.04) * spanY;
        const x = clamp(Math.round(bounds.minX + fx * spanX + jx), bounds.minX, bounds.maxX);
        const y = clamp(Math.round(bounds.minY + fy * spanY + jy), bounds.minY, bounds.maxY);
        const dist = Math.hypot(x - curX, y - curY);
        const movesAway = (x - curX) * awaySign > 0;
        return { x, y, dist, weight: movesAway ? 2.4 : 1.0 };
    });

    // Ưu tiên điểm cách hiện tại tối thiểu 38% đường chéo
    let pool = candidates.filter((c) => c.dist >= diag * 0.38);
    if (pool.length === 0) {
        pool = [...candidates].sort((a, b) => b.dist - a.dist).slice(0, 3);
    }

    const totalW = pool.reduce((sum, c) => sum + c.weight, 0);
    let r = Math.random() * totalW;
    for (const c of pool) {
        r -= c.weight;
        if (r <= 0) return { x: c.x, y: c.y };
    }
    return { x: pool[pool.length - 1].x, y: pool[pool.length - 1].y };
}

export function createRunawayController(
    options: RunawayControllerOptions = {}
): RunawayControllerHandle {
    const pokesRequired = Math.max(1, options.pokesWhilePoutingToFlee ?? 1);
    const cooldownMs = options.cooldownMs ?? 550;
    const baseDurationMs = options.baseDurationMs ?? 480;
    const edgePaddingPx = options.edgePaddingPx ?? 16;

    let disposed = false;
    let fleeing = false;
    let runToken = 0;
    let rafId: number | null = null;
    let pendingSetPos: Promise<void> | null = null;

    let poutPokeCount = 0;
    let escapeCount = 0;
    let lastFleeEndedAt = -Infinity;

    const cancel = () => {
        runToken++;
        if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
        }
        fleeing = false;
    };

    const flee = async (side: -1 | 1 = 1): Promise<boolean> => {
        if (disposed || fleeing) return false;
        if (performance.now() - lastFleeEndedAt < cooldownMs) return false;

        const myToken = ++runToken;
        fleeing = true;

        try {
            const win = getCurrentWindow();
            const monitor =
                (await currentMonitor()) ??
                (await primaryMonitor()) ??
                (await availableMonitors())[0];
            if (!monitor || myToken !== runToken || disposed) {
                if (myToken === runToken) fleeing = false;
                return false;
            }

            const [curPos, winSize] = await Promise.all([win.outerPosition(), win.outerSize()]);
            if (myToken !== runToken || disposed) {
                if (myToken === runToken) fleeing = false;
                return false;
            }

            const scale = monitor.scaleFactor || 1;
            const pad = Math.round(edgePaddingPx * scale);
            const wa = monitor.workArea;

            const minX = wa.position.x + pad;
            const maxX = Math.max(minX, wa.position.x + wa.size.width - winSize.width - pad);
            const minY = wa.position.y + pad;
            const maxY = Math.max(minY, wa.position.y + wa.size.height - winSize.height - pad);
            const bounds: Bounds = { minX, maxX, minY, maxY };

            const startX = curPos.x;
            const startY = curPos.y;
            const target = pickTargetSpot(bounds, startX, startY, side);
            if (!target) {
                fleeing = false;
                return false;
            }

            escapeCount++;
            poutPokeCount = 0;
            const dirX: -1 | 1 = target.x >= startX ? 1 : -1;
            // Né càng nhiều lần liên tiếp thì chạy hơi nhanh hơn
            const durationMs = Math.max(330, baseDurationMs - Math.min(escapeCount - 1, 3) * 40);

            options.onFleeStart?.(side, escapeCount, dirX);

            const startAt = performance.now();
            let prevAt = startAt;
            let prevX = startX;
            let prevY = startY;
            let lastSentX = startX;
            let lastSentY = startY;
            let lastSpeed = 0;
            let inFlight = false;

            const finish = async () => {
                if (myToken !== runToken || disposed) return;
                if (pendingSetPos) {
                    await pendingSetPos;
                }
                if (myToken !== runToken || disposed) return;
                if (lastSentX !== target.x || lastSentY !== target.y) {
                    try {
                        await win.setPosition(new PhysicalPosition(target.x, target.y));
                    } catch {
                        // Bỏ qua nếu cửa sổ bị hủy/khóa trong lúc đang chạy
                    }
                }
                if (myToken !== runToken || disposed) return;
                fleeing = false;
                lastFleeEndedAt = performance.now();
                options.onFleeEnd?.(Math.min(lastSpeed * 0.45, 520));
            };

            const tick = (now: number) => {
                if (myToken !== runToken || disposed) return;
                const rawT = clamp((now - startAt) / durationMs, 0, 1);
                const eased = easeOutBackSoft(rawT);
                const nextX = clamp(
                    Math.round(startX + (target.x - startX) * eased),
                    bounds.minX,
                    bounds.maxX
                );
                const nextY = clamp(
                    Math.round(startY + (target.y - startY) * eased),
                    bounds.minY,
                    bounds.maxY
                );

                const frameDt = Math.max((now - prevAt) / 1000, 1 / 240);
                const vx = (nextX - prevX) / frameDt / scale;
                const vy = (nextY - prevY) / frameDt / scale;
                prevX = nextX;
                prevY = nextY;
                prevAt = now;
                lastSpeed = Math.hypot(vx, vy);

                if (Math.abs(vx) > 10 || Math.abs(vy) > 10) {
                    options.onMoveStep?.(clamp(vx, -1350, 1350), clamp(vy, -1350, 1350));
                }

                if (!inFlight && (nextX !== lastSentX || nextY !== lastSentY)) {
                    inFlight = true;
                    lastSentX = nextX;
                    lastSentY = nextY;
                    const p = win
                        .setPosition(new PhysicalPosition(nextX, nextY))
                        .catch(() => { })
                        .finally(() => {
                            inFlight = false;
                            if (pendingSetPos === p) pendingSetPos = null;
                        });
                    pendingSetPos = p;
                }

                if (rawT < 1) {
                    rafId = window.requestAnimationFrame(tick);
                } else {
                    rafId = null;
                    void finish();
                }
            };

            rafId = window.requestAnimationFrame(tick);
            return true;
        } catch {
            if (myToken === runToken) fleeing = false;
            return false;
        }
    };

    return {
        notifyPokeWhilePouting(side: -1 | 1): boolean {
            if (disposed || fleeing) return false;
            if (performance.now() - lastFleeEndedAt < cooldownMs) return false;
            poutPokeCount++;
            if (poutPokeCount >= pokesRequired) {
                poutPokeCount = 0;
                void flee(side);
                return true;
            }
            return false;
        },
        flee,
        cancel,
        resetEscapes() {
            poutPokeCount = 0;
            escapeCount = 0;
        },
        isFleeing: () => fleeing,
        getEscapeCount: () => escapeCount,
        destroy() {
            disposed = true;
            cancel();
        },
    };
}