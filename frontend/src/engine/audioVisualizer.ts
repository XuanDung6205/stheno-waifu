export type VisualizerMode = "bars" | "halo";

export interface AudioVisualizerOptions {
    canvas: HTMLCanvasElement;
    mode?: VisualizerMode;
    barCount?: number;
    /** Màu gốc (mặc định hợp tông xanh tóc + hồng tai của Stheno) */
    colorStart?: string;
    colorEnd?: string;
}

export interface AudioVisualizerController {
    /** Đẩy mảng năng lượng 0..1 từ WebSocket Python hoặc event Rust WASAPI */
    setBands: (bands: ArrayLike<number>) => void;
    /** Nối thẳng vào thẻ <audio> phát file .wav ở frontend (không cần Rust) */
    attachAudioElement: (audio: HTMLAudioElement) => () => void;
    setMode: (mode: VisualizerMode) => void;
    setColors: (start: string, end: string) => void;
    destroy: () => void;
}

const mediaSourceCache = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();

export function createAudioVisualizer(
    options: AudioVisualizerOptions
): AudioVisualizerController {
    const { canvas } = options;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        return {
            setBands: () => { },
            attachAudioElement: () => () => { },
            setMode: () => { },
            setColors: () => { },
            destroy: () => { },
        };
    }

    let mode: VisualizerMode = options.mode ?? "bars";
    const barCount = Math.max(8, Math.min(48, options.barCount ?? 24));
    let colorStart = options.colorStart ?? "#7ad7ff";
    let colorEnd = options.colorEnd ?? "#ff9ec9";

    const targets = new Float32Array(barCount);
    const smoothed = new Float32Array(barCount);

    let width = 0;
    let height = 0;
    let rafId = 0;
    let destroyed = false;
    let analyserRaf = 0;
    let activeAudioCtx: AudioContext | null = null;

    const resize = () => {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const drawBars = (grad: CanvasGradient) => {
        const half = Math.ceil(barCount / 2);
        const gap = 3;
        const totalW = width - 8;
        const barW = Math.max(2, (totalW - gap * (barCount - 1)) / barCount);
        const centerX = width / 2;

        ctx.fillStyle = grad;
        for (let i = 0; i < half; i++) {
            const v = smoothed[Math.min(barCount - 1, i * 2)];
            if (v <= 0.01) continue;
            const barH = Math.max(2, v * (height - 6));
            const y = height - 3 - barH;
            const offset = i * (barW + gap) + gap / 2;

            // Vẽ đối xứng trái/phải từ giữa ra
            ctx.beginPath();
            ctx.roundRect(centerX + offset, y, barW, barH, barW / 2);
            ctx.roundRect(centerX - offset - barW, y, barW, barH, barW / 2);
            ctx.fill();
        }
    };

    const drawHalo = (grad: CanvasGradient) => {
        const cx = width / 2;
        const cy = height * 0.24;
        const innerR = Math.min(width, height) * 0.26;
        const maxLen = Math.min(width, height) * 0.16;

        ctx.strokeStyle = grad;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";

        for (let i = 0; i < barCount; i++) {
            const v = smoothed[i];
            if (v <= 0.015) continue;
            const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
            const len = 3 + v * maxLen;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(angle) * innerR, cy + Math.sin(angle) * innerR);
            ctx.lineTo(
                cx + Math.cos(angle) * (innerR + len),
                cy + Math.sin(angle) * (innerR + len)
            );
            ctx.stroke();
        }
    };

    const render = () => {
        rafId = 0;
        if (destroyed) return;

        let maxEnergy = 0;
        for (let i = 0; i < barCount; i++) {
            const t = targets[i];
            const c = smoothed[i];
            // Lên nhanh (0.42), xuống êm (0.14) cho mượt mắt
            const k = t > c ? 0.42 : 0.14;
            const next = c + (t - c) * k;
            smoothed[i] = next < 0.004 ? 0 : next;
            // Tự tụt về 0 nếu nguồn tạm ngừng bắn dữ liệu
            targets[i] *= 0.88;
            if (smoothed[i] > maxEnergy) maxEnergy = smoothed[i];
        }

        ctx.clearRect(0, 0, width, height);
        if (maxEnergy > 0.004) {
            const grad = ctx.createLinearGradient(0, height, width, 0);
            grad.addColorStop(0, colorStart);
            grad.addColorStop(1, colorEnd);
            if (mode === "halo") drawHalo(grad);
            else drawBars(grad);
            rafId = window.requestAnimationFrame(render);
        }
    };

    const wake = () => {
        if (!rafId && !destroyed) {
            rafId = window.requestAnimationFrame(render);
        }
    };

    return {
        setBands(bands) {
            const n = bands.length;
            if (n === 0) return;
            for (let i = 0; i < barCount; i++) {
                const idx = Math.min(n - 1, Math.floor((i / barCount) * n));
                const val = Number(bands[idx]);
                targets[i] = Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 0;
            }
            wake();
        },
        attachAudioElement(audio) {
            const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            const audioCtx = activeAudioCtx ?? new AudioCtx();
            activeAudioCtx = audioCtx;

            let source = mediaSourceCache.get(audio);
            if (!source) {
                source = audioCtx.createMediaElementSource(audio);
                mediaSourceCache.set(audio, source);
            }

            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 256; // 128 bin — cực nhẹ cho visualizer 24 cột
            analyser.smoothingTimeConstant = 0.78;
            const rawBins = new Uint8Array(analyser.frequencyBinCount);
            const mapped = new Float32Array(barCount);

            source.connect(analyser);
            analyser.connect(audioCtx.destination);

            let stopped = false;
            const pump = () => {
                if (stopped || destroyed) return;
                if (!audio.paused && !audio.ended) {
                    analyser.getByteFrequencyData(rawBins);
                    // Lấy ~68% dải tần thấp-trung (tập trung giọng nói + nhịp nhạc)
                    const usable = Math.max(barCount, Math.floor(rawBins.length * 0.68));
                    for (let i = 0; i < barCount; i++) {
                        const start = Math.floor((i / barCount) * usable);
                        const end = Math.max(start + 1, Math.floor(((i + 1) / barCount) * usable));
                        let sum = 0;
                        for (let j = start; j < end; j++) sum += rawBins[j];
                        mapped[i] = sum / ((end - start) * 255);
                    }
                    for (let i = 0; i < barCount; i++) targets[i] = mapped[i];
                    wake();
                }
                analyserRaf = window.requestAnimationFrame(pump);
            };

            const onPlay = () => {
                if (audioCtx.state === "suspended") void audioCtx.resume();
                if (!analyserRaf) pump();
            };
            audio.addEventListener("play", onPlay);
            if (!audio.paused) onPlay();

            return () => {
                stopped = true;
                audio.removeEventListener("play", onPlay);
                if (analyserRaf) {
                    window.cancelAnimationFrame(analyserRaf);
                    analyserRaf = 0;
                }
                try {
                    source?.disconnect(analyser);
                    analyser.disconnect();
                    source?.connect(audioCtx.destination);
                } catch {
                    // Bỏ qua nếu audio graph đã tháo
                }
            };
        },
        setMode(next) {
            mode = next;
            wake();
        },
        setColors(start, end) {
            colorStart = start;
            colorEnd = end;
            wake();
        },
        destroy() {
            destroyed = true;
            ro.disconnect();
            if (rafId) window.cancelAnimationFrame(rafId);
            if (analyserRaf) window.cancelAnimationFrame(analyserRaf);
            if (activeAudioCtx) void activeAudioCtx.close();
        },
    };
}