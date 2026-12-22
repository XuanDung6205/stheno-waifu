import type { Ticker } from "pixi.js";

interface CoreModelLike {
    getParameterCount?: () => number;
    getParameterId?: (index: number) => unknown;
    getParameterMinimumValue?: (index: number) => number;
    getParameterMaximumValue?: (index: number) => number;
    getParameterValueByIndex?: (index: number) => number;
    setParameterValueByIndex?: (index: number, value: number) => void;
    setParameterValueById?: (id: string, value: number) => void;
    update?: () => void;
}

interface InternalModelLike {
    coreModel?: CoreModelLike;
    on?: (event: string, listener: () => void) => void;
    off?: (event: string, listener: () => void) => void;
}

export interface Live2DModelLike {
    internalModel?: InternalModelLike;
}

export interface NaturalMotionController {
    setIdleEnabled: (enabled: boolean) => void;
    setTestSpeaking: (speaking: boolean) => void;
    setMouthOpen: (value: number | null) => void;
    setLookAt: (nx: number, ny: number) => void;
    triggerBlink: (double?: boolean) => void;
    getParameterIds: () => string[];
    destroy: () => void;
}

interface ParamBinding {
    id: string;
    index: number;
    min: number;
    max: number;
}

type BlinkPhase = "open" | "closing" | "hold" | "opening" | "doubleGap";

const PARAM_ALIASES = {
    angleX: ["ParamAngleX", "PARAM_ANGLE_X"],
    angleY: ["ParamAngleY", "PARAM_ANGLE_Y"],
    angleZ: ["ParamAngleZ", "PARAM_ANGLE_Z"],
    bodyX: ["ParamBodyAngleX", "PARAM_BODY_ANGLE_X"],
    bodyY: ["ParamBodyAngleY", "PARAM_BODY_ANGLE_Y"],
    bodyZ: ["ParamBodyAngleZ", "PARAM_BODY_ANGLE_Z"],
    breath: ["ParamBreath", "PARAM_BREATH"],
    eyeBallX: ["ParamEyeBallX", "PARAM_EYE_BALL_X"],
    eyeBallY: ["ParamEyeBallY", "PARAM_EYE_BALL_Y"],
    eyeLOpen: ["ParamEyeLOpen", "PARAM_EYE_L_OPEN"],
    eyeROpen: ["ParamEyeROpen", "PARAM_EYE_R_OPEN"],
    browLY: ["ParamBrowLY", "PARAM_BROW_L_Y"],
    browRY: ["ParamBrowRY", "PARAM_BROW_R_Y"],
    mouthOpenY: ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"],
    mouthForm: ["ParamMouthForm", "PARAM_MOUTH_FORM"],
} as const;

type LogicalParam = keyof typeof PARAM_ALIASES;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const damp = (current: number, target: number, lambda: number, dt: number) =>
    current + (target - current) * (1 - Math.exp(-lambda * dt));
const randRange = (min: number, max: number) => min + Math.random() * (max - min);

function extractIdString(raw: unknown): string | null {
    if (typeof raw === "string") return raw;
    if (raw && typeof raw === "object" && "getString" in raw) {
        const fn = (raw as { getString?: () => unknown }).getString;
        if (typeof fn === "function") {
            const strObj = fn.call(raw);
            if (typeof strObj === "string") return strObj;
            if (strObj && typeof strObj === "object" && "s" in strObj) {
                const s = (strObj as { s?: unknown }).s;
                if (typeof s === "string") return s;
            }
        }
    }
    return null;
}

