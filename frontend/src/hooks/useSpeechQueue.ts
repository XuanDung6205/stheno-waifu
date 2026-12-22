import { useCallback, useEffect, useRef, useState } from "react";

interface QueueItem {
    text: string;
    durationMs?: number;
}

interface UseSpeechQueueOptions {
    /** Số ký tự tối đa trên mỗi bong bóng (~2-3 dòng ở khung 500px) */
    maxChars?: number;
    /** Thời gian giữ bong bóng sau khi AI nói xong câu cuối (ms) */
    hideDelayMs?: number;
    /** Callback để đồng bộ khẩu hình / naturalMotion */
    onSpeakingChange?: (speaking: boolean) => void;
}

const ABBREVIATIONS = new Set([
    "tp.",
    "ts.",
    "ths.",
    "gs.",
    "pgs.",
    "bs.",
    "ks.",
    "mr.",
    "mrs.",
    "ms.",
    "dr.",
    "vd.",
    "st.",
]);

const clamp = (v: number, min: number, max: number) =>
    Math.max(min, Math.min(max, v));

function estimateDurationMs(text: string): number {
    // ~15 ký tự/giây + 400ms nghỉ nhịp; kẹp 1.2s..6.2s cho tự nhiên
    return clamp(text.length * 65 + 400, 1200, 6200);
}

function splitSentenceIntoClauses(sentence: string, maxChars: number): string[] {
    if (sentence.length <= maxChars) return [sentence];

    const rawParts = sentence.split(/(?<=[,;:–—])\s+/).filter(Boolean);
    const chunks: string[] = [];
    let current = "";

    const pushWordWrapped = (segment: string) => {
        const words = segment.split(/\s+/).filter(Boolean);
        let line = "";
        for (const word of words) {
            if (!line) {
                line = word;
            } else if (line.length + 1 + word.length <= maxChars) {
                line += ` ${word}`;
            } else {
                chunks.push(line);
                line = word;
            }
        }
        if (line) chunks.push(line);
    };

    for (const part of rawParts) {
        if (part.length > maxChars) {
            if (current) {
                chunks.push(current);
                current = "";
            }
            pushWordWrapped(part);
            continue;
        }

        if (!current) {
            current = part;
        } else if (current.length + 1 + part.length <= maxChars) {
            current += ` ${part}`;
        } else {
            chunks.push(current);
            current = part;
        }
    }

    if (current) chunks.push(current);
    return chunks;
}

export function splitIntoSpeechChunks(text: string, maxChars = 90): string[] {
    const lines = text
        .split(/\r?\n+/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean);

    const result: string[] = [];

    for (const line of lines) {
        const roughSentences = line
            .split(/(?<=[.!?…]+["'”’)\]]*)\s+/)
            .filter(Boolean);

        // Ghép lại nếu cắt nhầm ngay sau từ viết tắt (vd: "TP. HCM")
        const merged: string[] = [];
        for (const seg of roughSentences) {
            const prev = merged[merged.length - 1];
            if (prev) {
                const lastWord = prev.split(/\s+/).pop()?.toLowerCase() ?? "";
                if (ABBREVIATIONS.has(lastWord)) {
                    merged[merged.length - 1] = `${prev} ${seg}`;
                    continue;
                }
            }
            merged.push(seg);
        }

        for (const sentence of merged) {
            result.push(...splitSentenceIntoClauses(sentence, maxChars));
        }
    }

    return result;
}

export function useSpeechQueue({
    maxChars = 90,
    hideDelayMs = 3000,
    onSpeakingChange,
}: UseSpeechQueueOptions = {}) {
    const [text, setText] = useState("");
    const [visible, setVisible] = useState(false);
    const [isSpeaking, setIsSpeaking] = useState(false);
    const [chunkKey, setChunkKey] = useState(0);

    const queueRef = useRef<QueueItem[]>([]);
    const stepTimerRef = useRef<number | null>(null);
    const hideTimerRef = useRef<number | null>(null);
    const speakingRef = useRef(false);
    const onSpeakingChangeRef = useRef(onSpeakingChange);
    onSpeakingChangeRef.current = onSpeakingChange;

    const setSpeakingState = useCallback((next: boolean) => {
        if (speakingRef.current === next) return;
        speakingRef.current = next;
        setIsSpeaking(next);
        onSpeakingChangeRef.current?.(next);
    }, []);

    const clearStepTimer = useCallback(() => {
        if (stepTimerRef.current !== null) {
            window.clearTimeout(stepTimerRef.current);
            stepTimerRef.current = null;
        }
    }, []);

    const clearHideTimer = useCallback(() => {
        if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        }
    }, []);

    const scheduleHide = useCallback(() => {
        clearHideTimer();
        hideTimerRef.current = window.setTimeout(() => {
            hideTimerRef.current = null;
            setVisible(false);
        }, hideDelayMs);
    }, [clearHideTimer, hideDelayMs]);

    const playNext = useCallback(() => {
        const next = queueRef.current.shift();
        if (!next) {
            setSpeakingState(false);
            scheduleHide();
            return;
        }

        clearHideTimer();
        setText(next.text);
        setChunkKey((k) => k + 1);
        setVisible(true);
        setSpeakingState(true);

        const duration = next.durationMs ?? estimateDurationMs(next.text);
        stepTimerRef.current = window.setTimeout(() => {
            stepTimerRef.current = null;
            playNext();
        }, duration);
    }, [clearHideTimer, scheduleHide, setSpeakingState]);

    /** Chế độ tự chạy queue (dùng để test hoặc khi backend gửi cả đoạn text) */
    const say = useCallback(
        (fullText: string) => {
            const chunks = splitIntoSpeechChunks(fullText, maxChars);
            if (chunks.length === 0) return;

            queueRef.current.push(...chunks.map((c) => ({ text: c })));
            clearHideTimer();

            if (stepTimerRef.current === null) {
                playNext();
            }
        },
        [clearHideTimer, maxChars, playNext]
    );

    /** Chế độ đồng bộ audio TTS: backend báo câu nào đang phát thì hiện câu đó */
    const showChunk = useCallback(
        (chunkText: string) => {
            const cleaned = chunkText.trim();
            if (!cleaned) return;

            clearStepTimer();
            clearHideTimer();
            queueRef.current = [];
            setText(cleaned);
            setChunkKey((k) => k + 1);
            setVisible(true);
            setSpeakingState(true);
        },
        [clearHideTimer, clearStepTimer, setSpeakingState]
    );

    /** Gọi khi audio TTS của câu cuối cùng phát xong -> bắt đầu đếm ngược ẩn */
    const finishSpeaking = useCallback(() => {
        clearStepTimer();
        queueRef.current = [];
        setSpeakingState(false);
        scheduleHide();
    }, [clearStepTimer, scheduleHide, setSpeakingState]);

    /** Ngắt lời (barge-in): xóa queue và ẩn bong bóng ngay */
    const interrupt = useCallback(() => {
        clearStepTimer();
        clearHideTimer();
        queueRef.current = [];
        setSpeakingState(false);
        setVisible(false);
    }, [clearHideTimer, clearStepTimer, setSpeakingState]);

    useEffect(() => {
        return () => {
            clearStepTimer();
            clearHideTimer();
        };
    }, [clearHideTimer, clearStepTimer]);

    return {
        text,
        visible,
        isSpeaking,
        chunkKey,
        say,
        showChunk,
        finishSpeaking,
        interrupt,
    };
}