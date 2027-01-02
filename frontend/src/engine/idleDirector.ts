export type IdleActionName =
    | "curious"
    | "hum"
    | "yawn"
    | "sigh"
    | "stretch"
    | "sneeze"
    | "shy"
    | "drowse"
    | "nap"
    | "taskbar_hide";

export type IdleVfxEvent =
    | { type: "curious"; side: -1 | 1 }
    | { type: "note"; side: -1 | 1 }
    | { type: "sigh" }
    | { type: "sparkle"; side: -1 | 1 }
    | { type: "exclaim"; side: -1 | 1 }
    | { type: "shyHeart"; side: -1 | 1 }
    | { type: "zzz"; active: boolean }
    | { type: "taskbarHide" };

export interface IdlePose {
    /** Độ trộn tổng (0 = không diễn, 1 = đang diễn hết biên độ) */
    blend: number;
    angleX: number;
    angleY: number;
    angleZ: number;
    bodyX: number;
    bodyY: number;
    bodyZ: number;
    bodyRollDeg: number;
    slumpY: number;
    squashOffset: number;
    eyeBallX: number;
    eyeBallY: number;
    browLY: number;
    browRY: number;
    browAngle: number;
    eyeOpen: number;
    eyeOpenMix: number;
    eyeSmile: number;
    mouthOpenY: number;
    mouthOpenMix: number;
    mouthForm: number;
    mouthFormMix: number;
    blush: number;
    wideEyes: number;
    breathTarget: number;
    breathMix: number;
    /** Mức độ giảm bám mắt con trỏ để động tác không bị kéo ngược */
    gazeSuppress: number;
    /** Xung vật lý 1 nhịp (âm = nảy lên, dùng cho hắt xì / giật mình gật gù) */
    hopImpulse: number;
    /** Xung squash/stretch 1 nhịp */
    squashImpulse: number;
    /** Yêu cầu chớp mắt kép 1 nhịp */
    wantsDoubleBlink: boolean;
}

export interface IdleDirectorOptions {
    /** Thời gian không tương tác để gật gù -> ngủ ban ngày (ms) - mặc định 6 phút */
    napAfterDayMs?: number;
    /** Thời gian không tương tác để gật gù -> ngủ ban đêm 23h-5h (ms) - mặc định 3 phút */
    napAfterNightMs?: number;
    onVfx?: (event: IdleVfxEvent) => void;
    /** Chỉ cho phép chọn taskbar_hide khi cửa sổ không bị khóa / rảnh */
    canTaskbarHide?: () => boolean;
}

export interface IdleDirectorState {
    current: IdleActionName | null;
    idleForSec: number;
    nextInSec: number;
}

export interface IdleDirectorHandle {
    update: (dt: number, canRun: boolean, idleEnabled: boolean) => IdlePose;
    /** Gọi khi có tương tác thật với Stheno (trả về true nếu vừa đánh thức từ drowse/nap) */
    notifyInteraction: () => boolean;
    /** Ghi nhớ lúc vừa kết thúc 1 đợt xoa đầu để tăng tỷ lệ shy */
    noteHeadpatEnded: () => void;
    /** Ghi nhớ lúc vừa hết dỗi để ưu tiên sigh / shy */
    notePoutEnded: () => void;
    /** Ép chạy 1 hoạt ảnh ngay để test */
    trigger: (action: IdleActionName, durationSec?: number) => void;
    /** Ngắt hoạt ảnh hiện tại (trả về true nếu vừa thoát nap/drowse) */
    cancel: () => boolean;
    getState: () => IdleDirectorState;
    destroy: () => void;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const randRange = (min: number, max: number) => min + Math.random() * (max - min);
const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
    return t * t * (3 - 2 * t);
};

const ZERO_POSE: IdlePose = {
    blend: 0,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    bodyRollDeg: 0,
    slumpY: 0,
    squashOffset: 0,
    eyeBallX: 0,
    eyeBallY: 0,
    browLY: 0,
    browRY: 0,
    browAngle: 0,
    eyeOpen: 1,
    eyeOpenMix: 0,
    eyeSmile: 0,
    mouthOpenY: 0,
    mouthOpenMix: 0,
    mouthForm: 0,
    mouthFormMix: 0,
    blush: 0,
    wideEyes: 0,
    breathTarget: 0.5,
    breathMix: 0,
    gazeSuppress: 0,
    hopImpulse: 0,
    squashImpulse: 0,
    wantsDoubleBlink: false,
};

type FidgetAction = Exclude<IdleActionName, "nap" | "drowse">;

const COOLDOWNS_MS: Record<FidgetAction, number> = {
    curious: 22_000,
    hum: 34_000,
    sigh: 38_000,
    yawn: 50_000,
    stretch: 45_000,
    sneeze: 110_000,
    shy: 30_000,
    taskbar_hide: 160_000,
};

function isLateNight(): boolean {
    const h = new Date().getHours();
    return h >= 23 || h < 5;
}

function nextCooldownDelaySec(): number {
    // 15% cơ hội chèn khoảng lặng dài hơn để đỡ cảm giác lặp máy móc
    if (Math.random() < 0.15) return randRange(20, 32);
    return randRange(8, 16);
}