export function attachNaturalMotion(
    model: Live2DModelLike,
    ticker: Ticker
): NaturalMotionController {
    const internal = model.internalModel;
    const core = internal?.coreModel;

    // Đọc toàn bộ ID tham số thật từ model
    const paramMap = new Map<string, ParamBinding>();
    if (core?.getParameterCount && core.getParameterId) {
        const count = core.getParameterCount();
        for (let i = 0; i < count; i++) {
            const id = extractIdString(core.getParameterId(i));
            if (!id) continue;
            const min = core.getParameterMinimumValue?.(i) ?? -30;
            const max = core.getParameterMaximumValue?.(i) ?? 30;
            paramMap.set(id, { id, index: i, min, max });
        }
    }

    // Tự khớp alias chuẩn mới / cũ
    const bindings = {} as Record<LogicalParam, ParamBinding | null>;
    const mappedSummary: Record<string, string | null> = {};
    (Object.keys(PARAM_ALIASES) as LogicalParam[]).forEach((key) => {
        const found = PARAM_ALIASES[key].map((alias) => paramMap.get(alias)).find(Boolean) ?? null;
        bindings[key] = found;
        mappedSummary[key] = found ? `${found.id} [#${found.index}, ${found.min}..${found.max}]` : null;
    });

    const parameterIds = Array.from(paramMap.keys());
    console.info(`[Stheno] Tìm thấy ${parameterIds.length} parameter:`, parameterIds);
    console.info("[Stheno] Mapped:", mappedSummary);
    console.info("[Stheno] Core API:", {
        hasCore: Boolean(core),
        hasSetByIndex: typeof core?.setParameterValueByIndex,
        hasSetById: typeof core?.setParameterValueById,
        hasGetByIndex: typeof core?.getParameterValueByIndex,
        hasUpdate: typeof core?.update,
    });

    const writeBinding = (key: LogicalParam, value: number) => {
        if (!core) return;
        const binding = bindings[key];
        if (binding) {
            const clamped = clamp(value, binding.min, binding.max);
            if (core.setParameterValueByIndex) {
                core.setParameterValueByIndex(binding.index, clamped);
            } else if (core.setParameterValueById) {
                core.setParameterValueById(binding.id, clamped);
            }
            return;
        }
        if (paramMap.size === 0 && core.setParameterValueById) {
            core.setParameterValueById(PARAM_ALIASES[key][0], value);
        }
    };

    // Trạng thái điều khiển
    let idleEnabled = true;
    let testSpeaking = false;
    let externalMouth: number | null = null;
    let elapsed = 0;

    let pointerX = 0;
    let pointerY = 0;
    let pointerActive = false;

    let saccadeTimer = randRange(1.2, 3.0);
    let saccadeTargetX = 0;
    let saccadeTargetY = 0;

    let blinkPhase: BlinkPhase = "open";
    let blinkTimer = randRange(1.8, 4.5);
    let blinkValue = 1;
    let pendingDoubleBlink = false;

    let curAngleX = 0;
    let curAngleY = 0;
    let curAngleZ = 0;
    let curBodyX = 0;
    let curBodyY = 0;
    let curBodyZ = 0;
    let curEyeX = 0;
    let curEyeY = 0;
    let curBrowY = 0;
    let curMouth = 0;
    let curBreath = 0.5;

    let afterCount = 0;
    let beforeCount = 0;
    let tickerCount = 0;
    let lastAdvanceAt = performance.now();

    const advanceState = () => {
        const now = performance.now();
        if (now - lastAdvanceAt < 4) return;
        const dt = clamp((now - lastAdvanceAt) / 1000, 0, 0.1);
        lastAdvanceAt = now;

        elapsed += dt;

        const breathWave = idleEnabled ? (Math.sin(elapsed * 1.55) + 1) * 0.5 : 0.5;
        curBreath = damp(curBreath, breathWave, 8, dt);

        const tHead = elapsed;
        const tBody = elapsed - 0.55;

        let idleAngleX = 0;
        let idleAngleY = 0;
        let idleAngleZ = 0;
        let idleBodyX = 0;
        let idleBodyY = 0;
        let idleBodyZ = 0;

        if (idleEnabled) {
            idleAngleX =
                Math.sin(tHead * 0.43) * 6.5 +
                Math.sin(tHead * 0.91 + 1.4) * 3.0 +
                Math.sin(tHead * 1.67 + 0.5) * 1.2;
            idleAngleY =
                Math.sin(tHead * 0.57 + 0.8) * 3.8 +
                Math.sin(tHead * 1.21 + 2.1) * 1.6 +
                (breathWave - 0.5) * 2.2;
            idleAngleZ =
                Math.sin(tHead * 0.37 + 2.3) * 4.5 +
                Math.sin(tHead * 0.83 + 0.4) * 2.0;

            idleBodyX =
                Math.sin(tBody * 0.43) * 2.8 + Math.sin(tBody * 0.91 + 1.4) * 1.1;
            idleBodyY = (breathWave - 0.5) * 2.4;
            idleBodyZ =
                Math.sin(tBody * 0.37 + 2.3) * 2.2 + Math.sin(tBody * 0.79) * 0.8;
        }

        let targetMouth = 0;
        if (externalMouth !== null) {
            targetMouth = clamp(externalMouth, 0, 1);
        } else if (testSpeaking) {
            const syllableGate = Math.sin(elapsed * 2.1 + 0.3) > -0.35 ? 1 : 0.08;
            const chatter =
                Math.abs(Math.sin(elapsed * 9.5)) * 0.55 +
                Math.abs(Math.sin(elapsed * 15.3 + 1.2)) * 0.35;
            targetMouth = clamp(chatter * syllableGate, 0, 0.95);
        }
        curMouth = damp(curMouth, targetMouth, 18, dt);

        const talkNod = curMouth * 3.2;
        const talkBrow = curMouth * 0.22;

        if (idleEnabled && !pointerActive) {
            saccadeTimer -= dt;
            if (saccadeTimer <= 0) {
                const returnCenter = Math.random() < 0.45;
                saccadeTargetX = returnCenter ? 0 : randRange(-0.42, 0.42);
                saccadeTargetY = returnCenter ? 0 : randRange(-0.22, 0.22);
                saccadeTimer = randRange(1.6, 4.2);
            }
        } else {
            saccadeTargetX = 0;
            saccadeTargetY = 0;
        }

        const lookX = pointerActive ? pointerX : 0;
        const lookY = pointerActive ? pointerY : 0;

        const targetAngleX = idleAngleX * (pointerActive ? 0.45 : 1) + lookX * 18;
        const targetAngleY = idleAngleY * (pointerActive ? 0.45 : 1) + lookY * 14 + talkNod;
        const targetAngleZ = idleAngleZ + lookX * -4.5;

        const targetBodyX = idleBodyX + lookX * 5.5;
        const targetBodyY = idleBodyY + lookY * 2.0;
        const targetBodyZ = idleBodyZ + lookX * -2.2;

        const targetEyeX = pointerActive ? lookX * 0.9 : saccadeTargetX - idleAngleX * 0.015;
        const targetEyeY = pointerActive ? lookY * 0.8 : saccadeTargetY - idleAngleY * 0.012;
        const targetBrowY = (idleEnabled ? (breathWave - 0.5) * 0.08 + idleAngleY * 0.012 : 0) + talkBrow;

        curAngleX = damp(curAngleX, targetAngleX, 5.5, dt);
        curAngleY = damp(curAngleY, targetAngleY, 5.5, dt);
        curAngleZ = damp(curAngleZ, targetAngleZ, 4.5, dt);
        curBodyX = damp(curBodyX, targetBodyX, 3.2, dt);
        curBodyY = damp(curBodyY, targetBodyY, 3.5, dt);
        curBodyZ = damp(curBodyZ, targetBodyZ, 3.0, dt);
        curEyeX = damp(curEyeX, targetEyeX, 14, dt);
        curEyeY = damp(curEyeY, targetEyeY, 14, dt);
        curBrowY = damp(curBrowY, targetBrowY, 6, dt);

        if (idleEnabled || blinkPhase !== "open") {
            switch (blinkPhase) {
                case "open":
                    blinkValue = 1;
                    blinkTimer -= dt;
                    if (blinkTimer <= 0) {
                        blinkPhase = "closing";
                        pendingDoubleBlink = Math.random() < 0.18;
                    }
                    break;
                case "closing":
                    blinkValue = Math.max(0, blinkValue - dt / 0.075);
                    if (blinkValue <= 0) {
                        blinkPhase = "hold";
                        blinkTimer = 0.045;
                    }
                    break;
                case "hold":
                    blinkValue = 0;
                    blinkTimer -= dt;
                    if (blinkTimer <= 0) blinkPhase = "opening";
                    break;
                case "opening":
                    blinkValue = Math.min(1, blinkValue + dt / 0.14);
                    if (blinkValue >= 1) {
                        if (pendingDoubleBlink) {
                            pendingDoubleBlink = false;
                            blinkPhase = "doubleGap";
                            blinkTimer = 0.09;
                        } else {
                            blinkPhase = "open";
                            blinkTimer = randRange(2.4, 6.2);
                        }
                    }
                    break;
                case "doubleGap":
                    blinkValue = 1;
                    blinkTimer -= dt;
                    if (blinkTimer <= 0) blinkPhase = "closing";
                    break;
            }
        }
    };

    const applyPoseParams = () => {
        writeBinding("angleX", curAngleX);
        writeBinding("angleY", curAngleY);
        writeBinding("angleZ", curAngleZ);
        writeBinding("bodyX", curBodyX);
        writeBinding("bodyY", curBodyY);
        writeBinding("bodyZ", curBodyZ);
        writeBinding("breath", curBreath);
        writeBinding("eyeBallX", curEyeX);
        writeBinding("eyeBallY", curEyeY);
        writeBinding("browLY", curBrowY);
        writeBinding("browRY", curBrowY);
    };

    const applyFaceOverrideParams = () => {
        writeBinding("eyeLOpen", blinkValue);
        writeBinding("eyeROpen", blinkValue);
        writeBinding("mouthOpenY", curMouth);
        writeBinding("mouthForm", testSpeaking || externalMouth !== null ? 0.25 : 0.12);
    };

    const onAfterMotionUpdate = () => {
        afterCount++;
        advanceState();
        applyPoseParams();
    };

    const onBeforeModelUpdate = () => {
        beforeCount++;
        advanceState();
        // Ghi lại cả tư thế ở beforeModelUpdate để tránh bị motion/breath/focus ghi đè
        applyPoseParams();
        applyFaceOverrideParams();
    };

    const onTicker = () => {
        tickerCount++;
        if (afterCount === 0 && beforeCount === 0) {
            advanceState();
            applyPoseParams();
            applyFaceOverrideParams();
        }
    };

    internal?.on?.("afterMotionUpdate", onAfterMotionUpdate);
    internal?.on?.("beforeModelUpdate", onBeforeModelUpdate);
    ticker.add(onTicker);

    // In báo cáo chẩn đoán sau 1.5s kể cả khi hook ngừng chạy
    const diagTimer = window.setTimeout(() => {
        const readback = (key: LogicalParam) => {
            const b = bindings[key];
            if (!b || !core?.getParameterValueByIndex) return null;
            return core.getParameterValueByIndex(b.index);
        };
        console.info("[Stheno] Diagnostic @1.5s:", {
            afterCount,
            beforeCount,
            tickerCount,
            elapsed: Number(elapsed.toFixed(2)),
            target: {
                angleX: Number(curAngleX.toFixed(2)),
                angleY: Number(curAngleY.toFixed(2)),
                eyeLOpen: Number(blinkValue.toFixed(2)),
                mouthOpenY: Number(curMouth.toFixed(2)),
            },
            readback: {
                angleX: readback("angleX"),
                angleY: readback("angleY"),
                eyeLOpen: readback("eyeLOpen"),
                mouthOpenY: readback("mouthOpenY"),
            },
        });
    }, 1500);

    const controller: NaturalMotionController = {
        setIdleEnabled(enabled: boolean) {
            idleEnabled = enabled;
            console.info("[Stheno] idleEnabled =", enabled);
        },
        setTestSpeaking(speaking: boolean) {
            testSpeaking = speaking;
            console.info("[Stheno] testSpeaking =", speaking);
        },
        setMouthOpen(value: number | null) {
            externalMouth = value;
        },
        setLookAt(nx: number, ny: number) {
            pointerX = clamp(nx, -1, 1);
            pointerY = clamp(ny, -1, 1);
            pointerActive = true;
        },
        triggerBlink(double = false) {
            pendingDoubleBlink = double;
            blinkPhase = "closing";
            console.info("[Stheno] triggerBlink", { double });
        },
        getParameterIds() {
            return parameterIds;
        },
        destroy() {
            window.clearTimeout(diagTimer);
            internal?.off?.("afterMotionUpdate", onAfterMotionUpdate);
            internal?.off?.("beforeModelUpdate", onBeforeModelUpdate);
            ticker.remove(onTicker);
            delete (window as unknown as Record<string, unknown>).__stheno;
        },
    };

    (window as unknown as Record<string, unknown>).__stheno = {
        controller,
        model,
        core,
        bindings,
        parameterIds,
    };

    return controller;
}