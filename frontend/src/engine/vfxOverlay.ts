export interface VfxOverlayHandle {
    /** Gọi mỗi khi trạng thái xoa đầu bật/tắt */
    setHeadpatActive: (active: boolean) => void;
    /** Bắn nhanh một đợt tim hồng ngay lập tức */
    burstHearts: (count?: number) => void;
    /** Bật/tắt gân xanh 💢 ở thái dương (side: 1 = phải, -1 = trái) */
    setAngryActive: (active: boolean, side?: -1 | 1) => void;
    /** Nhảy nảy lại gân xanh 💢 khi bị spam-click tiếp lúc đang dỗi */
    pulseAnger: () => void;
    /** Hiện dấu ? tò mò khi ngó nghiêng */
    spawnCurious: (side?: -1 | 1) => void;
    /** Thả nốt nhạc ♪ / ♫ bay lên khi ngân nga */
    spawnNote: (side?: -1 | 1) => void;
    /** Hiện 3 chấm ... khi thở dài */
    spawnSigh: () => void;
    /** Bắn tia lấp lánh ✦ khi vươn vai */
    spawnSparkle: (side?: -1 | 1) => void;
    /** Bật dấu ! nhanh khi hắt xì */
    spawnExclaim: (side?: -1 | 1) => void;
    /** Thả 1 tim hồng bé xíu khi ngại ngùng */
    spawnShyHeart: (side?: -1 | 1) => void;
    /** Bật/tắt vòng lặp Z z z bay chéo khi ngủ gật */
    setSleepActive: (active: boolean) => void;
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
const SPARKLE_PATH =
    "M12 2.2C13.1 8.1 15.9 10.9 21.8 12C15.9 13.1 13.1 15.9 12 21.8C10.9 15.9 8.1 13.1 2.2 12C8.1 10.9 10.9 8.1 12 2.2Z";
const HEART_COLORS = ["#ff6fa3", "#ff8ab8", "#ff4f8b", "#ffa8cb"];
const NOTE_COLORS = ["#ff9ec4", "#7dd3fc", "#b9a2ff", "#ffd166"];
const SPARKLE_COLORS = ["#ffd166", "#ffe58f", "#bae6fd"];

const ANGER_PATHS = [
    "M4.2 9.4 Q9.4 9.4 9.4 4.2",
    "M14.6 4.2 Q14.6 9.4 19.8 9.4",
    "M19.8 14.6 Q14.6 14.6 14.6 19.8",
    "M9.4 19.8 Q9.4 14.6 4.2 14.6",
] as const;

const randRange = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];

function makeSvg(viewBox: string, className: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add(className);
    return svg;
}

function appendOutlinedPath(
    svg: SVGSVGElement,
    d: string,
    fillColor: string,
    outerWidth: string,
    innerWidth: string
) {
    const outer = document.createElementNS(SVG_NS, "path");
    outer.setAttribute("d", d);
    outer.setAttribute("fill", "none");
    outer.setAttribute("stroke", "#ffffff");
    outer.setAttribute("stroke-width", outerWidth);
    outer.setAttribute("stroke-linecap", "round");
    outer.setAttribute("stroke-linejoin", "round");
    svg.appendChild(outer);

    const inner = document.createElementNS(SVG_NS, "path");
    inner.setAttribute("d", d);
    inner.setAttribute("fill", "none");
    inner.setAttribute("stroke", fillColor);
    inner.setAttribute("stroke-width", innerWidth);
    inner.setAttribute("stroke-linecap", "round");
    inner.setAttribute("stroke-linejoin", "round");
    svg.appendChild(inner);
}

function buildAngerSvg(): SVGSVGElement {
    const svg = makeSvg("0 0 24 24", "stheno-vfx-anger");
    for (const d of ANGER_PATHS) {
        appendOutlinedPath(svg, d, "#ff3b5c", "5.2", "2.7");
    }
    return svg;
}