function defaultDurationSec(action: IdleActionName): number {
    switch (action) {
        case "curious":
            return randRange(3.2, 4.1);
        case "hum":
            return randRange(4.4, 5.4);
        case "yawn":
            return randRange(3.6, 4.2);
        case "sigh":
            return randRange(3.2, 3.8);
        case "stretch":
            return randRange(3.8, 4.5);
        case "sneeze":
            return randRange(3.2, 3.6);
        case "shy":
            return randRange(3.4, 4.2);
        case "drowse":
            return randRange(6.4, 7.4);
        case "nap":
            return Infinity;
        case "taskbar_hide":
            return 0;
    }
}

export function createIdleDirector(options: IdleDirectorOptions = {}): IdleDirectorHandle {
    const napAfterDayMs = options.napAfterDayMs ?? 6 * 60 * 1000;
    const napAfterNightMs = options.napAfterNightMs ?? 3 * 60 * 1000;
    const onVfx = options.onVfx;
    const canTaskbarHide = options.canTaskbarHide ?? (() => false);
    const launchedAt = performance.now();

    let current: IdleActionName | null = null;
    let actionTime = 0;
    let actionDuration = 0;
    let actionSide: -1 | 1 = 1;
    let forceRun = false;
    let chainNapAfterDrowse = false;
    let napStartedFromDrowse = false;

    // Chạy nhịp đầu sớm (6–9s) để dễ cảm nhận khi mới mở app
    let nextTimerSec = randRange(6, 9);
    let lastInteractionAt = performance.now();
    let lastHeadpatEndedAt = -Infinity;
    let lastPoutEndedAt = -Infinity;

    const lastPlayedAt: Record<FidgetAction, number> = {
        curious: -Infinity,
        hum: -Infinity,
        sigh: -Infinity,
        yawn: -Infinity,
        stretch: -Infinity,
        sneeze: -Infinity,
        shy: -Infinity,
        taskbar_hide: -Infinity,
    };
    let recentHistory: FidgetAction[] = [];

    // Cờ bắn VFX / xung vật lý đúng 1 lần theo mốc tiến độ
    let zzzEmitted = false;
    let curiousEmitted = false;
    let sighEmitted = false;
    let blinkEmitted = false;
    let sneezeSnapEmitted = false;
    let sneezeShakeEmitted = false;
    let shyHeartEmitted = false;
    let sparkleStep = 0;
    let noteStep = 0;
    let drowseJolt1Emitted = false;
    let drowseJolt2Emitted = false;

    const stopZzzIfNeeded = () => {
        if (zzzEmitted) {
            zzzEmitted = false;
            onVfx?.({ type: "zzz", active: false });
        }
    };

    const resetFlags = () => {
        sneezeShakeEmitted = false;
        curiousEmitted = false;
        sighEmitted = false;
        blinkEmitted = false;
        sneezeSnapEmitted = false;
        shyHeartEmitted = false;
        sparkleStep = 0;
        noteStep = 0;
        drowseJolt1Emitted = false;
        drowseJolt2Emitted = false;
    };

    const startAction = (
        action: IdleActionName,
        customDurationSec?: number,
        isForced = false,
        fromDrowse = false,
        keepSide?: -1 | 1
    ) => {
        stopZzzIfNeeded();
        resetFlags();
        if (action === "taskbar_hide") {
            lastPlayedAt.taskbar_hide = performance.now();
            recentHistory = [action, ...recentHistory.filter((a) => a !== action)].slice(0, 2);
            current = null;
            actionTime = 0;
            actionDuration = 0;
            forceRun = false;
            chainNapAfterDrowse = false;
            napStartedFromDrowse = false;
            nextTimerSec = nextCooldownDelaySec();
            onVfx?.({ type: "taskbarHide" });
            return;
        }

        current = action;
        actionTime = 0;
        actionDuration =
            action === "nap"
                ? Infinity
                : Math.max(1.2, customDurationSec ?? defaultDurationSec(action));
        actionSide = keepSide ?? (Math.random() < 0.5 ? -1 : 1);
        forceRun = isForced;
        chainNapAfterDrowse = action === "drowse";
        napStartedFromDrowse = action === "nap" && fromDrowse;

        if (action !== "nap" && action !== "drowse") {
            lastPlayedAt[action] = performance.now();
            recentHistory = [action, ...recentHistory.filter((a) => a !== action)].slice(0, 2);
        }
    };

    const finishCurrent = () => {
        const wasDrowse = current === "drowse";
        const shouldChain = wasDrowse && chainNapAfterDrowse;
        const wasForced = forceRun;
        const preservedSide = actionSide;

        stopZzzIfNeeded();
        current = null;
        actionTime = 0;
        actionDuration = 0;
        forceRun = false;
        chainNapAfterDrowse = false;
        napStartedFromDrowse = false;

        if (shouldChain) {
            startAction("nap", undefined, wasForced, true, preservedSide);
            return;
        }

        nextTimerSec = nextCooldownDelaySec();
    };

    const pickNextFidget = (): FidgetAction => {
        const now = performance.now();
        const idleMs = now - lastInteractionAt;
        const night = isLateNight();
        const justEndedPat = now - lastHeadpatEndedAt < 35_000;
        const justEndedPout = now - lastPoutEndedAt < 35_000;

        const weights: Record<FidgetAction, number> = {
            curious: 3.8,
            hum: night ? 0.8 : 2.7,
            stretch: night ? 1.8 : 2.6,
            sigh: justEndedPout ? 5.0 : idleMs > 90_000 ? 3.0 : 1.9,
            yawn: night ? 4.4 : idleMs > 120_000 ? 3.1 : 1.7,
            sneeze: 0.7, // hiếm cho bất ngờ
            shy: justEndedPat ? 7.2 : justEndedPout ? 5.4 : 0.75,
            taskbar_hide: justEndedPat || justEndedPout ? 0 : night ? 0.8 : 1.15,
        };

        const all: FidgetAction[] = [
            "curious",
            "hum",
            "stretch",
            "sigh",
            "yawn",
            "sneeze",
            "shy",
            "taskbar_hide",
        ];

        const isOffCooldown = (a: FidgetAction) => {
            if (a === "taskbar_hide") {
                if (
                    !canTaskbarHide() ||
                    now - launchedAt < 45_000 ||
                    idleMs < 25_000 ||
                    justEndedPat ||
                    justEndedPout
                ) {
                    return false;
                }
            }
            if (a === "shy" && (justEndedPat || justEndedPout)) {
                return now - lastPlayedAt[a] >= 14_000;
            }
            return now - lastPlayedAt[a] >= COOLDOWNS_MS[a];
        };

        const fallbackAll = all.filter((a) => a !== "taskbar_hide");
        let pool = all.filter((a) => isOffCooldown(a) && !recentHistory.includes(a));
        if (pool.length === 0) {
            pool = all.filter((a) => isOffCooldown(a) && !recentHistory.slice(0, 1).includes(a));
        }
        if (pool.length === 0) {
            pool = fallbackAll.filter((a) => !recentHistory.slice(0, 1).includes(a));
        }
        if (pool.length === 0) {
            pool = fallbackAll;
        }

        const totalWeight = pool.reduce((sum, a) => sum + weights[a], 0);
        let r = Math.random() * totalWeight;
        for (const a of pool) {
            r -= weights[a];
            if (r <= 0) return a;
        }
        return pool[pool.length - 1];
    };

    const cancel = (): boolean => {
        const wasSleepy = current === "nap" || current === "drowse";
        chainNapAfterDrowse = false;
        if (current !== null) {
            finishCurrent();
        }
        return wasSleepy;
    };

    return {
        notifyInteraction(): boolean {
            lastInteractionAt = performance.now();
            const wasSleepy = cancel();
            if (!wasSleepy && nextTimerSec < 8) {
                nextTimerSec = nextCooldownDelaySec();
            }
            return wasSleepy;
        },

        noteHeadpatEnded() {
            lastHeadpatEndedAt = performance.now();
            // Kéo lượt fidget kế gần hơn để dễ cảm nhận biểu cảm ngại ngùng
            if (current === null) {
                nextTimerSec = Math.min(nextTimerSec, randRange(5.5, 9.5));
            }
        },

        notePoutEnded() {
            lastPoutEndedAt = performance.now();
            if (current === null) {
                nextTimerSec = Math.min(nextTimerSec, randRange(5.5, 9.5));
            }
        },

        trigger(action: IdleActionName, durationSec?: number) {
            startAction(action, durationSec, true);
        },

        cancel,

        getState(): IdleDirectorState {
            return {
                current,
                idleForSec: Math.round((performance.now() - lastInteractionAt) / 1000),
                nextInSec: current === null ? Math.max(0, Math.round(nextTimerSec)) : 0,
            };
        },

        update(dt: number, canRun: boolean, idleEnabled: boolean): IdlePose {
            if (!canRun || (!idleEnabled && !forceRun)) {
                if (current !== null) {
                    chainNapAfterDrowse = false;
                    finishCurrent();
                }
                return ZERO_POSE;
            }

            const now = performance.now();
            if (current === null) {
                if (!idleEnabled) return ZERO_POSE;
                const napThreshold = isLateNight() ? napAfterNightMs : napAfterDayMs;
                if (now - lastInteractionAt >= napThreshold) {
                    startAction("drowse");
                } else {
                    nextTimerSec -= dt;
                    if (nextTimerSec <= 0) {
                        startAction(pickNextFidget());
                    }
                    return ZERO_POSE;
                }
            }

            actionTime += dt;
            let wantsDoubleBlink = false;
            let hopImpulse = 0;
            let squashImpulse = 0;

            // ===== NAP (Ngủ sâu + Z z z) =====
            if (current === "nap") {
                const napMix = napStartedFromDrowse ? 1 : smoothstep(0, 1.15, actionTime);
                const zDelay = napStartedFromDrowse ? 0.25 : 0.55;
                if (!zzzEmitted && actionTime >= zDelay) {
                    zzzEmitted = true;
                    onVfx?.({ type: "zzz", active: true });
                }

                const sb = (Math.sin(actionTime * 1.55) + 1) * 0.5;
                const nod = Math.sin(actionTime * 0.85) * 2.4 + Math.sin(actionTime * 0.37) * 1.3;

                return {
                    ...ZERO_POSE,
                    blend: napMix,
                    angleX: actionSide * 6.0 * napMix,
                    angleY: (-12.5 + sb * 2.3 + Math.sin(actionTime * 0.65) * 1.4) * napMix,
                    angleZ: (actionSide * 13.5 + nod) * napMix,
                    bodyX: actionSide * 2.8 * napMix,
                    bodyY: (-3.2 + sb * 1.8) * napMix,
                    bodyZ: actionSide * 4.2 * napMix,
                    bodyRollDeg: (actionSide * 3.1 + nod * 0.25) * napMix,
                    slumpY: 3.2 * napMix,
                    eyeOpen: 0,
                    eyeOpenMix: napMix,
                    mouthOpenY: (0.04 + sb * 0.1) * napMix,
                    mouthOpenMix: napMix * 0.72,
                    mouthForm: -0.05,
                    mouthFormMix: napMix * 0.5,
                    breathTarget: 0.12 + sb * 0.84,
                    breathMix: napMix,
                    gazeSuppress: napMix,
                };
            }

            const p = clamp(actionTime / actionDuration, 0, 1);
            const env = smoothstep(0, 0.15, p) * (1 - smoothstep(0.84, 1, p));

            // ===== DROWSE (Gật gù -> giật mình ngóc dậy 2 nhịp -> lăn sang nap) =====
            if (current === "drowse") {
                let angleX = 0;
                let angleY = 0;
                let angleZ = 0;
                let bodyX = 0;
                let bodyY = 0;
                let bodyZ = 0;
                let bodyRollDeg = 0;
                let slumpY = 0;
                let eyeOpen = 1;
                let eyeOpenMix = 0;
                let wideEyes = 0;
                let browY = 0;
                let mouthOpenY = 0;
                let mouthOpenMix = 0.55;
                let breathTarget = 0.5;
                let breathMix = 0;
                let gazeSuppress = 0.78;

                if (p < 0.3) {
                    const t = smoothstep(0, 0.3, p);
                    angleY = -12.5 * t;
                    angleZ = actionSide * 8.5 * t;
                    bodyZ = actionSide * 2.5 * t;
                    bodyRollDeg = actionSide * 1.4 * t;
                    slumpY = 2.4 * t;
                    eyeOpen = lerp(0.85, 0.14, t);
                    eyeOpenMix = smoothstep(0, 0.08, p);
                    mouthOpenY = 0.06 * t;
                    gazeSuppress = lerp(0.3, 0.9, t);
                } else if (p < 0.44) {
                    if (!drowseJolt1Emitted) {
                        drowseJolt1Emitted = true;
                        hopImpulse = -95;
                        squashImpulse = 0.12;
                    }
                    if (!blinkEmitted && p >= 0.365) {
                        blinkEmitted = true;
                        wantsDoubleBlink = true;
                    }
                    const snap = smoothstep(0.3, 0.335, p);
                    const relax = smoothstep(0.34, 0.44, p);
                    angleY = lerp(-12.5, 5.2, snap) - 4.0 * relax;
                    angleZ = lerp(actionSide * 8.5, 0, snap);
                    bodyZ = lerp(actionSide * 2.5, 0, snap);
                    bodyRollDeg = lerp(actionSide * 1.4, 0, snap);
                    slumpY = lerp(2.4, 0, snap);
                    eyeOpen = lerp(0.14, 1.0, snap);
                    // Thả eyeOpenMix về 0 để nhìn rõ nhịp chớp mắt kép
                    eyeOpenMix = 1 - smoothstep(0.33, 0.37, p);
                    wideEyes = (1 - smoothstep(0.315, 0.4, p)) * 0.56 * snap;
                    browY = 0.26 * (1 - relax) * snap;
                    gazeSuppress = lerp(0.9, 0.45, snap);
                } else if (p < 0.7) {
                    const t = smoothstep(0.44, 0.7, p);
                    angleY = lerp(1.2, -16.5, t);
                    angleZ = lerp(0, -actionSide * 11.0, t);
                    bodyZ = lerp(0, -actionSide * 3.2, t);
                    bodyRollDeg = lerp(0, -actionSide * 1.8, t);
                    slumpY = lerp(0, 3.4, t);
                    eyeOpen = lerp(0.85, 0.04, t);
                    eyeOpenMix = smoothstep(0.44, 0.52, p);
                    mouthOpenY = 0.09 * t;
                    gazeSuppress = lerp(0.45, 0.96, t);
                } else if (p < 0.82) {
                    if (!drowseJolt2Emitted) {
                        drowseJolt2Emitted = true;
                        hopImpulse = -55;
                        squashImpulse = 0.07;
                    }
                    const snap = smoothstep(0.7, 0.74, p);
                    angleY = lerp(-16.5, 0.5, snap);
                    angleZ = lerp(-actionSide * 11.0, -actionSide * 2.0, snap);
                    bodyZ = lerp(-actionSide * 3.2, 0, snap);
                    bodyRollDeg = lerp(-actionSide * 1.8, 0, snap);
                    slumpY = lerp(3.4, 0.8, snap);
                    eyeOpen = lerp(0.04, 0.7, snap);
                    eyeOpenMix = 0.9;
                    wideEyes = (1 - smoothstep(0.72, 0.8, p)) * 0.26 * snap;
                    browY = 0.14 * snap;
                    gazeSuppress = 0.72;
                } else {
                    // Chịu thua cơn buồn ngủ, lăn êm sang đúng tư thế bắt đầu của nap
                    const t = smoothstep(0.82, 1.0, p);
                    angleX = lerp(0, actionSide * 6.0, t);
                    angleY = lerp(0.5, -12.5, t);
                    angleZ = lerp(-actionSide * 2.0, actionSide * 13.5, t);
                    bodyX = lerp(0, actionSide * 2.8, t);
                    bodyY = lerp(0, -3.2, t);
                    bodyZ = lerp(0, actionSide * 4.2, t);
                    bodyRollDeg = lerp(0, actionSide * 3.1, t);
                    slumpY = lerp(0.8, 3.2, t);
                    eyeOpen = lerp(0.7, 0, t);
                    eyeOpenMix = lerp(0.9, 1.0, t);
                    mouthOpenY = lerp(0.03, 0.06, t);
                    mouthOpenMix = lerp(0.45, 0.72, t);
                    breathTarget = lerp(0.5, 0.42, t);
                    breathMix = t;
                    gazeSuppress = lerp(0.72, 1.0, t);
                }

                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: smoothstep(0, 0.08, p),
                    angleX,
                    angleY,
                    angleZ,
                    bodyX,
                    bodyY,
                    bodyZ,
                    bodyRollDeg,
                    slumpY,
                    browLY: browY,
                    browRY: browY,
                    eyeOpen,
                    eyeOpenMix,
                    wideEyes,
                    mouthOpenY,
                    mouthOpenMix,
                    mouthForm: -0.05,
                    mouthFormMix: 0.45,
                    breathTarget,
                    breathMix,
                    gazeSuppress,
                    hopImpulse,
                    squashImpulse,
                    wantsDoubleBlink,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== CURIOUS (Ngó nghiêng + ?) =====
            if (current === "curious") {
                if (!curiousEmitted && p >= 0.14) {
                    curiousEmitted = true;
                    onVfx?.({ type: "curious", side: actionSide });
                }
                const peekBob = Math.sin(p * Math.PI * 2) * 1.4;
                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: env,
                    angleX: actionSide * 16.5 * env,
                    angleY: (3.2 + peekBob) * env,
                    angleZ: actionSide * 9.5 * env,
                    bodyX: actionSide * 4.5 * env,
                    bodyZ: actionSide * 3.0 * env,
                    bodyRollDeg: actionSide * 1.6 * env,
                    eyeBallX: actionSide * 0.84 * env,
                    eyeBallY: 0.18 * env,
                    browLY: (actionSide < 0 ? 0.34 : -0.08) * env,
                    browRY: (actionSide > 0 ? 0.34 : -0.08) * env,
                    eyeOpen: 0.96,
                    eyeOpenMix: 0.35 * env,
                    mouthForm: 0.04,
                    mouthFormMix: 0.55 * env,
                    gazeSuppress: env * 0.92,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== HUM (Ngân nga + ♪/♫) =====
            if (current === "hum") {
                const thresholds = [0.14, 0.46, 0.78];
                if (noteStep < thresholds.length && p >= thresholds[noteStep]) {
                    onVfx?.({
                        type: "note",
                        side: noteStep % 2 === 0 ? actionSide : (-actionSide as -1 | 1),
                    });
                    noteStep++;
                }
                const beat = Math.sin(actionTime * 4.3);
                const sway = Math.sin(actionTime * 2.15);
                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: env,
                    angleX: sway * 6.5 * env,
                    angleY: (Math.abs(beat) * 4.2 - 1.2) * env,
                    angleZ: sway * 8.5 * env,
                    bodyX: sway * 3.2 * env,
                    bodyZ: sway * 3.8 * env,
                    bodyRollDeg: sway * 1.9 * env,
                    squashOffset: Math.abs(beat) * 0.008 * env,
                    browLY: 0.16 * env,
                    browRY: 0.16 * env,
                    eyeOpen: 0.62,
                    eyeOpenMix: 0.72 * env,
                    eyeSmile: 0.82 * env,
                    mouthOpenY: clamp(0.11 + Math.abs(beat) * 0.09, 0, 0.25),
                    mouthOpenMix: 0.75 * env,
                    mouthForm: 0.85,
                    mouthFormMix: 0.85 * env,
                    gazeSuppress: env * 0.62,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== STRETCH (Vươn vai giãn cơ + ✦) =====
            if (current === "stretch") {
                const sparkleMarks = [0.25, 0.54];
                if (sparkleStep < sparkleMarks.length && p >= sparkleMarks[sparkleStep]) {
                    onVfx?.({
                        type: "sparkle",
                        side: sparkleStep === 0 ? -1 : 1,
                    });
                    sparkleStep++;
                }
                const lift = smoothstep(0, 0.25, p) * (1 - smoothstep(0.68, 0.9, p));
                const relax = smoothstep(0.7, 0.86, p) * (1 - smoothstep(0.86, 1.0, p));
                const sway = Math.sin(clamp((p - 0.2) / 0.52, 0, 1) * Math.PI * 2) * lift;

                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: Math.max(env, lift),
                    angleX: sway * 5.0,
                    angleY: lift * 11.2 - relax * 2.8,
                    angleZ: sway * 8.5,
                    bodyX: sway * 2.6,
                    bodyY: lift * 4.5 - relax * 1.8,
                    bodyZ: sway * 5.2,
                    bodyRollDeg: sway * 2.3,
                    squashOffset: lift * 0.025 - relax * 0.015,
                    browLY: 0.2 * lift,
                    browRY: 0.2 * lift,
                    eyeOpen: lerp(1, 0.14, lift),
                    eyeOpenMix: clamp(lift * 1.15, 0, 1),
                    eyeSmile: lift * 0.78,
                    mouthOpenY: lift * 0.12,
                    mouthOpenMix: lift * 0.7,
                    mouthForm: 0.56,
                    mouthFormMix: lift * 0.82,
                    breathTarget: clamp(0.5 + lift * 0.46 - relax * 0.34, 0.1, 0.98),
                    breathMix: Math.max(env, lift),
                    gazeSuppress: lift * 0.88,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== SNEEZE (Hắt xì mini + ! — hiếm) =====
            // ===== SNEEZE (Hắt xì mini + ! -> khựng nửa nhịp -> lắc đầu tỉnh táo -> chớp mắt kép) =====
            if (current === "sneeze") {
                let angleX = 0;
                let angleY = 0;
                let angleZ = 0;
                let bodyX = 0;
                let bodyY = 0;
                let bodyZ = 0;
                let bodyRollDeg = 0;
                let slumpY = 0;
                let squashOffset = 0;
                let eyeOpen = 1;
                let eyeOpenMix = 0;
                let mouthOpenY = 0;
                let mouthOpenMix = 0;
                let mouthForm = 0;
                let mouthFormMix = 0;
                let blush = 0;
                let wideEyes = 0;
                let browY = 0;
                let browAngle = 0;
                let breathTarget = 0.5;
                let breathMix = 0;

                if (p < 0.3) {
                    // 1. Hít lấy hơi: ngửa đầu, mắt nheo dần
                    const t = smoothstep(0, 0.3, p);
                    const tremor = Math.sin(actionTime * 19) * 0.025 * t;
                    angleY = 12.2 * t;
                    angleZ = actionSide * 2.8 * t;
                    bodyY = 2.6 * t;
                    squashOffset = 0.018 * t + tremor * 0.15;
                    eyeOpen = lerp(0.9, 0.08, t);
                    eyeOpenMix = smoothstep(0.04, 0.22, p);
                    mouthOpenY = 0.24 * t + Math.abs(tremor);
                    mouthOpenMix = t;
                    mouthForm = -0.18;
                    mouthFormMix = t * 0.7;
                    browY = 0.18 * t;
                    browAngle = -0.22 * t;
                    breathTarget = clamp(0.5 + 0.46 * t, 0.1, 0.98);
                    breathMix = t;
                } else if (p < 0.44) {
                    // 2. Chúi đầu hắt xì + bật dấu !
                    if (!sneezeSnapEmitted) {
                        sneezeSnapEmitted = true;
                        hopImpulse = -135;
                        squashImpulse = -0.22;
                        onVfx?.({ type: "exclaim", side: actionSide });
                    }
                    const snap = smoothstep(0.3, 0.345, p);
                    const back = smoothstep(0.36, 0.44, p);
                    angleY = lerp(12.2, -17.5, snap) + 8.5 * back;
                    angleZ = actionSide * (lerp(2.8, 5.5, snap) - 3.5 * back);
                    bodyY = lerp(2.6, -4.2, snap) + 2.6 * back;
                    slumpY = 3.6 * snap * (1 - back * 0.55);
                    squashOffset = lerp(0.018, -0.028, snap) * (1 - back * 0.55);
                    eyeOpen = lerp(0.08, 0, snap);
                    eyeOpenMix = 1;
                    mouthOpenY = lerp(0.24, 0.68, snap) - 0.44 * back;
                    mouthOpenMix = 1;
                    mouthForm = lerp(-0.18, -0.36, snap);
                    mouthFormMix = lerp(0.7, 0.9, snap);
                    blush = 0.32 * snap;
                    browY = lerp(0.18, -0.08, snap);
                    browAngle = lerp(-0.22, -0.34, snap);
                    breathTarget = lerp(0.96, 0.12, snap);
                    breathMix = 1;
                } else if (p < 0.54) {
                    // 3. Khựng choáng nửa nhịp trước khi rũ đầu
                    const t = smoothstep(0.44, 0.54, p);
                    angleY = lerp(-9.0, -5.5, t);
                    angleZ = lerp(actionSide * 2.0, 0, t);
                    bodyY = lerp(-1.6, -0.8, t);
                    slumpY = lerp(1.62, 1.0, t);
                    squashOffset = lerp(-0.0126, 0, t);
                    eyeOpen = lerp(0, 0.04, t);
                    eyeOpenMix = 1;
                    mouthOpenY = lerp(0.24, 0.08, t);
                    mouthOpenMix = lerp(1, 0.6, t);
                    mouthForm = lerp(-0.36, -0.22, t);
                    mouthFormMix = lerp(0.9, 0.75, t);
                    blush = lerp(0.32, 0.38, t);
                    browY = lerp(-0.08, -0.05, t);
                    browAngle = lerp(-0.34, -0.28, t);
                    breathTarget = lerp(0.12, 0.18, t);
                    breathMix = lerp(1, 0.9, t);
                } else if (p < 0.85) {
                    // 4. Lắc đầu qua lại rũ cơn ngái ngủ (đầu đi trước, vai trễ theo sau)
                    if (!sneezeShakeEmitted) {
                        sneezeShakeEmitted = true;
                        hopImpulse = -42;
                        squashImpulse = 0.06;
                    }
                    const sp = (p - 0.54) / 0.31;
                    const shakeEnv = smoothstep(0, 0.14, sp) * (1 - smoothstep(0.7, 1, sp));
                    const decay = 1 - 0.32 * sp;
                    const osc = Math.sin(sp * Math.PI * 5.0);
                    const lagOsc = Math.sin(sp * Math.PI * 5.0 + 0.42);
                    const bodyOsc = Math.sin(sp * Math.PI * 5.0 + 0.6);

                    angleX = actionSide * osc * 23.0 * shakeEnv * decay;
                    angleY = lerp(-5.5, 1.5, smoothstep(0, 0.45, sp)) + Math.abs(osc) * 1.6 * shakeEnv;
                    angleZ = actionSide * lagOsc * 13.0 * shakeEnv * decay;
                    bodyX = actionSide * bodyOsc * 4.2 * shakeEnv * decay;
                    bodyY = lerp(-0.8, 0.5, smoothstep(0, 0.5, sp));
                    bodyZ = actionSide * bodyOsc * 5.2 * shakeEnv * decay;
                    bodyRollDeg = actionSide * bodyOsc * 2.2 * shakeEnv * decay;
                    slumpY = lerp(1.0, 0, smoothstep(0, 0.4, sp));
                    squashOffset = Math.abs(osc) * 0.008 * shakeEnv;
                    eyeOpen = lerp(0.04, 0.24, smoothstep(0.75, 1, sp));
                    eyeOpenMix = 1;
                    mouthOpenY = lerp(0.08, 0.04, sp);
                    mouthOpenMix = lerp(0.6, 0.35, sp);
                    mouthForm = lerp(-0.22, -0.04, sp);
                    mouthFormMix = lerp(0.75, 0.45, sp);
                    blush = lerp(0.38, 0.25, sp);
                    browY = lerp(-0.05, 0.08, sp);
                    browAngle = lerp(-0.28, -0.1, sp);
                    breathTarget = lerp(0.18, 0.5, sp);
                    breathMix = lerp(0.9, 0.4, sp);
                } else {
                    // 5. Tỉnh hẳn: mở mắt hơi ngơ ngác + chớp mắt kép
                    if (!blinkEmitted && p >= 0.88) {
                        blinkEmitted = true;
                        wantsDoubleBlink = true;
                    }
                    const rec = smoothstep(0.85, 1.0, p);
                    const openOut = smoothstep(0.85, 0.875, p);
                    angleY = lerp(1.5, 0, rec);
                    bodyY = lerp(0.5, 0, rec);
                    eyeOpen = lerp(0.24, 1.0, openOut);
                    // Thả eyeOpenMix về 0 trước mốc 0.88 để nhìn rõ nhịp chớp mắt kép
                    eyeOpenMix = 1 - openOut;
                    wideEyes = (1 - smoothstep(0.87, 0.98, p)) * 0.34 * openOut;
                    mouthOpenY = lerp(0.04, 0, rec);
                    mouthOpenMix = lerp(0.35, 0, rec);
                    mouthForm = lerp(-0.04, 0, rec);
                    mouthFormMix = lerp(0.45, 0, rec);
                    blush = lerp(0.25, 0, rec);
                    browY = lerp(0.08, 0, rec) + Math.sin(rec * Math.PI) * 0.1;
                    browAngle = lerp(-0.1, 0, rec);
                    breathMix = lerp(0.4, 0, rec);
                }

                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: smoothstep(0, 0.09, p) * (1 - smoothstep(0.9, 1.0, p)),
                    angleX,
                    angleY,
                    angleZ,
                    bodyX,
                    bodyY,
                    bodyZ,
                    bodyRollDeg,
                    slumpY,
                    squashOffset,
                    browLY: browY,
                    browRY: browY,
                    browAngle,
                    eyeOpen,
                    eyeOpenMix,
                    mouthOpenY,
                    mouthOpenMix,
                    mouthForm,
                    mouthFormMix,
                    blush,
                    wideEyes,
                    breathTarget,
                    breathMix,
                    gazeSuppress: smoothstep(0, 0.1, p) * (1 - smoothstep(0.82, 0.98, p)),
                    hopImpulse,
                    squashImpulse,
                    wantsDoubleBlink,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== SHY (Liếc ngại ngùng + má hồng + 1 tim bé) =====
            if (current === "shy") {
                if (!shyHeartEmitted && p >= 0.28) {
                    shyHeartEmitted = true;
                    onVfx?.({ type: "shyHeart", side: actionSide });
                }
                const sway = Math.sin(p * Math.PI * 3) * 1.5 * env;
                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: env,
                    angleX: (actionSide * 10.5 + sway) * env,
                    angleY: -5.4 * env,
                    angleZ: -actionSide * 8.6 * env,
                    bodyX: actionSide * 2.5 * env,
                    bodyZ: -actionSide * 2.6 * env,
                    bodyRollDeg: -actionSide * 1.3 * env,
                    eyeBallX: actionSide * 0.7 * env,
                    eyeBallY: -0.3 * env,
                    browLY: 0.14 * env,
                    browRY: 0.14 * env,
                    browAngle: 0.26 * env,
                    eyeOpen: 0.78,
                    eyeOpenMix: 0.55 * env,
                    eyeSmile: 0.36 * env,
                    mouthOpenY: 0.04 * env,
                    mouthOpenMix: 0.4 * env,
                    mouthForm: 0.3,
                    mouthFormMix: 0.65 * env,
                    blush: 0.56 * env,
                    gazeSuppress: env * 0.86,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== YAWN (Ngáp dài) =====
            if (current === "yawn") {
                if (!blinkEmitted && p >= 0.84) {
                    blinkEmitted = true;
                    wantsDoubleBlink = true;
                }
                const lift = smoothstep(0, 0.3, p) * (1 - smoothstep(0.66, 0.9, p));
                const open = smoothstep(0.1, 0.32, p) * (1 - smoothstep(0.65, 0.84, p));
                const settle = smoothstep(0.7, 0.86, p) * (1 - smoothstep(0.86, 1, p));
                const tremor = Math.sin(actionTime * 18) * 0.02 * open;

                const pose: IdlePose = {
                    ...ZERO_POSE,
                    blend: Math.max(env, lift),
                    angleY: lift * 10.5 - settle * 2.5,
                    angleZ: Math.sin(p * Math.PI * 1.35) * 3.5 * env,
                    bodyY: lift * 3.0 - settle * 1.2,
                    squashOffset: lift * 0.017 - settle * 0.014,
                    browLY: 0.22 * lift,
                    browRY: 0.22 * lift,
                    eyeOpen: lerp(1, 0.02, smoothstep(0.14, 0.3, p) * (1 - smoothstep(0.72, 0.9, p))),
                    eyeOpenMix: clamp(lift * 1.25, 0, 1),
                    eyeSmile: open * 0.52,
                    mouthOpenY: clamp(open * 0.92 + tremor, 0, 1),
                    mouthOpenMix: clamp(open * 1.2, 0, 1),
                    mouthForm: -0.22,
                    mouthFormMix: open * 0.9,
                    breathTarget: clamp(0.5 + lift * 0.48 - settle * 0.3, 0.1, 0.98),
                    breathMix: env,
                    gazeSuppress: env * 0.9,
                    wantsDoubleBlink,
                };
                if (p >= 1) finishCurrent();
                return pose;
            }

            // ===== SIGH (Thở dài + ...) =====
            if (!sighEmitted && p >= 0.28) {
                sighEmitted = true;
                onVfx?.({ type: "sigh" });
            }
            const inhale = smoothstep(0, 0.24, p) * (1 - smoothstep(0.24, 0.4, p));
            const exhale = smoothstep(0.26, 0.46, p) * (1 - smoothstep(0.78, 1, p));
            const pose: IdlePose = {
                ...ZERO_POSE,
                blend: clamp(Math.max(inhale, exhale), 0, 1),
                angleY: inhale * 3.8 - exhale * 8.5,
                angleZ: -exhale * 3.6,
                bodyY: inhale * 2.2 - exhale * 3.6,
                bodyRollDeg: -exhale * 1.1,
                slumpY: exhale * 2.4,
                squashOffset: inhale * 0.011 - exhale * 0.022,
                browLY: -0.24 * exhale,
                browRY: -0.24 * exhale,
                browAngle: -0.26 * exhale,
                eyeOpen: 0.56,
                eyeOpenMix: exhale * 0.85,
                mouthOpenY: exhale * 0.16 * (1 - smoothstep(0.58, 0.88, p) * 0.45),
                mouthOpenMix: exhale * 0.85,
                mouthForm: -0.45,
                mouthFormMix: exhale * 0.9,
                breathTarget: clamp(0.5 + inhale * 0.44 - exhale * 0.42, 0.06, 0.98),
                breathMix: clamp(inhale + exhale, 0, 1),
                gazeSuppress: exhale * 0.72,
            };
            if (p >= 1) finishCurrent();
            return pose;
        },

        destroy() {
            stopZzzIfNeeded();
            current = null;
        },
    };
}