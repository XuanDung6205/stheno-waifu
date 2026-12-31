import type { Ticker } from "pixi.js";
import {
    createIdleDirector,
    type IdleActionName,
    type IdleDirectorState,
    type IdleVfxEvent,
} from "./idleDirector";
import { bindCtrlWheelZoom, createZoomController } from "./zoomController";
import type { AssistantState } from "../types/quickMenu";

interface CoreModelLike {
    getParameterCount?: () => number;
    getParameterId?: (index: number) => unknown;
    getParameterMinimumValue?: (index: number) => number;
    getParameterMaximumValue?: (index: number) => number;
    getParameterValueByIndex?: (index: number) => number;
    setParameterValueByIndex?: (index: number, value: number) => void;
    setParameterValueById?: (id: string, value: number) => void;
    getPartCount?: () => number;
    getPartId?: (index: number) => unknown;
    setPartOpacityByIndex?: (index: number, opacity: number) => void;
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
    /** Giá trị 0..1 để hiện/ẩn dấu ba chấm suy nghĩ (...) trực tiếp trên DOM */
    onThinkingProgress?: (level: number) => void;
    onHeadpatChange?: (active: boolean) => void;
    /** Gọi khi bật/tắt trạng thái dỗi (side: phía bị chọt -1 = trái, 1 = phải) */
    onAngryChange?: (active: boolean, side: -1 | 1) => void;
    /** Gọi khi bị spam-click tiếp trong lúc đang dỗi để nảy lại dấu 💢 */
    onAngryPulse?: () => void;
    /** Gọi khi hoạt ảnh rảnh rỗi phát VFX (?, ♪, ..., ✦, !, tim bé, Zzz) */
    onIdleVfx?: (event: IdleVfxEvent) => void;
    onZoomSparkle?: (side: -1 | 1) => void;
    /** Báo mỗi khi scale/độ lệch đầu thay đổi (tiện đẩy VFX bám đầu khi thu nhỏ) */
    onZoomFrame?: (zoom: number, headDeltaY: number, offsetY: number) => void;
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
    isPouting: () => boolean;
    triggerIdleAction: (action: IdleActionName, durationSec?: number) => void;
    wakeUp: () => void;
    getIdleState: () => IdleDirectorState;
    triggerBlink: (double?: boolean) => void;
    triggerStarEyes: (durationSec?: number) => void;
    setMusicEnabled: (enabled: boolean) => void;
    setMusicBands: (bands: ArrayLike<number> | null) => void;
    setAssistantState: (state: AssistantState) => void;
    getParameterIds: () => string[];
    destroy: () => void;
    setZoom: (scale: number, immediate?: boolean) => void;
    scaleZoomBy: (factor: number) => void;
    resetZoom: () => void;
    getZoom: () => { current: number; target: number };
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
const MAX_TOTAL_LEAN_DEG = 8.5;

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
    whiteEyes: ["biaoqing2"],
    tongueOut: ["Param40"],
    mouthSurprise: ["biaoqingzui1"],
    mouthCaret: ["biaoqingzui2"],
    eyeTense: ["biaoqing4"],
    eyeLayer6: ["biaoqing6"], // layer phụ dùng chung cho mắt căng / mắt hạt đậu
    starEyes: ["biaoqing5"],
    heartEyes: ["biaoqing7"],
    shadow: ["yinxian"],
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
    const onThinkingProgress = options?.onThinkingProgress;
    const onHeadpatChange = options?.onHeadpatChange;
    const onAngryChange = options?.onAngryChange;
    const onAngryPulse = options?.onAngryPulse;
    const zoom = createZoomController({
        min: 0.4,
        max: 1.65,
        onSparkle: options?.onZoomSparkle,
    });
    const unbindZoomInput = bindCtrlWheelZoom(zoom);

    let lastReportedZoom = -1;
    let lastThinkingProgressSent = -1;
    let lastProgressSent = -1;
    let headpatActiveReported = false;
    let headpatStartedAt = -Infinity;
    let angryActiveReported = false;

    // Khởi tạo bộ điều phối hoạt ảnh rảnh rỗi
    const idleDirector = createIdleDirector({
        napAfterDayMs: 6 * 60 * 1000,
        napAfterNightMs: 3 * 60 * 1000,
        onVfx: options?.onIdleVfx,
    });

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
    let mouthPartIndex: number | null = null;
    if (core?.getPartCount && core.getPartId) {
        const partCount = core.getPartCount();
        for (let i = 0; i < partCount; i++) {
            const id = extractIdString(core.getPartId(i));
            if (id === "PARTS_01_MOUTH_001") {
                mouthPartIndex = i;
                break;
            }
        }
    }
    console.info("[Stheno] Mouth part PARTS_01_MOUTH_001 index:", mouthPartIndex);

    const writeMouthPartOpacity = (opacity: number) => {
        if (!core?.setPartOpacityByIndex || mouthPartIndex === null || !Number.isFinite(opacity)) {
            return;
        }
        core.setPartOpacityByIndex(mouthPartIndex, clamp(opacity, 0, 1));
    };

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

