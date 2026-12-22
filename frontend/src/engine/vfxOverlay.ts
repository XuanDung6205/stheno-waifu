export interface VfxOverlayHandle {
    /** Gọi mỗi khi trạng thái xoa đầu bật/tắt */
    setHeadpatActive: (active: boolean) => void;
    /** Bắn nhanh một đợt tim hồng ngay lập tức */
    burstHearts: (count?: number) => void;
    /** Bật/tắt gân xanh 💢 ở thái dương (side: 1 = phải, -1 = trái) */
    setAngryActive: (active: boolean, side?: -1 | 1) => void;
    /** Nhảy nảy lại gân xanh 💢 khi bị spam-click tiếp lúc đang dỗi */
    pulseAnger: () => void;
    /** Dọn toàn bộ timer và phần tử VFX đang bay */
    destroy: () => void;
}

export interface VfxOverlayOptions {
    /** Thời gian xoa đầu liên tục trước khi bắt đầu bay tim (ms) */
    heartDelayMs?: number;
    /** Giới hạn số tim tối đa cùng lúc trên màn hình */
    maxHearts?: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const HEART_PATH =
    "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z";
const HEART_COLORS = ["#ff6fa3", "#ff8ab8", "#ff4f8b", "#ffa8cb"];

const ANGER_PATHS = [
    "M4.2 9.4 Q9.4 9.4 9.4 4.2",
    "M14.6 4.2 Q14.6 9.4 19.8 9.4",
    "M19.8 14.6 Q14.6 14.6 14.6 19.8",
    "M9.4 19.8 Q9.4 14.6 4.2 14.6",
] as const;

const randRange = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];

function buildAngerSvg(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("stheno-vfx-anger");

    // Viền trắng bên ngoài để nổi bật trên cả tóc sáng lẫn wallpaper tối
    for (const d of ANGER_PATHS) {
        const outer = document.createElementNS(SVG_NS, "path");
        outer.setAttribute("d", d);
        outer.setAttribute("fill", "none");
        outer.setAttribute("stroke", "#ffffff");
        outer.setAttribute("stroke-width", "5.2");
        outer.setAttribute("stroke-linecap", "round");
        svg.appendChild(outer);
    }
    for (const d of ANGER_PATHS) {
        const inner = document.createElementNS(SVG_NS, "path");
        inner.setAttribute("d", d);
        inner.setAttribute("fill", "none");
        inner.setAttribute("stroke", "#ff3b5c");
        inner.setAttribute("stroke-width", "2.7");
        inner.setAttribute("stroke-linecap", "round");
        svg.appendChild(inner);
    }

    return svg;
}

