export interface TTSQueueItem {
    turnId: number;
    text: string;
    audioBase64: string;
}

export interface TTSLipSyncPlayerOptions {
    noiseGate?: number;
    gain?: number;
    attack?: number;
    release?: number;
    onMouthFrame?: (value: number | null) => void;
    onBandsFrame?: (bands: Float32Array) => void;
    onChunkStart?: (text: string) => void;
    onQueueEmpty?: () => void;
}

export class TTSLipSyncPlayer {
    private readonly noiseGate: number;
    private readonly gain: number;
    private readonly attack: number;
    private readonly release: number;
    private readonly onMouthFrame?: (value: number | null) => void;
    private readonly onBandsFrame?: (bands: Float32Array) => void;
    private readonly onChunkStart?: (text: string) => void;
    private readonly onQueueEmpty?: () => void;

    private ctx: AudioContext | null = null;
    private analyser: AnalyserNode | null = null;
    private timeData: Float32Array<ArrayBuffer> | null = null;
    private freqData: Uint8Array<ArrayBuffer> | null = null;
    private readonly bands = new Float32Array(24);

    private queue: TTSQueueItem[] = [];
    private currentSource: AudioBufferSourceNode | null = null;
    private playing = false;
    private starting = false;
    private mouthOpen = 0;
    private rafId = 0;
    private epoch = 0;

    constructor(options: TTSLipSyncPlayerOptions = {}) {
        this.noiseGate = options.noiseGate ?? 0.018;
        this.gain = options.gain ?? 4.8;
        this.attack = options.attack ?? 0.58;
        this.release = options.release ?? 0.24;
        this.onMouthFrame = options.onMouthFrame;
        this.onBandsFrame = options.onBandsFrame;
        this.onChunkStart = options.onChunkStart;
        this.onQueueEmpty = options.onQueueEmpty;
    }

    get isPlaying(): boolean {
        return this.playing || this.queue.length > 0;
    }

    async unlock(): Promise<void> {
        await this.ensureAudioContext();
        if (!this.playing && this.queue.length > 0) {
            void this.playNext();
        }
    }

    private async ensureAudioContext(): Promise<void> {
        if (!this.ctx) {
            const AudioCtx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext })
                    .webkitAudioContext;
            this.ctx = new AudioCtx();
            this.analyser = this.ctx.createAnalyser();
            this.analyser.fftSize = 512;
            this.analyser.smoothingTimeConstant = 0.25;
            this.analyser.connect(this.ctx.destination);
            this.timeData = new Float32Array(this.analyser.fftSize);
            this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
        }
        if (this.ctx.state === "suspended") {
            await this.ctx.resume();
        }
    }

    enqueue(item: TTSQueueItem): void {
        this.queue.push(item);
        if (!this.playing) {
            void this.playNext();
        }
    }

    /** Ngắt tiếng ngay lập tức (< 5ms) và trả miệng về trạng thái nghỉ */
    stop(): void {
        this.epoch += 1;
        this.queue = [];
        this.playing = false;
        this.mouthOpen = 0;

        if (this.rafId) {
            window.cancelAnimationFrame(this.rafId);
            this.rafId = 0;
        }

        if (this.currentSource) {
            try {
                this.currentSource.onended = null;
                this.currentSource.stop();
            } catch {
                // Bỏ qua nếu source đã kết thúc
            }
            this.currentSource = null;
        }

        this.onMouthFrame?.(null);
    }

    private startMeterLoop(): void {
        if (this.rafId) return;

        const tick = () => {
            this.rafId = 0;
            if (!this.playing || !this.analyser || !this.timeData || !this.freqData) {
                return;
            }

            // 1) Tính biên độ RMS cho khẩu hình miệng
            this.analyser.getFloatTimeDomainData(this.timeData);
            let sumSq = 0;
            for (let i = 0; i < this.timeData.length; i++) {
                const v = this.timeData[i];
                sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / this.timeData.length);
            const target =
                rms < this.noiseGate
                    ? 0
                    : Math.min(1, (rms - this.noiseGate) * this.gain);

            const alpha = target > this.mouthOpen ? this.attack : this.release;
            this.mouthOpen += (target - this.mouthOpen) * alpha;
            this.onMouthFrame?.(this.mouthOpen);

            // 2) Đẩy 24 cột sóng cho audioVisualizer
            if (this.onBandsFrame) {
                this.analyser.getByteFrequencyData(this.freqData);
                const usable = Math.max(24, Math.floor(this.freqData.length * 0.68));
                for (let i = 0; i < 24; i++) {
                    const start = Math.floor((i / 24) * usable);
                    const end = Math.max(start + 1, Math.floor(((i + 1) / 24) * usable));
                    let sum = 0;
                    for (let j = start; j < end; j++) sum += this.freqData[j];
                    this.bands[i] = sum / ((end - start) * 255);
                }
                this.onBandsFrame(this.bands);
            }

            this.rafId = window.requestAnimationFrame(tick);
        };

        this.rafId = window.requestAnimationFrame(tick);
    }

    private async playNext(): Promise<void> {
        if (this.starting) return;

        if (this.queue.length === 0) {
            this.playing = false;
            this.currentSource = null;
            this.mouthOpen = 0;

            if (this.rafId) {
                window.cancelAnimationFrame(this.rafId);
                this.rafId = 0;
            }
            this.onMouthFrame?.(null);
            this.onQueueEmpty?.();
            return;
        }

        this.starting = true;
        const myEpoch = this.epoch;
        let dequeuedItem = false;

        try {
            await this.ensureAudioContext();
            if (
                myEpoch !== this.epoch ||
                !this.ctx ||
                !this.analyser
            ) {
                return;
            }

            const nextItem = this.queue.shift();
            if (!nextItem) return;
            dequeuedItem = true;
            this.playing = true;

            const binary = atob(nextItem.audioBase64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }

            const audioBuffer = await this.ctx.decodeAudioData(bytes.buffer.slice(0));
            if (myEpoch !== this.epoch || !this.ctx || !this.analyser) return;

            const source = this.ctx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(this.analyser);
            this.currentSource = source;

            // Hiện bong bóng thoại khớp đúng thời điểm câu này cất tiếng
            this.onChunkStart?.(nextItem.text);
            this.startMeterLoop();

            source.onended = () => {
                if (myEpoch !== this.epoch) return;
                void this.playNext();
            };
            source.start();
        } catch (err) {
            console.error("[Stheno] Lỗi decode WAV:", err);
            if (myEpoch === this.epoch) this.playing = false;
        } finally {
            this.starting = false;
            if (
                myEpoch !== this.epoch &&
                this.queue.length > 0 &&
                this.ctx?.state === "running"
            ) {
                void this.playNext();
            }
        }

        if (dequeuedItem && !this.playing) {
            void this.playNext();
        }
    }

    async dispose(): Promise<void> {
        this.stop();
        if (this.ctx) {
            await this.ctx.close();
            this.ctx = null;
            this.analyser = null;
            this.timeData = null;
            this.freqData = null;
        }
    }
}