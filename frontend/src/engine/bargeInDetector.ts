export interface BargeInDetectorOptions {
    /** Ngưỡng RMS khi Stheno đang im lặng */
    idleThreshold?: number;
    /** Ngưỡng RMS cao hơn khi Stheno đang nói (chống dội tiếng từ loa) */
    speakingThreshold?: number;
    /** Thời gian giữ giọng liên tục (ms) trước khi kích hoạt ngắt lời */
    holdMs?: number;
    /** Trả về true nếu Stheno đang phát audio */
    isAssistantSpeaking: () => boolean;
    /** Kích hoạt khi user cất tiếng ngắt lời Stheno */
    onBargeIn: () => void;
    getAudioConstraints?: () => Promise<MediaTrackConstraints>;
    /** Tùy chọn: báo khi user bắt đầu/ngừng nói lúc Stheno đang im lặng */
    onUserSpeechState?: (speaking: boolean) => void;
}

export interface BargeInDetectorHandle {
    start: () => Promise<void>;
    stop: () => void;
    getStream: () => MediaStream | null;
}

export function createBargeInDetector(
    options: BargeInDetectorOptions
): BargeInDetectorHandle {
    const idleThreshold = options.idleThreshold ?? 0.028;
    const speakingThreshold = options.speakingThreshold ?? 0.035;
    const holdMs = options.holdMs ?? 180;
    const graceMs = 90; // chịu được hụt ngắn giữa các âm tiết

    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let data: Float32Array<ArrayBuffer> | null = null;
    let timerId: number | null = null;
    let starting = false;
    let startGeneration = 0;

    let speechAccumMs = 0;
    let silenceAccumMs = 0;
    let lastTickAt = 0;
    let userSpeaking = false;
    let bargeInCooldownUntil = 0;

    // debug tạm
    let lastLogAt = 0;
    let peakRms = 0;

    const stop = () => {
        startGeneration += 1;
        starting = false;
        if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
        }
        if (stream) {
            stream.getTracks().forEach((t) => t.stop());
            stream = null;
        }
        if (audioCtx) {
            void audioCtx.close();
            audioCtx = null;
        }
        analyser = null;
        data = null;
        speechAccumMs = 0;
        silenceAccumMs = 0;
        peakRms = 0;
        userSpeaking = false;
        bargeInCooldownUntil = 0;
    };

    const start = async () => {
        if (stream || starting) return;
        starting = true;
        const generation = startGeneration;
        let context: AudioContext | null = null;
        let acquiredStream: MediaStream | null = null;

        try {
            const AudioCtx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext })
                    .webkitAudioContext;
            context = new AudioCtx();
            audioCtx = context;
            if (context.state === "suspended") {
                void context.resume().catch((err) => {
                    console.warn("[BargeIn] resume lỗi:", err);
                });
            }

            const audio = options.getAudioConstraints
                ? await options.getAudioConstraints()
                : {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                };
            acquiredStream = await navigator.mediaDevices.getUserMedia({
                audio,
                video: false,
            });

            if (generation !== startGeneration) {
                acquiredStream.getTracks().forEach((track) => track.stop());
                void context.close();
                return;
            }

            stream = acquiredStream;
            acquiredStream = null;

            const track = stream.getAudioTracks()[0];
            console.log("[BargeIn] started", {
                state: context.state,
                sampleRate: context.sampleRate,
                label: track?.label,
                muted: track?.muted,
                enabled: track?.enabled,
                speakingThreshold,
                holdMs,
            });

            const source = context.createMediaStreamSource(stream);
            analyser = context.createAnalyser();
            analyser.fftSize = 2048; // ~42.7ms ở 48kHz, phủ trọn nhịp 30ms
            source.connect(analyser);
            data = new Float32Array(analyser.fftSize);

            lastTickAt = performance.now();
            lastLogAt = lastTickAt;

            timerId = window.setInterval(() => {
                if (!analyser || !data || !audioCtx) return;

                const now = performance.now();
                const dt = Math.min(Math.max(now - lastTickAt, 0), 100);
                lastTickAt = now;

                analyser.getFloatTimeDomainData(data);
                let sumSq = 0;
                for (let i = 0; i < data.length; i++) {
                    const v = data[i];
                    sumSq += v * v;
                }
                const rms = Math.sqrt(sumSq / data.length);
                if (rms > peakRms) peakRms = rms;

                const assistantTalking = options.isAssistantSpeaking();
                const threshold = assistantTalking ? speakingThreshold : idleThreshold;

                if (now - lastLogAt >= 300) {
                    console.log(
                        `[BargeIn] state=${audioCtx.state} talk=${assistantTalking} peak=${peakRms.toFixed(4)} thr=${threshold} speechMs=${Math.round(speechAccumMs)}`
                    );
                    if (audioCtx.state === "suspended") {
                        void audioCtx.resume().catch(() => { });
                    }
                    peakRms = 0;
                    lastLogAt = now;
                }

                if (rms >= threshold) {
                    speechAccumMs += dt;
                    silenceAccumMs = 0;
                    if (speechAccumMs >= holdMs) {
                        if (!userSpeaking) {
                            userSpeaking = true;
                            options.onUserSpeechState?.(true);
                        }
                        if (assistantTalking && now >= bargeInCooldownUntil) {
                            bargeInCooldownUntil = now + 700;
                            console.log("[BargeIn] TRIGGER!", { peak: rms.toFixed(4), threshold });
                            options.onBargeIn();
                        }
                    }
                } else {
                    silenceAccumMs += dt;
                    if (silenceAccumMs >= graceMs) {
                        speechAccumMs = 0;
                        if (userSpeaking) {
                            userSpeaking = false;
                            options.onUserSpeechState?.(false);
                        }
                    }
                }
            }, 30);
        } catch (error) {
            acquiredStream?.getTracks().forEach((track) => track.stop());
            if (generation !== startGeneration) {
                if (context && context.state !== "closed") void context.close();
                return;
            }
            stream?.getTracks().forEach((track) => track.stop());
            stream = null;
            analyser = null;
            data = null;
            if (audioCtx === context) audioCtx = null;
            if (context && context.state !== "closed") void context.close();
            throw error;
        } finally {
            if (generation === startGeneration) starting = false;
        }
    };

    return {
        start,
        stop,
        getStream: () => stream,
    };
}