function buildQuestionSvg(): SVGSVGElement {
    const svg = makeSvg("0 0 24 24", "stheno-vfx-q");
    appendOutlinedPath(
        svg,
        "M7.6 8.3C7.6 5.1 10.1 3.3 12.6 3.3C15.3 3.3 17.1 4.9 17.1 7.2C17.1 9.6 13.7 10.7 12.7 12.4C12.3 13.1 12.3 13.8 12.3 14.5",
        "#38bdf8",
        "5.6",
        "2.9"
    );
    const dotOuter = document.createElementNS(SVG_NS, "circle");
    dotOuter.setAttribute("cx", "12.3");
    dotOuter.setAttribute("cy", "19.2");
    dotOuter.setAttribute("r", "3.0");
    dotOuter.setAttribute("fill", "#ffffff");
    svg.appendChild(dotOuter);

    const dotInner = document.createElementNS(SVG_NS, "circle");
    dotInner.setAttribute("cx", "12.3");
    dotInner.setAttribute("cy", "19.2");
    dotInner.setAttribute("r", "1.7");
    dotInner.setAttribute("fill", "#38bdf8");
    svg.appendChild(dotInner);

    return svg;
}

function buildExclaimSvg(): SVGSVGElement {
    const svg = makeSvg("0 0 24 24", "stheno-vfx-exclaim");
    appendOutlinedPath(svg, "M12 3.8V13.8", "#ff6b35", "6.2", "3.2");

    const dotOuter = document.createElementNS(SVG_NS, "circle");
    dotOuter.setAttribute("cx", "12");
    dotOuter.setAttribute("cy", "19.1");
    dotOuter.setAttribute("r", "3.2");
    dotOuter.setAttribute("fill", "#ffffff");
    svg.appendChild(dotOuter);

    const dotInner = document.createElementNS(SVG_NS, "circle");
    dotInner.setAttribute("cx", "12");
    dotInner.setAttribute("cy", "19.1");
    dotInner.setAttribute("r", "1.8");
    dotInner.setAttribute("fill", "#ff6b35");
    svg.appendChild(dotInner);

    return svg;
}

function buildSparkleSvg(color: string): SVGSVGElement {
    const svg = makeSvg("0 0 24 24", "stheno-vfx-sparkle");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", SPARKLE_PATH);
    path.setAttribute("fill", color);
    path.setAttribute("stroke", "#ffffff");
    path.setAttribute("stroke-width", "1.2");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
}

function buildNoteSvg(isDouble: boolean, color: string): SVGSVGElement {
    const svg = makeSvg("0 0 26 26", "stheno-vfx-note");

    if (!isDouble) {
        const d = "M12.6 18.2V5.2C16.2 6.0 18.8 8.0 18.6 11.2";
        const headOuter = document.createElementNS(SVG_NS, "ellipse");
        headOuter.setAttribute("cx", "9.2");
        headOuter.setAttribute("cy", "18.8");
        headOuter.setAttribute("rx", "4.8");
        headOuter.setAttribute("ry", "3.8");
        headOuter.setAttribute("transform", "rotate(-18 9.2 18.8)");
        headOuter.setAttribute("fill", "#ffffff");
        svg.appendChild(headOuter);

        appendOutlinedPath(svg, d, color, "4.8", "2.4");

        const headInner = document.createElementNS(SVG_NS, "ellipse");
        headInner.setAttribute("cx", "9.2");
        headInner.setAttribute("cy", "18.8");
        headInner.setAttribute("rx", "3.5");
        headInner.setAttribute("ry", "2.6");
        headInner.setAttribute("transform", "rotate(-18 9.2 18.8)");
        headInner.setAttribute("fill", color);
        svg.appendChild(headInner);
        return svg;
    }

    const beamPath = "M9.8 18.8V7.8L20.4 5.4V16.6";
    for (const [cx, cy] of [
        [6.8, 19.3],
        [17.4, 17.1],
    ]) {
        const hOut = document.createElementNS(SVG_NS, "ellipse");
        hOut.setAttribute("cx", String(cx));
        hOut.setAttribute("cy", String(cy));
        hOut.setAttribute("rx", "4.4");
        hOut.setAttribute("ry", "3.5");
        hOut.setAttribute("transform", `rotate(-18 ${cx} ${cy})`);
        hOut.setAttribute("fill", "#ffffff");
        svg.appendChild(hOut);
    }
    appendOutlinedPath(svg, beamPath, color, "4.8", "2.5");
    for (const [cx, cy] of [
        [6.8, 19.3],
        [17.4, 17.1],
    ]) {
        const hIn = document.createElementNS(SVG_NS, "ellipse");
        hIn.setAttribute("cx", String(cx));
        hIn.setAttribute("cy", String(cy));
        hIn.setAttribute("rx", "3.2");
        hIn.setAttribute("ry", "2.3");
        hIn.setAttribute("transform", `rotate(-18 ${cx} ${cy})`);
        hIn.setAttribute("fill", color);
        svg.appendChild(hIn);
    }
    return svg;
}