export function createVfxOverlay(
    container: HTMLElement,
    options: VfxOverlayOptions = {}
): VfxOverlayHandle {
    const heartDelayMs = options.heartDelayMs ?? 2000;
    const maxHearts = options.maxHearts ?? 14;

    let disposed = false;
    let patting = false;
    let heartDelayTimer: number | null = null;
    let heartSpawnTimer: number | null = null;

    let angryActive = false;
    let angerEl: SVGSVGElement | null = null;
    let angerLeaveTimer: number | null = null;

    const activeHearts = new Set<SVGSVGElement>();
    const cleanupTimers = new Set<number>();

    const clearPatTimers = () => {
        if (heartDelayTimer !== null) {
            window.clearTimeout(heartDelayTimer);
            heartDelayTimer = null;
        }
        if (heartSpawnTimer !== null) {
            window.clearTimeout(heartSpawnTimer);
            heartSpawnTimer = null;
        }
    };

    const clearAngerLeaveTimer = () => {
        if (angerLeaveTimer !== null) {
            window.clearTimeout(angerLeaveTimer);
            angerLeaveTimer = null;
        }
    };

    const removeHeart = (el: SVGSVGElement, timerId?: number) => {
        if (timerId !== undefined) {
            window.clearTimeout(timerId);
            cleanupTimers.delete(timerId);
        }
        if (!activeHearts.has(el)) return;
        activeHearts.delete(el);
        el.remove();
    };

    const spawnHeart = () => {
        if (disposed || activeHearts.size >= maxHearts) return;

        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.classList.add("stheno-vfx-heart");

        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", HEART_PATH);
        path.setAttribute("fill", pick(HEART_COLORS));
        path.setAttribute("stroke", "rgba(255, 255, 255, 0.5)");
        path.setAttribute("stroke-width", "0.9");
        svg.appendChild(path);

        const zoneRoll = Math.random();
        let startX: number;
        let startY: number;
        let driftX: number;
        if (zoneRoll < 0.4) {
            startX = randRange(-64, -24);
            startY = randRange(15, 22);
            driftX = randRange(-18, 4);
        } else if (zoneRoll < 0.8) {
            startX = randRange(24, 64);
            startY = randRange(15, 22);
            driftX = randRange(-4, 18);
        } else {
            startX = randRange(-22, 22);
            startY = randRange(10, 14);
            driftX = randRange(-14, 14);
        }

        const size = randRange(11, 18);
        const scale = randRange(0.92, 1.15);
        const rise = randRange(68, 102);
        const durMs = Math.round(randRange(1300, 1750));
        const rot = randRange(-16, 16);
        const endRot = rot + randRange(-18, 18);
        const sway1 = randRange(6, 13) * (Math.random() < 0.5 ? 1 : -1);
        const sway2 = -sway1 * randRange(0.75, 1.15);

        svg.style.setProperty("--start-x", `${startX.toFixed(1)}px`);
        svg.style.setProperty("--start-y", `${startY.toFixed(1)}%`);
        svg.style.setProperty("--heart-size", `${size.toFixed(1)}px`);
        svg.style.setProperty("--scale", scale.toFixed(2));
        svg.style.setProperty("--rise", `${rise.toFixed(1)}px`);
        svg.style.setProperty("--dur", `${durMs}ms`);
        svg.style.setProperty("--rot", `${rot.toFixed(1)}deg`);
        svg.style.setProperty("--end-rot", `${endRot.toFixed(1)}deg`);
        svg.style.setProperty("--sway-1", `${sway1.toFixed(1)}px`);
        svg.style.setProperty("--sway-2", `${sway2.toFixed(1)}px`);
        svg.style.setProperty("--drift-x", `${driftX.toFixed(1)}px`);

        activeHearts.add(svg);
        container.appendChild(svg);

        const fallbackTimer = window.setTimeout(() => {
            removeHeart(svg, fallbackTimer);
        }, durMs + 160);
        cleanupTimers.add(fallbackTimer);

        svg.addEventListener(
            "animationend",
            () => {
                removeHeart(svg, fallbackTimer);
            },
            { once: true }
        );
    };

    const burstHearts = (count = 2) => {
        for (let i = 0; i < count; i++) {
            if (i === 0) {
                spawnHeart();
            } else {
                const t = window.setTimeout(() => {
                    cleanupTimers.delete(t);
                    spawnHeart();
                }, i * 110);
                cleanupTimers.add(t);
            }
        }
    };

    const scheduleNextHeart = () => {
        if (disposed || !patting) return;
        heartSpawnTimer = window.setTimeout(() => {
            heartSpawnTimer = null;
            if (disposed || !patting) return;
            spawnHeart();
            scheduleNextHeart();
        }, randRange(360, 520));
    };

    const applyAngerPlacement = (el: SVGSVGElement, side: -1 | 1) => {
        // Hiện 💢 ở thái dương cùng phía bị chọt
        el.style.setProperty("--anger-x", side >= 0 ? "34px" : "-34px");
        el.style.setProperty("--anger-tilt", side >= 0 ? "14deg" : "-14deg");
    };

    const replayAngerPop = (el: SVGSVGElement) => {
        el.classList.remove("is-leaving");
        el.style.animation = "none";
        void el.getBoundingClientRect();
        el.style.animation = "";
    };

    const setAngryActive = (active: boolean, side: -1 | 1 = 1) => {
        if (disposed) return;

        if (active) {
            clearAngerLeaveTimer();
            angryActive = true;
            if (!angerEl) {
                angerEl = buildAngerSvg();
                applyAngerPlacement(angerEl, side);
                container.appendChild(angerEl);
            } else {
                applyAngerPlacement(angerEl, side);
                replayAngerPop(angerEl);
            }
            return;
        }

        if (!angryActive && !angerEl) return;
        angryActive = false;
        if (!angerEl) return;

        clearAngerLeaveTimer();
        const target = angerEl;
        target.classList.add("is-leaving");
        angerLeaveTimer = window.setTimeout(() => {
            angerLeaveTimer = null;
            if (angerEl === target) {
                target.remove();
                angerEl = null;
            }
        }, 240);
    };

    const pulseAnger = () => {
        if (disposed || !angerEl || !angryActive) return;
        replayAngerPop(angerEl);
    };

    return {
        setHeadpatActive(active: boolean) {
            if (disposed || active === patting) return;
            patting = active;
            clearPatTimers();

            if (!active) return;

            heartDelayTimer = window.setTimeout(() => {
                heartDelayTimer = null;
                if (disposed || !patting) return;
                burstHearts(2);
                scheduleNextHeart();
            }, heartDelayMs);
        },
        burstHearts,
        setAngryActive,
        pulseAnger,
        destroy() {
            disposed = true;
            patting = false;
            angryActive = false;
            clearPatTimers();
            clearAngerLeaveTimer();
            cleanupTimers.forEach((id) => window.clearTimeout(id));
            cleanupTimers.clear();
            activeHearts.forEach((el) => el.remove());
            activeHearts.clear();
            angerEl?.remove();
            angerEl = null;
        },
    };
}