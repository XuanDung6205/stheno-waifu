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
    position?: { x: number; y: number };
    scale?: { x: number; y: number };
    rotation?: number;
    height?: number;
}

export interface NaturalMotionOptions {
    onDizzyChange?: (active: boolean) => void;
    /** Giá trị 0..1 để cập nhật opacity vòng sao trực tiếp trên DOM (tránh re-render React) */
    onDizzyProgress?: (level: number) => void;
    onHeadpatChange?: (active: boolean) => void;
    /** Gọi khi bật/tắt trạng thái dỗi (side: phía bị chọt -1 = trái, 1 = phải) */
    onAngryChange?: (active: boolean, side: -1 | 1) => void;
    /** Gọi khi bị spam-click tiếp trong lúc đang dỗi để nảy lại dấu 💢 */
    onAngryPulse?: () => void;
}

export interface NaturalMotionController {
    setIdleEnabled: (enabled: boolean) => void;
    setTestSpeaking: (speaking: boolean) => void;
    setMouthOpen: (value: number | null) => void;
    setLookAt: (nx: number, ny: number) => void;
    setHeadpat: (active: boolean, strokeX?: number, strokeVelX?: number) => void;
    pushDragVelocity: (vx: number, vy: number, shakePreview?: number) => void;
    notifyDragStop: (dropSpeed?: number) => void;
    triggerDizzy: (durationSec?: number, intensity?: number) => void;
    clearDizzy: () => void;
    triggerPoke: (side?: -1 | 1, escalate?: boolean) => void;
    triggerPout: (durationSec?: number, side?: -1 | 1) => void;
    clearPout: () => void;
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

const PAT_EYE_OPEN_TARGET = 0;

// Đổi sang -1 nếu rig riêng của model bị đảo chiều so với chuẩn Live2D
const HEAD_TURN_SIGN = 1;
const HEAD_TILT_SIGN = 1;

const BODY_LEAN_MAX_DEG = 2.8;
const BODY_SHIFT_X_PX = 2;
const BODY_PIVOT_RATIO = 0.45;
const MAX_TOTAL_LEAN_DEG = 7.5;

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
    eyeLSmile: ["ParamEyeLSmile", "PARAM_EYE_L_SMILE"],
    eyeRSmile: ["ParamEyeRSmile", "PARAM_EYE_R_SMILE"],
    browLY: ["ParamBrowLY", "PARAM_BROW_L_Y"],
    browRY: ["ParamBrowRY", "PARAM_BROW_R_Y"],
    browLAngle: ["ParamBrowLAngle", "PARAM_BROW_L_ANGLE"],
    browRAngle: ["ParamBrowRAngle", "PARAM_BROW_R_ANGLE"],
    mouthOpenY: ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"],
    mouthForm: ["ParamMouthForm", "PARAM_MOUTH_FORM"],
    blush: ["lianhong"],
    wideEyes: ["zhengdayanjing"],
    puffyCheeks: ["Param42"],
} as const;