function buildZSvg(): SVGSVGElement {
    const svg = makeSvg("0 0 24 24", "stheno-vfx-zzz");
    appendOutlinedPath(svg, "M5.5 5.5H18.5L5.5 18.5H18.5", "#93b8ff", "6.2", "3.0");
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

    let sleeping = false;
    let sleepSpawnTimer: number | null = null;
    let sleepIndex = 0;

    const activeTempEls = new Set<Element>();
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

    const clearSleepTimer = () => {
        if (sleepSpawnTimer !== null) {
            window.clearTimeout(sleepSpawnTimer);
            sleepSpawnTimer = null;
        }
    };

    const removeTempEl = (el: Element, timerId?: number) => {
        if (timerId !== undefined) {
            window.clearTimeout(timerId);
            cleanupTimers.delete(timerId);
        }
        activeHearts.delete(el as SVGSVGElement);
        if (!activeTempEls.has(el)) return;
        activeTempEls.delete(el);
        el.remove();
    };

    const attachTempElement = (el: Element, lifetimeMs: number) => {
        activeTempEls.add(el);
        container.appendChild(el);
        const fallbackTimer = window.setTimeout(() => {
            removeTempEl(el, fallbackTimer);
        }, lifetimeMs);
        cleanupTimers.add(fallbackTimer);
        el.addEventListener(
            "animationend",
            (ev) => {
                if (ev.target !== el) return;
                removeTempEl(el, fallbackTimer);
            },
            { once: true }
        );
    };

    const spawnHeart = () => {
        if (disposed || activeHearts.size >= maxHearts) return;

        const svg = makeSvg("0 0 24 24", "stheno-vfx-heart");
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
        attachTempElement(svg, durMs + 160);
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

    const spawnCurious = (side: -1 | 1 = 1) => {
        if (disposed) return;
        const svg = buildQuestionSvg();
        svg.style.setProperty("--q-x", side >= 0 ? "44px" : "-44px");
        svg.style.setProperty("--q-tilt", side >= 0 ? "12deg" : "-12deg");
        attachTempElement(svg, 1950);
    };

    const spawnNote = (side: -1 | 1 = 1) => {
        if (disposed) return;
        const isDouble = Math.random() < 0.45;
        const svg = buildNoteSvg(isDouble, pick(NOTE_COLORS));
        const startX = side * randRange(32, 56);
        const driftX = side * randRange(12, 30);
        svg.style.setProperty("--note-x", `${startX.toFixed(1)}px`);
        svg.style.setProperty("--note-y", `${randRange(20, 26).toFixed(1)}%`);
        svg.style.setProperty("--note-drift", `${driftX.toFixed(1)}px`);
        svg.style.setProperty("--note-sway", `${(side * randRange(-10, -16)).toFixed(1)}px`);
        svg.style.setProperty("--note-rot", `${randRange(-14, 14).toFixed(1)}deg`);
        svg.style.setProperty("--note-size", `${isDouble ? 24 : 21}px`);
        attachTempElement(svg, 1950);
    };

    const spawnSigh = () => {
        if (disposed) return;
        const wrap = document.createElement("div");
        wrap.className = "stheno-vfx-sigh";
        wrap.setAttribute("aria-hidden", "true");
        for (let i = 0; i < 3; i++) {
            const dot = document.createElement("span");
            dot.className = "stheno-vfx-sigh-dot";
            dot.style.animationDelay = `${i * 150}ms`;
            wrap.appendChild(dot);
        }
        attachTempElement(wrap, 2350);
    };

    const spawnSparkle = (side: -1 | 1 = 1) => {
        if (disposed) return;
        const configs = [
            { dx: side * randRange(38, 52), top: randRange(18, 22), size: 20, delay: 0 },
            { dx: side * randRange(56, 70), top: randRange(25, 31), size: 13, delay: 140 },
        ];
        for (const cfg of configs) {
            const emit = () => {
                if (disposed) return;
                const svg = buildSparkleSvg(pick(SPARKLE_COLORS));
                svg.style.setProperty("--sp-x", `${cfg.dx.toFixed(1)}px`);
                svg.style.setProperty("--sp-y", `${cfg.top.toFixed(1)}%`);
                svg.style.setProperty("--sp-size", `${cfg.size}px`);
                svg.style.setProperty("--sp-rot", `${randRange(-25, 25).toFixed(1)}deg`);
                attachTempElement(svg, 1150);
            };
            if (cfg.delay === 0) {
                emit();
            } else {
                const t = window.setTimeout(() => {
                    cleanupTimers.delete(t);
                    emit();
                }, cfg.delay);
                cleanupTimers.add(t);
            }
        }
    };

    const spawnExclaim = (side: -1 | 1 = 1) => {
        if (disposed) return;
        const svg = buildExclaimSvg();
        svg.style.setProperty("--ex-x", side >= 0 ? "40px" : "-40px");
        svg.style.setProperty("--ex-tilt", side >= 0 ? "11deg" : "-11deg");
        attachTempElement(svg, 1100);
    };

    const spawnShyHeart = (side: -1 | 1 = 1) => {
        if (disposed) return;
        const svg = makeSvg("0 0 24 24", "stheno-vfx-shy-heart");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", HEART_PATH);
        path.setAttribute("fill", "#ff8ab8");
        path.setAttribute("stroke", "#ffffff");
        path.setAttribute("stroke-width", "1.4");
        svg.appendChild(path);

        const startX = side * randRange(30, 42);
        svg.style.setProperty("--sh-x", `${startX.toFixed(1)}px`);
        svg.style.setProperty("--sh-drift", `${(side * randRange(8, 16)).toFixed(1)}px`);
        svg.style.setProperty("--sh-rot", `${(side * randRange(6, 14)).toFixed(1)}deg`);
        attachTempElement(svg, 2050);
    };

    const spawnZzz = () => {
        if (disposed || !sleeping) return;
        const svg = buildZSvg();
        const size = sleepIndex % 3 === 0 ? 22 : sleepIndex % 3 === 1 ? 18 : 14;
        sleepIndex++;
        svg.style.setProperty("--z-size", `${size}px`);
        svg.style.setProperty("--z-x", `${randRange(26, 38).toFixed(1)}px`);
        svg.style.setProperty("--z-drift", `${randRange(32, 48).toFixed(1)}px`);
        svg.style.setProperty("--z-rot", `${randRange(-10, 14).toFixed(1)}deg`);
        attachTempElement(svg, 3100);
    };

    const scheduleNextZzz = () => {
        if (disposed || !sleeping) return;
        sleepSpawnTimer = window.setTimeout(() => {
            sleepSpawnTimer = null;
            if (disposed || !sleeping) return;
            spawnZzz();
            scheduleNextZzz();
        }, 1150);
    };

    const applyAngerPlacement = (el: SVGSVGElement, side: -1 | 1) => {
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

    const setSleepActive = (active: boolean) => {
        if (disposed || active === sleeping) return;
        sleeping = active;
        clearSleepTimer();
        if (!active) return;
        sleepIndex = 0;
        spawnZzz();
        scheduleNextZzz();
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
        spawnCurious,
        spawnNote,
        spawnSigh,
        spawnSparkle,
        spawnExclaim,
        spawnShyHeart,
        setSleepActive,
        destroy() {
            disposed = true;
            patting = false;
            angryActive = false;
            sleeping = false;
            clearPatTimers();
            clearAngerLeaveTimer();
            clearSleepTimer();
            cleanupTimers.forEach((id) => window.clearTimeout(id));
            cleanupTimers.clear();
            activeTempEls.forEach((el) => el.remove());
            activeTempEls.clear();
            activeHearts.clear();
            angerEl?.remove();
            angerEl = null;
        },
    };
}