    // Dùng cho param bật/tắt có min = -1 (như biaoqing2) để amount = 0 trả đúng về -1
    const writeRange01 = (key: LogicalParam, amount: number) => {
        const binding = bindings[key];
        if (!binding || !Number.isFinite(amount)) return;
        writeBinding(key, lerp(binding.min, binding.max, clamp(amount, 0, 1)));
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

    // Hiệu ứng chọt (poke), dỗi (pout) & giật mình tỉnh dậy (wakeReact)
    let pokeReact = 0;
    let wakeReact = 0;
    let pokeSide: -1 | 1 = 1;
    let hopPos = 0;
    let hopVel = 0;
    let poutTimeLeft = 0;
    let poutSide: -1 | 1 = 1;
    let poutAmount = 0;
    let poutPhase = 0;

    // Pose hoạt ảnh rảnh rỗi hiện tại
    let curIdlePose = idleDirector.update(0, false, false);
    let curSlumpY = 0;
    let curIdleRollDeg = 0;

    let afterCount = 0;
    let beforeCount = 0;
    let lastAdvanceAt = performance.now();

    // Trạng thái AI: đang nghĩ (thinking) & mặt đơ mất kết nối (disconnected)
    let assistantState: AssistantState = "idle";
    let thinkAmount = 0;
    let thinkPhase = 0;
    let blankAmount = 0;
    let blankPhase = 0;
    let headpatHoldSec = 0;
    let heartEyeAmount = 0;
    let pokeExprTimeLeft = 0;
    let pokeExprAmount = 0;
    let starEyeTimeLeft = 0;
    let starEyeAmount = 0;
    // Hiệu ứng nhún nhảy theo nhạc (từ 24 dải tần stheno://audio-bands)
    let musicEnabled = true;
    let musicRawBass = 0;
    let musicRawMid = 0;
    let musicRawEnergy = 0;
    let lastMusicInputAt = -Infinity;
    let musicBass = 0;
    let musicBassAvg = 0;
    let musicPrevBass = 0;
    let musicEnergy = 0;
    let lastBeatAt = 0;
    let musicBeatDir: -1 | 1 = 1;
    let musicDip = 0;
    let musicNodPulse = 0;
    let musicSwayTarget = 0;
    let musicSway = 0;
    let musicDancePrio = 0;
    let musicDanceW = 0;

    const triggerWakePulse = (strength = 1) => {
        wakeReact = Math.max(wakeReact, clamp(strength, 0.35, 1));
        hopVel = Math.min(hopVel, -115 * strength);
        squashVel += 0.14 * strength;
        blinkTimer = Math.min(blinkTimer, 0.32);
        pendingDoubleBlink = true;
    };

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

        const statePrio = clamp(
            1 - Math.max(patAmount, dizzyNorm, poutNorm, pokeReact, wakeReact, dragShakePreview),
            0,
            1
        );
        const thinkNorm = clamp(thinkAmount, 0, 1) * statePrio;
        const blankNorm = clamp(blankAmount, 0, 1) * statePrio * (1 - thinkNorm);
        const thinkRollDeg = (2.0 + Math.sin(thinkPhase * 1.0) * 1.0) * thinkNorm;
        const blankRollDeg = -1.8 * blankNorm;
        const blankSlumpY = 4.5 * blankNorm;

        const totalDeg = clamp(
            patLeanDeg +
            dragLeanDeg +
            shakePreviewDeg +
            dizzySwayDeg +
            poutLeanDeg +
            curIdleRollDeg +
            thinkRollDeg +
            blankRollDeg,
            -MAX_TOTAL_LEAN_DEG,
            MAX_TOTAL_LEAN_DEG
        );

        const theta = (totalDeg * Math.PI) / 180;
        if (!Number.isFinite(theta)) return;

        const zoomScale = zoom.getCurrent();
        const zoomOffsetY = zoom.getOffsetY(baseHeight);
        const pivotOffset = baseHeight * zoomScale * BODY_PIVOT_RATIO;

        const dizzyShiftX = Math.sin(dizzyPhase * 3.1) * 4.0 * dizzyNorm * zoomScale;
        const dizzyBobY = Math.abs(Math.sin(dizzyPhase * 3.1)) * 2.4 * dizzyNorm * zoomScale;
        const poutShiftX = awayDir * 2.4 * poutNorm * (1 - dizzyNorm) * zoomScale;

        if (model.scale) {
            model.scale.x = baseScaleX * zoomScale * (1 - squashPos * 0.72);
            model.scale.y = baseScaleY * zoomScale * (1 + squashPos);
        }

        model.rotation = baseRotation + theta;
        model.position.x =
            baseX +
            pivotOffset * Math.sin(theta) +
            patBodyLean * BODY_SHIFT_X_PX * patAmount * zoomScale +
            dizzyShiftX +
            poutShiftX;
        model.position.y =
            baseY +
            zoomOffsetY +
            pivotOffset * (1 - Math.cos(theta)) +
            pivotOffset * -squashPos +
            dizzyBobY +
            (hopPos + curSlumpY + blankSlumpY) * zoomScale;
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
        headpatHoldSec = headpatActive ? headpatHoldSec + dt : 0;

        const targetLean = headpatActive
            ? clamp(headpatStrokeX * 0.5 + headpatVelX * 0.65, -1, 1)
            : 0;
        patHeadLean = damp(patHeadLean, targetLean, headpatActive ? 10 : 5, dt);
        patBodyLean = damp(patBodyLean, targetLean, headpatActive ? 5.0 : 3.2, dt);

        // 2. Cập nhật bộ điều phối hoạt ảnh rảnh rỗi
        const isBusyTalking = testSpeaking || externalMouth !== null;
        const canRunIdle =
            !headpatActive &&
            patAmount < 0.08 &&
            dizzyTimeLeft <= 0 &&
            dizzyAmount < 0.08 &&
            dragShakePreview < 0.08 &&
            poutTimeLeft <= 0 &&
            poutAmount < 0.08 &&
            pokeReact < 0.08 &&
            thinkAmount < 0.08 &&
            blankAmount < 0.08 &&
            !isBusyTalking;
        curIdlePose = idleDirector.update(dt, canRunIdle, idleEnabled);
        if (curIdlePose.hopImpulse !== 0) {
            hopVel = Math.min(hopVel, curIdlePose.hopImpulse);
        }
        if (curIdlePose.squashImpulse !== 0) {
            squashVel += curIdlePose.squashImpulse;
        }
        if (curIdlePose.wantsDoubleBlink) {
            pendingDoubleBlink = true;
            blinkPhase = "closing";
        }

        // 3. Lò xo quán tính kéo thả, squash/stretch & nảy người
        dragVelX = damp(dragVelX, 0, 5.5, dt);
        dragVelY = damp(dragVelY, 0, 6.0, dt);
        dragShakePreview = damp(dragShakePreview, 0, 3.2, dt);
        pokeReact = damp(pokeReact, 0, 5.2, dt);
        wakeReact = damp(wakeReact, 0, 4.4, dt);
        if (dragShakePreview > 0.08) {
            dragShakePhase += dt * (10 + dragShakePreview * 10);
        }

        const targetDragLean = clamp(-dragVelX / 680, -1.15, 1.15);
        const targetSquash = clamp(dragVelY / 16000, -0.025, 0.025) + curIdlePose.squashOffset;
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

        // 4. Chóng mặt sau khi dừng (xoa đầu giúp dịu nhanh hơn)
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

        // 5. Dỗi sau khi bị spam-click (xoa đầu giúp nguôi nhanh hơn)
        if (poutTimeLeft > 0) {
            const sootheBoost = headpatActive ? 2.4 : 1.0;
            poutTimeLeft = Math.max(0, poutTimeLeft - dt * sootheBoost);
        }
        const isPouting = poutTimeLeft > 0 && dizzyNorm < 0.35;
        if (isPouting !== angryActiveReported) {
            const wasAngry = angryActiveReported;
            angryActiveReported = isPouting;
            onAngryChange?.(isPouting, poutSide);
            if (wasAngry && !isPouting) {
                idleDirector.notePoutEnded();
            }
        }

        poutAmount = damp(poutAmount, isPouting ? 1 : 0, isPouting ? 11.0 : 3.4, dt);
        const poutNorm = clamp(poutAmount, 0, 1);
        if (poutNorm > 0.01) {
            poutPhase += dt;
        }

        // 6. Nhịp thở (nối mượt với nhịp thở ngáp/vươn vai/hắt xì/thở dài/ngủ gật)
        // Blend trạng thái AI (tự nhả khi đang nói hoặc có tương tác vật lý)
        const thinkTarget = assistantState === "thinking" && !isBusyTalking ? 1 : 0;
        const blankTarget = assistantState === "disconnected" && !isBusyTalking ? 1 : 0;
        thinkAmount = damp(thinkAmount, thinkTarget, thinkTarget ? 7.0 : 5.0, dt);
        blankAmount = damp(blankAmount, blankTarget, blankTarget ? 6.0 : 4.2, dt);
        if (thinkAmount > 0.01) thinkPhase += dt;
        if (blankAmount > 0.01) blankPhase += dt;
        if (pokeExprTimeLeft > 0) {
            pokeExprTimeLeft = Math.max(0, pokeExprTimeLeft - dt);
        }
        if (starEyeTimeLeft > 0) {
            starEyeTimeLeft = Math.max(0, starEyeTimeLeft - dt);
        }

        const heartTarget =
            headpatActive && headpatHoldSec >= 2.0 && dizzyNorm < 0.25 && poutNorm < 0.2
                ? 1
                : 0;
        const pokeExprTarget = pokeExprTimeLeft > 0 && dizzyNorm < 0.25 ? 1 : 0;
        const starTarget =
            starEyeTimeLeft > 0 && dizzyNorm < 0.2 && poutNorm < 0.2 && !headpatActive
                ? 1
                : 0;

        heartEyeAmount = damp(heartEyeAmount, heartTarget, heartTarget ? 7.5 : 5.5, dt);
        pokeExprAmount = damp(pokeExprAmount, pokeExprTarget, pokeExprTarget ? 18.0 : 9.0, dt);
        starEyeAmount = damp(starEyeAmount, starTarget, starTarget ? 9.0 : 5.0, dt);

        const statePriority = clamp(
            1 - Math.max(patAmount, dizzyNorm, poutNorm, pokeReact, wakeReact, dragShakePreview),
            0,
            1
        );
        const thinkW = clamp(thinkAmount, 0, 1) * statePriority;
        const blankW = clamp(blankAmount, 0, 1) * statePriority * (1 - thinkW);
        if (
            Math.abs(thinkW - lastThinkingProgressSent) > 0.01 ||
            (thinkW === 0 && lastThinkingProgressSent !== 0)
        ) {
            lastThinkingProgressSent = thinkW;
            onThinkingProgress?.(thinkW);
        }

        const baseBreathWave = idleEnabled ? (Math.sin(elapsed * 1.55) + 1) * 0.5 : 0.5;
        const targetBreath = lerp(
            lerp(baseBreathWave, curIdlePose.breathTarget, curIdlePose.breathMix),
            0.35 + Math.sin(blankPhase * 0.7) * 0.06,
            blankW
        );
        curBreath = damp(curBreath, targetBreath, 7.5, dt);
        curSlumpY = damp(curSlumpY, curIdlePose.slumpY, 4.5, dt);
        curIdleRollDeg = damp(curIdleRollDeg, curIdlePose.bodyRollDeg, 4.8, dt);

        const tHead = elapsed;
        const tBody = elapsed - 0.55;

        let idleAngleX = 0;
        let idleAngleY = 0;
        let idleAngleZ = 0;
        let idleBodyX = 0;
        let idleBodyY = 0;
        let idleBodyZ = 0;

        if (idleEnabled) {
            const idleDamp = clamp(1 - curIdlePose.blend * 0.72, 0.25, 1);
            idleAngleX =
                (Math.sin(tHead * 0.43) * 6.5 +
                    Math.sin(tHead * 0.91 + 1.4) * 3.0 +
                    Math.sin(tHead * 1.67 + 0.5) * 1.2) *
                idleDamp;
            idleAngleY =
                (Math.sin(tHead * 0.57 + 0.8) * 3.8 +
                    Math.sin(tHead * 1.21 + 2.1) * 1.6 +
                    (baseBreathWave - 0.5) * 2.2) *
                idleDamp;
            idleAngleZ =
                (Math.sin(tHead * 0.37 + 2.3) * 4.5 + Math.sin(tHead * 0.83 + 0.4) * 2.0) * idleDamp;

            idleBodyX =
                (Math.sin(tBody * 0.43) * 2.8 + Math.sin(tBody * 0.91 + 1.4) * 1.1) * idleDamp;
            idleBodyY = (curBreath - 0.5) * 2.4;
            idleBodyZ =
                (Math.sin(tBody * 0.37 + 2.3) * 2.2 + Math.sin(tBody * 0.79) * 0.8) * idleDamp;
        }

        // 7. Miệng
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

        // 8. Đảo mắt tự nhiên khi rảnh
        if (
            idleEnabled &&
            !pointerActive &&
            patAmount < 0.2 &&
            dizzyNorm < 0.1 &&
            poutNorm < 0.1 &&
            thinkW < 0.1 &&
            blankW < 0.1 &&
            curIdlePose.blend < 0.15
        ) {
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

        // 9. Phối trộn look-at + headpat + poke + pout + quán tính kéo + chóng mặt + fidget
        const pokeWide = clamp(pokeReact * 1.35, 0, 1) * (1 - poutNorm * 0.85) * (1 - dizzyNorm);
        const wakeWide = clamp(wakeReact * 0.95, 0, 1) * (1 - poutNorm) * (1 - dizzyNorm);
        const gazeWeight = clamp(
            1 -
            patAmount * 0.78 -
            dizzyNorm * 0.9 -
            poutNorm * 0.82 -
            thinkW * 0.98 -
            blankW * 0.98 -
            curIdlePose.gazeSuppress,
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
        const pokeAngleY = 5.5 * pokeWide + 4.0 * wakeWide;
        const pokeAngleZ = HEAD_TILT_SIGN * flinchDir * 7.5 * pokeWide;

        const awayDir = -poutSide;
        const poutAngleX = HEAD_TURN_SIGN * awayDir * 15 * poutNorm;
        const poutAngleY = (-4.0 + Math.sin(poutPhase * 6.0) * 1.4) * poutNorm;
        const poutAngleZ = HEAD_TILT_SIGN * awayDir * 9 * poutNorm;

        // Thinking: nghiêng đầu, hơi xoay & ngẩng nhẹ | Disconnected: gục nhẹ, nghiêng đơ
        const thinkAngleX = HEAD_TURN_SIGN * (11.5 + Math.sin(thinkPhase * 0.85) * 3.0) * thinkW;
        const thinkAngleY = (8.5 + Math.sin(thinkPhase * 1.25) * 2.0) * thinkW;
        const thinkAngleZ = HEAD_TILT_SIGN * (15.5 + Math.sin(thinkPhase * 1.05) * 2.2) * thinkW;
        const blankAngleY = -5.5 * blankW;
        const blankAngleZ = HEAD_TILT_SIGN * (-4.5 + Math.sin(blankPhase * 0.55) * 0.8) * blankW;

        const targetAngleX =
            idleAngleX * (pointerActive ? 0.45 : 1) * gazeWeight +
            lookX * 28 +
            patAngleX +
            dragHeadX +
            dizzyAngleX +
            pokeAngleX +
            poutAngleX +
            thinkAngleX +
            curIdlePose.angleX;
        const targetAngleY =
            idleAngleY * (pointerActive ? 0.45 : 1) * gazeWeight +
            lookY * 22 +
            talkNod +
            patAngleY +
            dizzyAngleY +
            pokeAngleY +
            poutAngleY +
            thinkAngleY +
            blankAngleY +
            curIdlePose.angleY;
        const targetAngleZ =
            idleAngleZ * gazeWeight +
            lookX * -7 +
            patAngleZ +
            dragHeadZ +
            dizzyAngleZ +
            pokeAngleZ +
            poutAngleZ +
            thinkAngleZ +
            blankAngleZ +
            curIdlePose.angleZ;

        const bodyIdleScale = 1 - blankW * 0.88;
        const targetBodyX =
            idleBodyX * bodyIdleScale +
            lookX * 14 +
            patBodyLean * 6 * patAmount +
            dragSpringPos * 6 +
            awayDir * 5 * poutNorm +
            3.2 * thinkW +
            curIdlePose.bodyX;
        const targetBodyY =
            idleBodyY * bodyIdleScale + lookY * 5.5 - 1.5 * blankW + curIdlePose.bodyY;
        const targetBodyZ =
            idleBodyZ * bodyIdleScale +
            lookX * -5.5 +
            patBodyLean * 7 * patAmount +
            dragSpringPos * 8 +
            Math.sin(dizzyPhase * 3.1) * 7 * dizzyNorm +
            awayDir * 6 * poutNorm +
            (5.0 + Math.sin(thinkPhase * 0.9) * 1.0) * thinkW -
            2.5 * blankW +
            curIdlePose.bodyZ;

        const baseEyeX = pointerActive ? lookX * 1.15 : saccadeTargetX - idleAngleX * 0.015;
        const baseEyeY = lerp(
            pointerActive ? lookY * 1.05 : saccadeTargetY - idleAngleY * 0.012,
            0.28,
            patAmount * 0.7
        );
        const eyeWithIdleX = baseEyeX + curIdlePose.eyeBallX;
        const eyeWithIdleY = baseEyeY + curIdlePose.eyeBallY;
        const thinkEyeX = 0.72 + Math.sin(thinkPhase * 0.75) * 0.14;
        const thinkEyeY = 0.68 + Math.cos(thinkPhase * 0.9) * 0.08;
        const eyeWithStateX = lerp(lerp(eyeWithIdleX, thinkEyeX, thinkW), 0, blankW);
        const eyeWithStateY = lerp(lerp(eyeWithIdleY, thinkEyeY, thinkW), -0.05, blankW);
        const eyeWithPoutX = lerp(eyeWithStateX, awayDir * 0.72, poutNorm);
        const eyeWithPoutY = lerp(eyeWithStateY, 0.14, poutNorm * 0.7);
        const spinX = Math.cos(dizzyPhase * 11.5) * 0.92;
        const spinY = Math.sin(dizzyPhase * 11.5) * 0.92;
        const targetEyeX = lerp(eyeWithPoutX, spinX, dizzyNorm);
        const targetEyeY = lerp(eyeWithPoutY, spinY, dizzyNorm);

        const baseBrowY =
            (idleEnabled ? (baseBreathWave - 0.5) * 0.08 + idleAngleY * 0.012 : 0) +
            talkBrow +
            0.28 * patAmount +
            0.38 * pokeWide +
            0.26 * wakeWide -
            0.28 * poutNorm;
        const targetBrowLY =
            baseBrowY +
            curIdlePose.browLY -
            0.42 * thinkW -
            0.30 * blankW +
            (-0.22 + Math.sin(dizzyPhase * 4.8) * 0.26) * dizzyNorm;
        const targetBrowRY =
            baseBrowY +
            curIdlePose.browRY +
            0.34 * thinkW -
            0.30 * blankW +
            (-0.22 - Math.sin(dizzyPhase * 4.8) * 0.26) * dizzyNorm;

        const activeEnergy = Math.max(
            patAmount,
            dizzyNorm,
            dragShakePreview,
            pokeWide,
            wakeWide,
            poutNorm,
            thinkW * 0.85,
            blankW * 0.7,
            curIdlePose.blend * 0.65
        );
        const angleRate = lerp(5.5, 16.5, activeEnergy);
        const tiltRate = lerp(4.5, 15.5, activeEnergy);
        const eyeRate = lerp(14, 28, Math.max(dizzyNorm, pokeWide, wakeWide));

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

        // 10. Chớp mắt tự nhiên
        if (
            (patAmount > 0.25 ||
                dizzyNorm > 0.2 ||
                pokeWide > 0.2 ||
                blankW > 0.25 ||
                curIdlePose.eyeOpenMix > 0.55) &&
            blinkPhase === "open"
        ) {
            blinkTimer = Math.max(blinkTimer, 1.2);
        } else if (idleEnabled || blinkPhase !== "open") {
            switch (blinkPhase) {
                case "open":
                    blinkValue = 1;
                    blinkTimer -= dt;
                    if (blinkTimer <= 0) {
                        blinkPhase = "closing";
                        pendingDoubleBlink = pendingDoubleBlink || Math.random() < 0.18;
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

        const zoomScale = zoom.step(dt);
        if (hasTransform && Math.abs(zoomScale - lastReportedZoom) > 0.0005) {
            lastReportedZoom = zoomScale;
            options?.onZoomFrame?.(
                zoomScale,
                zoom.getHeadDeltaY(baseHeight),
                zoom.getOffsetY(baseHeight)
            );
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
        const wakeWide = clamp(wakeReact * 0.85, 0, 1) * (1 - poutNorm) * (1 - dizzyNorm);
        const shakePanic = clamp((dragShakePreview - 0.35) / 0.65, 0, 1) * (1 - dizzyNorm);

        const idlePriority = clamp(
            1 - patAmount - dizzyNorm - poutNorm - pokeWide - shakePanic,
            0,
            1
        );
        const statePriority = clamp(
            1 - patAmount - dizzyNorm - poutNorm - pokeWide - wakeWide - shakePanic,
            0,
            1
        );
        const thinkW = clamp(thinkAmount, 0, 1) * statePriority;
        const blankW = clamp(blankAmount, 0, 1) * statePriority * (1 - thinkW);
        const effectiveIdlePriority = idlePriority * (1 - Math.max(thinkW, blankW));
        const tenseEyeW = clamp(pokeExprAmount * (1 - dizzyNorm), 0, 1);
        const heartEyeW = clamp(
            heartEyeAmount * (1 - dizzyNorm) * (1 - poutNorm) * (1 - tenseEyeW),
            0,
            1
        );
        const starEyeW = clamp(
            starEyeAmount * (1 - dizzyNorm) * (1 - poutNorm) * (1 - tenseEyeW) * (1 - heartEyeW),
            0,
            1
        );
        const whiteEyeW = clamp(
            blankW * (1 - tenseEyeW) * (1 - heartEyeW) * (1 - starEyeW),
            0,
            1
        );
        const shadowW = clamp(poutNorm * (1 - dizzyNorm * 0.7), 0, 1);

        const wideMix = Math.max(
            pokeWide,
            wakeWide * 0.72,
            curIdlePose.wideEyes * effectiveIdlePriority
        );

        const dizzyEyeL = clamp(0.42 + Math.sin(dizzyPhase * 5.2) * 0.24, 0.14, 0.78);
        const dizzyEyeR = clamp(0.46 + Math.sin(dizzyPhase * 5.2 + 2.1) * 0.26, 0.14, 0.78);
        let eyeL = lerp(blinkValue, curIdlePose.eyeOpen, curIdlePose.eyeOpenMix * effectiveIdlePriority);
        let eyeR = lerp(blinkValue, curIdlePose.eyeOpen, curIdlePose.eyeOpenMix * effectiveIdlePriority);

        // Thinking: hơi nheo suy tư (vẫn chớp mắt) | Disconnected: mí sụp lệch nhau kiểu đơ hài hài
        eyeL = lerp(eyeL, eyeL * 0.56, thinkW);
        eyeR = lerp(eyeR, eyeR * 0.64, thinkW);
        eyeL = lerp(eyeL, 0.92, blankW);
        eyeR = lerp(eyeR, 0.92, blankW);

        eyeL = lerp(eyeL, 0.12, shakePanic);
        eyeR = lerp(eyeR, 0.12, shakePanic);
        eyeL = lerp(eyeL, dizzyEyeL, dizzyNorm);
        eyeR = lerp(eyeR, dizzyEyeR, dizzyNorm);
        eyeL = lerp(eyeL, 0.72, poutNorm * (1 - dizzyNorm));
        eyeR = lerp(eyeR, 0.72, poutNorm * (1 - dizzyNorm));
        eyeL = lerp(eyeL, 1.0, Math.max(wideMix, tenseEyeW, starEyeW));
        eyeR = lerp(eyeR, 1.0, Math.max(wideMix, tenseEyeW, starEyeW));

        const patEyeMix = clamp(
            patAmount * 1.35 * (1 - dizzyNorm * 0.65) * (1 - poutNorm * 0.8) * (1 - heartEyeW),
            0,
            1
        );
        const eyeLOpen = lerp(lerp(eyeL, PAT_EYE_OPEN_TARGET, patEyeMix), 0.96, heartEyeW);
        const eyeROpen = lerp(lerp(eyeR, PAT_EYE_OPEN_TARGET, patEyeMix), 0.96, heartEyeW);

        const baseSmile = Math.max(patAmount * 1.25, curIdlePose.eyeSmile * effectiveIdlePriority);
        const smileBlend = clamp(
            baseSmile *
            (1 - dizzyNorm * 0.6) *
            (1 - poutNorm * 0.85) *
            (1 - thinkW) *
            (1 - blankW) *
            (1 - tenseEyeW) *
            (1 - heartEyeW * 0.7),
            0,
            1
        );

        const isTalking = testSpeaking || externalMouth !== null;
        const neutralMouthForm = lerp(
            0.12,
            curIdlePose.mouthForm,
            curIdlePose.mouthFormMix * effectiveIdlePriority
        );
        const stateMouthForm = lerp(lerp(neutralMouthForm, -0.48, thinkW), -0.1, blankW);
        const baseMouthForm = isTalking
            ? Math.max(0.25, patAmount * 0.9)
            : lerp(stateMouthForm, 1.0, patAmount);
        const poutMouthForm = lerp(baseMouthForm, -0.68, poutNorm * (isTalking ? 0.35 : 1));
        const pokeMouthForm = lerp(poutMouthForm, -0.22, pokeWide * (isTalking ? 0.25 : 1));
        const dizzyMouthForm = -0.45 + Math.sin(dizzyPhase * 4.5) * 0.2;
        const mouthForm = lerp(
            pokeMouthForm,
            isTalking ? Math.max(-0.15, dizzyMouthForm * 0.5) : dizzyMouthForm,
            dizzyNorm
        );

        const idleMouthOpen = curIdlePose.mouthOpenY * curIdlePose.mouthOpenMix * effectiveIdlePriority;
        const mouthOpenFinal = isTalking
            ? curMouth
            : Math.max(
                curMouth * (1 - poutNorm),
                idleMouthOpen,
                0,
                clamp(0.2 + Math.sin(dizzyPhase * 6.5) * 0.14, 0.04, 0.38) * dizzyNorm,
                0.16 * shakePanic,
                0.34 * pokeWide,
                0.2 * wakeWide
            );

        const effectiveBlush = Math.max(
            blushAmount,
            dizzyNorm * 0.6,
            shakePanic * 0.35,
            poutNorm * 0.55,
            pokeWide * 0.32,
            curIdlePose.blush * effectiveIdlePriority
        );
        const browLAngle = clamp(
            curIdlePose.browAngle * effectiveIdlePriority -
            0.48 * thinkW -
            0.20 * blankW -
            0.55 * dizzyNorm -
            0.65 * poutNorm,
            -1,
            1
        );
        const browRAngle = clamp(
            curIdlePose.browAngle * effectiveIdlePriority +
            0.28 * thinkW -
            0.20 * blankW -
            0.55 * dizzyNorm -
            0.65 * poutNorm,
            -1,
            1
        );

        writeBinding("eyeLOpen", eyeLOpen);
        writeBinding("eyeROpen", eyeROpen);
        writeNormalized01("eyeLSmile", smileBlend);
        writeNormalized01("eyeRSmile", smileBlend);
        writeNormalized01("blush", effectiveBlush);
        writeNormalized01("wideEyes", wideMix);
        writeNormalized01("puffyCheeks", poutNorm * (1 - dizzyNorm * 0.7));
        writeRange01("whiteEyes", blankW);

        const hasRealSpeech = externalMouth !== null;
        const surpriseW = hasRealSpeech ? 0 : tenseEyeW;
        const caretW = isTalking ? 0 : blankW * (1 - surpriseW);
        writeRange01("whiteEyes", whiteEyeW);
        writeRange01("eyeTense", tenseEyeW);
        writeRange01("eyeLayer6", tenseEyeW);
        writeRange01("starEyes", starEyeW);
        writeRange01("heartEyes", heartEyeW);
        writeRange01("shadow", shadowW);
        writeRange01("tongueOut", 0);
        writeRange01("mouthSurprise", surpriseW);
        writeRange01("mouthCaret", caretW);
        writeMouthPartOpacity(1 - clamp(Math.max(surpriseW, caretW), 0, 1));
        if (bindings.browLAngle) writeBinding("browLAngle", browLAngle);
        if (bindings.browRAngle) writeBinding("browRAngle", browRAngle);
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
        idleDirector.notifyInteraction();
        poutSide = side;
        poutTimeLeft = Math.max(poutTimeLeft, clamp(durationSec, 0.8, 8));
        if (angryActiveReported) {
            onAngryPulse?.();
        }
    };

    const controller: NaturalMotionController = {
        setZoom(scale: number, immediate = false) {
            zoom.setTarget(scale, immediate);
        },
        scaleZoomBy(factor: number) {
            zoom.scaleBy(factor);
        },
        resetZoom() {
            zoom.reset();
        },
        getZoom() {
            return { current: zoom.getCurrent(), target: zoom.getTarget() };
        },
        setIdleEnabled(enabled: boolean) {
            idleEnabled = enabled;
            if (!enabled) {
                idleDirector.cancel();
            }
        },
        setTestSpeaking(speaking: boolean) {
            if (speaking && idleDirector.notifyInteraction()) {
                triggerWakePulse(0.7);
            }
            testSpeaking = speaking;
        },
        setMouthOpen(value: number | null) {
            if (value !== null && idleDirector.notifyInteraction()) {
                triggerWakePulse(0.6);
            }
            externalMouth = value;
        },
        setLookAt(nx: number, ny: number) {
            pointerX = clamp(nx, -1, 1);
            pointerY = clamp(ny, -1, 1);
            pointerActive = true;
        },
        setHeadpat(active: boolean, strokeX = 0, strokeVelX = 0) {
            const now = performance.now();
            if (active && idleDirector.notifyInteraction()) {
                triggerWakePulse(0.45);
            }
            headpatActive = active;
            headpatStrokeX = clamp(strokeX, -1, 1);
            headpatVelX = active ? clamp(strokeVelX, -1, 1) : 0;
            if (active !== headpatActiveReported) {
                headpatActiveReported = active;
                if (active) {
                    headpatStartedAt = now;
                } else if (now - headpatStartedAt >= 550) {
                    idleDirector.noteHeadpatEnded();
                }
                onHeadpatChange?.(active);
            }
        },
        pushDragVelocity(vx: number, vy: number, shakePreview = 0) {
            if (idleDirector.notifyInteraction()) {
                triggerWakePulse(0.9);
            }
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
            idleDirector.notifyInteraction();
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
            idleDirector.notifyInteraction();
            pokeSide = side;
            hopVel = Math.min(hopVel, escalate ? -145 : -175);
            squashVel += escalate ? 0.18 : 0.22;
            dragSpringVel += -side * (escalate ? 1.15 : 1.45);
            if (escalate) {
                pokeReact = 0.42;
                pokeExprTimeLeft = Math.max(pokeExprTimeLeft, 0.38);
                triggerPout(3.8, side);
            } else {
                pokeReact = 1.0;
                pokeExprTimeLeft = Math.max(pokeExprTimeLeft, 0.75);
            }
        },
        triggerPout,
        clearPout() {
            poutTimeLeft = 0;
            poutAmount = 0;
            if (angryActiveReported) {
                angryActiveReported = false;
                onAngryChange?.(false, poutSide);
                idleDirector.notePoutEnded();
            }
        },
        isPouting() {
            return angryActiveReported || poutTimeLeft > 0;
        },
        triggerIdleAction(action: IdleActionName, durationSec?: number) {
            dizzyTimeLeft = 0;
            poutTimeLeft = 0;
            pokeReact = 0;
            wakeReact = 0;
            if (angryActiveReported) {
                angryActiveReported = false;
                onAngryChange?.(false, poutSide);
            }
            idleDirector.trigger(action, durationSec);
        },
        wakeUp() {
            if (idleDirector.notifyInteraction()) {
                triggerWakePulse(1.0);
            }
        },
        getIdleState() {
            return idleDirector.getState();
        },
        triggerBlink(double = false) {
            pendingDoubleBlink = double;
            blinkPhase = "closing";
        },
        triggerStarEyes(durationSec = 2.2) {
            starEyeTimeLeft = Math.max(starEyeTimeLeft, clamp(durationSec, 0.5, 6));
            wakeReact = Math.max(wakeReact, 0.7);
        },
        setAssistantState(state: AssistantState) {
            if (state === assistantState) return;
            assistantState = state;
            if (state === "thinking" || state === "disconnected") {
                idleDirector.notifyInteraction();
            }
        },
        getParameterIds() {
            return parameterIds;
        },
        destroy() {
            internal?.off?.("afterMotionUpdate", onAfterMotionUpdate);
            internal?.off?.("beforeModelUpdate", onBeforeModelUpdate);
            ticker.remove(onTicker);
            idleDirector.destroy();
            unbindZoomInput();
            zoom.destroy();
            if (lastThinkingProgressSent !== 0) {
                lastThinkingProgressSent = 0;
                onThinkingProgress?.(0);
            }
            writeRange01("whiteEyes", 0);
            writeRange01("eyeTense", 0);
            writeRange01("eyeLayer6", 0);
            writeRange01("starEyes", 0);
            writeRange01("heartEyes", 0);
            writeRange01("shadow", 0);
            writeRange01("tongueOut", 0);
            writeRange01("mouthSurprise", 0);
            writeRange01("mouthCaret", 0);
            writeMouthPartOpacity(1);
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