type LogicalParam = keyof typeof PARAM_ALIASES;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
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
    ticker: Ticker,
    options?: NaturalMotionOptions
): NaturalMotionController {
    const internal = model.internalModel;
    const core = internal?.coreModel;
    const onDizzyChange = options?.onDizzyChange;
    const onDizzyProgress = options?.onDizzyProgress;
    const onHeadpatChange = options?.onHeadpatChange;
    const onAngryChange = options?.onAngryChange;
    const onAngryPulse = options?.onAngryPulse;

    let lastProgressSent = -1;
    let headpatActiveReported = false;
    let angryActiveReported = false;

    // Lưu transform gốc
    const hasTransform = Boolean(model.position && typeof model.rotation === "number");
    const baseX = model.position?.x ?? 0;
    const baseY = model.position?.y ?? 0;
    const rawScaleX = model.scale?.x ?? 1;
    const rawScaleY = model.scale?.y ?? 1;
    const baseScaleX = Number.isFinite(rawScaleX) ? rawScaleX : 1;
    const baseScaleY = Number.isFinite(rawScaleY) ? rawScaleY : 1;
    const baseRotation = Number.isFinite(model.rotation) ? (model.rotation ?? 0) : 0;
    const rawHeight = model.height ?? 0;
    const baseHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0;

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

    const writeBinding = (key: LogicalParam, value: number) => {
        if (!core || !Number.isFinite(value)) return;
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

    const writeNormalized01 = (key: LogicalParam, amount: number) => {
        const binding = bindings[key];
        if (!binding || !Number.isFinite(amount)) return;
        writeBinding(key, binding.max * clamp(amount, 0, 1));
    };

    // Trạng thái điều khiển
    let idleEnabled = true;
    let testSpeaking = false;
    let externalMouth: number | null = null;
    let headpatActive = false;
    let headpatStrokeX = 0;
    let headpatVelX = 0;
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
    let curBrowLY = 0;
    let curBrowRY = 0;
    let curMouth = 0;
    let curBreath = 0.5;

    // Hiệu ứng headpat
    let patAmount = 0;
    let blushAmount = 0;
    let patHeadLean = 0;
    let patBodyLean = 0;

    // Lò xo quán tính kéo thả & squash/stretch khi dừng
    let dragVelX = 0;
    let dragVelY = 0;
    let dragShakePreview = 0;
    let dragShakePhase = 0;
    let dragSpringPos = 0;
    let dragSpringVel = 0;
    let squashPos = 0;
    let squashVel = 0;

    // Hiệu ứng chóng mặt sau khi lắc mạnh
    let dizzyTimeLeft = 0;
    let dizzyIntensity = 1;
    let dizzyAmount = 0;
    let dizzyPhase = 0;
    let dizzyActiveReported = false;

    // Hiệu ứng chọt (poke) & dỗi (pout)
    let pokeReact = 0;
    let pokeSide: -1 | 1 = 1;
    let hopPos = 0;
    let hopVel = 0;
    let poutTimeLeft = 0;
    let poutSide: -1 | 1 = 1;
    let poutAmount = 0;
    let poutPhase = 0;

    let afterCount = 0;
    let beforeCount = 0;
    let lastAdvanceAt = performance.now();

    const applyBodyTransform = () => {
        if (!hasTransform || !model.position) return;

        const dizzyNorm = clamp(dizzyAmount, 0, 1);
        const poutNorm = clamp(poutAmount, 0, 1);
        const awayDir = -poutSide;

        const patLeanDeg = patBodyLean * BODY_LEAN_MAX_DEG * patAmount;
        const shakePreviewDeg = Math.sin(dragShakePhase) * 2.2 * dragShakePreview * (1 - dizzyNorm);
        const dragLeanDeg = dragSpringPos * 5.2;
        const dizzySwayDeg = Math.sin(dizzyPhase * 3.1) * 4.8 * dizzyNorm;
        const poutLeanDeg =
            (awayDir * 2.1 + Math.sin(poutPhase * 5.2) * 0.55) * poutNorm * (1 - dizzyNorm);

        const totalDeg = clamp(
            patLeanDeg + dragLeanDeg + shakePreviewDeg + dizzySwayDeg + poutLeanDeg,
            -MAX_TOTAL_LEAN_DEG,
            MAX_TOTAL_LEAN_DEG
        );

        const theta = (totalDeg * Math.PI) / 180;
        if (!Number.isFinite(theta)) return;

        const pivotOffset = baseHeight * BODY_PIVOT_RATIO;
        const dizzyShiftX = Math.sin(dizzyPhase * 3.1) * 4.0 * dizzyNorm;
        const dizzyBobY = Math.abs(Math.sin(dizzyPhase * 3.1)) * 2.4 * dizzyNorm;
        const poutShiftX = awayDir * 2.4 * poutNorm * (1 - dizzyNorm);

        if (model.scale) {
            model.scale.x = baseScaleX * (1 - squashPos * 0.72);
            model.scale.y = baseScaleY * (1 + squashPos);
        }

        model.rotation = baseRotation + theta;
        model.position.x =
            baseX +
            pivotOffset * Math.sin(theta) +
            patBodyLean * BODY_SHIFT_X_PX * patAmount +
            dizzyShiftX +
            poutShiftX;
        model.position.y =
            baseY +
            pivotOffset * (1 - Math.cos(theta)) +
            pivotOffset * -squashPos +
            dizzyBobY +
            hopPos;
    };

    const advanceState = () => {
        const now = performance.now();
        if (now - lastAdvanceAt < 4) return;
        const dt = clamp((now - lastAdvanceAt) / 1000, 0, 0.1);
        lastAdvanceAt = now;

        elapsed += dt;

        // 1. Blend headpat, blush & nghiêng theo tay xoa
        patAmount = damp(patAmount, headpatActive ? 1 : 0, headpatActive ? 7.5 : 3.2, dt);
        blushAmount = damp(blushAmount, headpatActive ? 1 : 0, headpatActive ? 4.5 : 0.85, dt);
        headpatVelX = damp(headpatVelX, 0, 5.5, dt);

        const targetLean = headpatActive
            ? clamp(headpatStrokeX * 0.5 + headpatVelX * 0.65, -1, 1)
            : 0;
        patHeadLean = damp(patHeadLean, targetLean, headpatActive ? 10 : 5, dt);
        patBodyLean = damp(patBodyLean, targetLean, headpatActive ? 5.0 : 3.2, dt);

        // 2. Lò xo quán tính kéo thả, squash/stretch & nảy người khi bị chọt
        dragVelX = damp(dragVelX, 0, 5.5, dt);
        dragVelY = damp(dragVelY, 0, 6.0, dt);
        dragShakePreview = damp(dragShakePreview, 0, 3.2, dt);
        pokeReact = damp(pokeReact, 0, 5.2, dt);
        if (dragShakePreview > 0.08) {
            dragShakePhase += dt * (10 + dragShakePreview * 10);
        }

        const targetDragLean = clamp(-dragVelX / 680, -1.15, 1.15);
        const targetSquash = clamp(dragVelY / 16000, -0.025, 0.025);
        const steps = dt > 0.03 ? 3 : 1;
        const subDt = dt / steps;
        for (let s = 0; s < steps; s++) {
            const dragAccel = (targetDragLean - dragSpringPos) * 185 - dragSpringVel * 10.5;
            dragSpringVel += dragAccel * subDt;
            dragSpringPos = clamp(dragSpringPos + dragSpringVel * subDt, -1.45, 1.45);

            const squashAccel = (targetSquash - squashPos) * 165 - squashVel * 11.0;
            squashVel += squashAccel * subDt;
            squashPos = clamp(squashPos + squashVel * subDt, -0.055, 0.055);

            const hopAccel = -hopPos * 260 - hopVel * 18;
            hopVel += hopAccel * subDt;
            hopPos = clamp(hopPos + hopVel * subDt, -22, 10);
        }

        // 3. Chóng mặt sau khi dừng (xoa đầu giúp dịu nhanh hơn)
        if (dizzyTimeLeft > 0) {
            const calmBoost = headpatActive ? 2.1 : 1.0;
            dizzyTimeLeft = Math.max(0, dizzyTimeLeft - dt * calmBoost);
        }
        const isDizzy = dizzyTimeLeft > 0;
        if (isDizzy !== dizzyActiveReported) {
            dizzyActiveReported = isDizzy;
            onDizzyChange?.(isDizzy);
        }

        dizzyAmount = damp(dizzyAmount, isDizzy ? dizzyIntensity : 0, isDizzy ? 9.5 : 2.6, dt);
        const dizzyNorm = clamp(dizzyAmount, 0, 1);
        dizzyPhase += dt * (isDizzy ? 1.0 : Math.max(0.2, dizzyNorm));

        const starPreview = clamp((dragShakePreview - 0.6) / 0.4, 0, 1) * 0.68;
        const visualDizzy = clamp(Math.max(dizzyNorm, starPreview), 0, 1);
        if (
            Math.abs(visualDizzy - lastProgressSent) > 0.008 ||
            (visualDizzy === 0 && lastProgressSent !== 0)
        ) {
            lastProgressSent = visualDizzy;
            onDizzyProgress?.(visualDizzy);
        }

        // 4. Dỗi sau khi bị spam-click (xoa đầu giúp nguôi nhanh hơn)
        if (poutTimeLeft > 0) {
            const sootheBoost = headpatActive ? 2.4 : 1.0;
            poutTimeLeft = Math.max(0, poutTimeLeft - dt * sootheBoost);
        }
        const isPouting = poutTimeLeft > 0 && dizzyNorm < 0.35;
        if (isPouting !== angryActiveReported) {
            angryActiveReported = isPouting;
            onAngryChange?.(isPouting, poutSide);
        }

        poutAmount = damp(poutAmount, isPouting ? 1 : 0, isPouting ? 11.0 : 3.4, dt);
        const poutNorm = clamp(poutAmount, 0, 1);
        if (poutNorm > 0.01) {
            poutPhase += dt;
        }

        // 5. Nhịp thở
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

        // 6. Miệng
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

        // 7. Đảo mắt tự nhiên khi rảnh
        if (idleEnabled && !pointerActive && patAmount < 0.2 && dizzyNorm < 0.1 && poutNorm < 0.1) {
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

        // 8. Phối trộn look-at + headpat + poke + pout + quán tính kéo + chóng mặt
        const pokeWide = clamp(pokeReact * 1.35, 0, 1) * (1 - poutNorm * 0.85) * (1 - dizzyNorm);
        const gazeWeight = clamp(
            1 - patAmount * 0.78 - dizzyNorm * 0.9 - poutNorm * 0.82,
            0,
            1
        );
        const lookX = (pointerActive ? pointerX : 0) * gazeWeight;
        const lookY = (pointerActive ? pointerY : 0) * gazeWeight;

        const patBob = Math.sin(elapsed * 5.2) * 2.2 * patAmount;
        const patAngleX = HEAD_TURN_SIGN * patHeadLean * 14 * patAmount;
        const patAngleY = (-6.5 + patBob) * patAmount;
        const patAngleZ =
            HEAD_TILT_SIGN * (patHeadLean * 18 + Math.sin(elapsed * 2.6) * 1.8) * patAmount;

        const shakeWobbleX = Math.sin(dragShakePhase) * 10 * dragShakePreview * (1 - dizzyNorm);
        const shakeWobbleZ = Math.sin(dragShakePhase + 0.6) * 11 * dragShakePreview * (1 - dizzyNorm);

        const dragHeadX = HEAD_TURN_SIGN * (dragSpringPos * 15) + shakeWobbleX;
        const dragHeadZ = HEAD_TILT_SIGN * (dragSpringPos * 20) + shakeWobbleZ;

        const dizzyAngleX = Math.sin(dizzyPhase * 4.2) * 19 * dizzyNorm;
        const dizzyAngleY = Math.cos(dizzyPhase * 4.2) * 11 * dizzyNorm - 4 * dizzyNorm;
        const dizzyAngleZ = Math.sin(dizzyPhase * 3.1 + 0.7) * 20 * dizzyNorm;

        const flinchDir = -pokeSide;
        const pokeAngleX = HEAD_TURN_SIGN * flinchDir * 8.5 * pokeWide;
        const pokeAngleY = 5.5 * pokeWide;
        const pokeAngleZ = HEAD_TILT_SIGN * flinchDir * 7.5 * pokeWide;

        const awayDir = -poutSide;
        const poutAngleX = HEAD_TURN_SIGN * awayDir * 15 * poutNorm;
        const poutAngleY = (-4.0 + Math.sin(poutPhase * 6.0) * 1.4) * poutNorm;
        const poutAngleZ = HEAD_TILT_SIGN * awayDir * 9 * poutNorm;

        const targetAngleX =
            idleAngleX * (pointerActive ? 0.45 : 1) * gazeWeight +
            lookX * 18 +
            patAngleX +
            dragHeadX +
            dizzyAngleX +
            pokeAngleX +
            poutAngleX;
        const targetAngleY =
            idleAngleY * (pointerActive ? 0.45 : 1) * gazeWeight +
            lookY * 14 +
            talkNod +
            patAngleY +
            dizzyAngleY +
            pokeAngleY +
            poutAngleY;
        const targetAngleZ =
            idleAngleZ * gazeWeight +
            lookX * -4.5 +
            patAngleZ +
            dragHeadZ +
            dizzyAngleZ +
            pokeAngleZ +
            poutAngleZ;

        const targetBodyX =
            idleBodyX +
            lookX * 5.5 +
            patBodyLean * 6 * patAmount +
            dragSpringPos * 6 +
            awayDir * 5 * poutNorm;
        const targetBodyY = idleBodyY + lookY * 2.0;
        const targetBodyZ =
            idleBodyZ +
            lookX * -2.2 +
            patBodyLean * 7 * patAmount +
            dragSpringPos * 8 +
            Math.sin(dizzyPhase * 3.1) * 7 * dizzyNorm +
            awayDir * 6 * poutNorm;

        const baseEyeX = pointerActive ? lookX * 0.9 : saccadeTargetX - idleAngleX * 0.015;
        const baseEyeY = lerp(
            pointerActive ? lookY * 0.8 : saccadeTargetY - idleAngleY * 0.012,
            0.28,
            patAmount * 0.7
        );
        const eyeWithPoutX = lerp(baseEyeX, awayDir * 0.72, poutNorm);
        const eyeWithPoutY = lerp(baseEyeY, 0.14, poutNorm * 0.7);
        const spinX = Math.cos(dizzyPhase * 11.5) * 0.92;
        const spinY = Math.sin(dizzyPhase * 11.5) * 0.92;
        const targetEyeX = lerp(eyeWithPoutX, spinX, dizzyNorm);
        const targetEyeY = lerp(eyeWithPoutY, spinY, dizzyNorm);

        const baseBrowY =
            (idleEnabled ? (breathWave - 0.5) * 0.08 + idleAngleY * 0.012 : 0) +
            talkBrow +
            0.28 * patAmount +
            0.38 * pokeWide -
            0.28 * poutNorm;
        const targetBrowLY =
            baseBrowY + (-0.22 + Math.sin(dizzyPhase * 4.8) * 0.26) * dizzyNorm;
        const targetBrowRY =
            baseBrowY + (-0.22 - Math.sin(dizzyPhase * 4.8) * 0.26) * dizzyNorm;

        const activeEnergy = Math.max(patAmount, dizzyNorm, dragShakePreview, pokeWide, poutNorm);
        const angleRate = lerp(5.5, 15.5, activeEnergy);
        const tiltRate = lerp(4.5, 14.5, activeEnergy);
        const eyeRate = lerp(14, 28, Math.max(dizzyNorm, pokeWide));

        curAngleX = damp(curAngleX, targetAngleX, angleRate, dt);
        curAngleY = damp(curAngleY, targetAngleY, angleRate, dt);
        curAngleZ = damp(curAngleZ, targetAngleZ, tiltRate, dt);
        curBodyX = damp(curBodyX, targetBodyX, 4.5, dt);
        curBodyY = damp(curBodyY, targetBodyY, 3.5, dt);
        curBodyZ = damp(curBodyZ, targetBodyZ, 4.5, dt);
        curEyeX = damp(curEyeX, targetEyeX, eyeRate, dt);
        curEyeY = damp(curEyeY, targetEyeY, eyeRate, dt);
        curBrowLY = damp(curBrowLY, targetBrowLY, 7, dt);
        curBrowRY = damp(curBrowRY, targetBrowRY, 7, dt);

        // 9. Chớp mắt tự nhiên
        if ((patAmount > 0.25 || dizzyNorm > 0.2 || pokeWide > 0.2) && blinkPhase === "open") {
            blinkTimer = Math.max(blinkTimer, 1.2);
        } else if (idleEnabled || blinkPhase !== "open") {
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

        applyBodyTransform();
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
        writeBinding("browLY", curBrowLY);
        writeBinding("browRY", curBrowRY);
    };

    const applyFaceOverrideParams = () => {
        const dizzyNorm = clamp(dizzyAmount, 0, 1);
        const poutNorm = clamp(poutAmount, 0, 1);
        const pokeWide = clamp(pokeReact * 1.35, 0, 1) * (1 - poutNorm * 0.85) * (1 - dizzyNorm);
        const shakePanic = clamp((dragShakePreview - 0.35) / 0.65, 0, 1) * (1 - dizzyNorm);

        const dizzyEyeL = clamp(0.42 + Math.sin(dizzyPhase * 5.2) * 0.24, 0.14, 0.78);
        const dizzyEyeR = clamp(0.46 + Math.sin(dizzyPhase * 5.2 + 2.1) * 0.26, 0.14, 0.78);
        let eyeL = lerp(blinkValue, 0.12, shakePanic);
        let eyeR = lerp(blinkValue, 0.12, shakePanic);

        eyeL = lerp(eyeL, dizzyEyeL, dizzyNorm);
        eyeR = lerp(eyeR, dizzyEyeR, dizzyNorm);
        // Hơi nheo mắt giận dỗi khi đang phồng má
        eyeL = lerp(eyeL, 0.72, poutNorm * (1 - dizzyNorm));
        eyeR = lerp(eyeR, 0.72, poutNorm * (1 - dizzyNorm));
        // Mở to mắt khi giật mình bị chọt
        eyeL = lerp(eyeL, 1.0, pokeWide);
        eyeR = lerp(eyeR, 1.0, pokeWide);

        const patEyeMix = clamp(
            patAmount * 1.35 * (1 - dizzyNorm * 0.65) * (1 - poutNorm * 0.8),
            0,
            1
        );
        const eyeLOpen = lerp(eyeL, PAT_EYE_OPEN_TARGET, patEyeMix);
        const eyeROpen = lerp(eyeR, PAT_EYE_OPEN_TARGET, patEyeMix);

        const smileBlend = clamp(
            patAmount * 1.25 * (1 - dizzyNorm * 0.6) * (1 - poutNorm * 0.85),
            0,
            1
        );
        const isTalking = testSpeaking || externalMouth !== null;
        const baseMouthForm = isTalking
            ? Math.max(0.25, patAmount * 0.9)
            : lerp(0.12, 1.0, patAmount);
        const poutMouthForm = lerp(baseMouthForm, -0.68, poutNorm * (isTalking ? 0.35 : 1));
        const pokeMouthForm = lerp(poutMouthForm, -0.22, pokeWide * (isTalking ? 0.25 : 1));
        const dizzyMouthForm = -0.45 + Math.sin(dizzyPhase * 4.5) * 0.2;
        const mouthForm = lerp(
            pokeMouthForm,
            isTalking ? Math.max(-0.15, dizzyMouthForm * 0.5) : dizzyMouthForm,
            dizzyNorm
        );

        const mouthOpenFinal = isTalking
            ? curMouth
            : Math.max(
                curMouth * (1 - poutNorm),
                clamp(0.2 + Math.sin(dizzyPhase * 6.5) * 0.14, 0.04, 0.38) * dizzyNorm,
                0.16 * shakePanic,
                0.34 * pokeWide
            );

        const effectiveBlush = Math.max(
            blushAmount,
            dizzyNorm * 0.6,
            shakePanic * 0.35,
            poutNorm * 0.55,
            pokeWide * 0.32
        );
        const browAngle = clamp(-0.55 * dizzyNorm - 0.65 * poutNorm, -1, 1);

        writeBinding("eyeLOpen", eyeLOpen);
        writeBinding("eyeROpen", eyeROpen);
        writeNormalized01("eyeLSmile", smileBlend);
        writeNormalized01("eyeRSmile", smileBlend);
        writeNormalized01("blush", effectiveBlush);
        writeNormalized01("wideEyes", pokeWide);
        writeNormalized01("puffyCheeks", poutNorm * (1 - dizzyNorm * 0.7));
        if (bindings.browLAngle) writeBinding("browLAngle", browAngle);
        if (bindings.browRAngle) writeBinding("browRAngle", browAngle);
        writeBinding("mouthOpenY", mouthOpenFinal);
        writeBinding("mouthForm", mouthForm);
    };

    const onAfterMotionUpdate = () => {
        afterCount++;
        advanceState();
        applyPoseParams();
    };

    const onBeforeModelUpdate = () => {
        beforeCount++;
        advanceState();
        applyPoseParams();
        applyFaceOverrideParams();
    };

    const onTicker = () => {
        if (afterCount === 0 && beforeCount === 0) {
            advanceState();
            applyPoseParams();
            applyFaceOverrideParams();
        }
    };

    internal?.on?.("afterMotionUpdate", onAfterMotionUpdate);
    internal?.on?.("beforeModelUpdate", onBeforeModelUpdate);
    ticker.add(onTicker);

    const triggerPout = (durationSec = 3.8, side: -1 | 1 = 1) => {
        poutSide = side;
        poutTimeLeft = Math.max(poutTimeLeft, clamp(durationSec, 0.8, 8));
        if (angryActiveReported) {
            onAngryPulse?.();
        }
    };

    const controller: NaturalMotionController = {
        setIdleEnabled(enabled: boolean) {
            idleEnabled = enabled;
        },
        setTestSpeaking(speaking: boolean) {
            testSpeaking = speaking;
        },
        setMouthOpen(value: number | null) {
            externalMouth = value;
        },
        setLookAt(nx: number, ny: number) {
            pointerX = clamp(nx, -1, 1);
            pointerY = clamp(ny, -1, 1);
            pointerActive = true;
        },
        setHeadpat(active: boolean, strokeX = 0, strokeVelX = 0) {
            headpatActive = active;
            headpatStrokeX = clamp(strokeX, -1, 1);
            headpatVelX = active ? clamp(strokeVelX, -1, 1) : 0;
            if (active !== headpatActiveReported) {
                headpatActiveReported = active;
                onHeadpatChange?.(active);
            }
        },
        pushDragVelocity(vx: number, vy: number, shakePreview = 0) {
            dragVelX = lerp(dragVelX, clamp(vx, -2600, 2600), 0.55);
            dragVelY = lerp(dragVelY, clamp(vy, -2600, 2600), 0.55);
            dragShakePreview = Math.max(dragShakePreview, clamp(shakePreview, 0, 1));
        },
        notifyDragStop(dropSpeed = 0) {
            if (dropSpeed > 220) {
                squashVel -= clamp(dropSpeed / 2000, 0.14, 0.5);
            }
            dragSpringVel += clamp(-dragVelX / 240, -3.5, 3.5);
            dragVelX *= 0.4;
            dragVelY *= 0.4;
        },
        triggerDizzy(durationSec = 3.2, intensity = 1) {
            dizzyTimeLeft = Math.max(dizzyTimeLeft, clamp(durationSec, 0.6, 8));
            dizzyIntensity = clamp(intensity, 0.4, 1);
        },
        clearDizzy() {
            dizzyTimeLeft = 0;
            dizzyAmount = 0;
            if (dizzyActiveReported) {
                dizzyActiveReported = false;
                onDizzyChange?.(false);
            }
        },
        triggerPoke(side: -1 | 1 = 1, escalate = false) {
            pokeSide = side;
            hopVel = Math.min(hopVel, escalate ? -145 : -175);
            squashVel += escalate ? 0.18 : 0.22;
            dragSpringVel += -side * (escalate ? 1.15 : 1.45);
            if (escalate) {
                pokeReact = 0.42;
                triggerPout(3.8, side);
            } else {
                pokeReact = 1.0;
            }
        },
        triggerPout,
        clearPout() {
            poutTimeLeft = 0;
            poutAmount = 0;
            if (angryActiveReported) {
                angryActiveReported = false;
                onAngryChange?.(false, poutSide);
            }
        },
        triggerBlink(double = false) {
            pendingDoubleBlink = double;
            blinkPhase = "closing";
        },
        getParameterIds() {
            return parameterIds;
        },
        destroy() {
            internal?.off?.("afterMotionUpdate", onAfterMotionUpdate);
            internal?.off?.("beforeModelUpdate", onBeforeModelUpdate);
            ticker.remove(onTicker);
            if (headpatActiveReported) {
                headpatActiveReported = false;
                onHeadpatChange?.(false);
            }
            if (angryActiveReported) {
                angryActiveReported = false;
                onAngryChange?.(false, poutSide);
            }
            if (hasTransform && model.position) {
                model.rotation = baseRotation;
                model.position.x = baseX;
                model.position.y = baseY;
            }
            if (model.scale) {
                model.scale.x = baseScaleX;
                model.scale.y = baseScaleY;
            }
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