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
export interface ModelUVZone {
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
}
export type TaskbarMode = "none" | "hidden" | "tucked" | "peek";
export type ChinGrabMood = "none" | "shy" | "blep" | "star" | "bean" | "pout";
export type EdgeTuckSide = "none" | "left" | "right";
export type EdgeTuckMode = "none" | "tucked" | "peek";

export interface Live2DModelLike {
    internalModel?: InternalModelLike;
    position?: { x: number; y: number };
    scale?: { x: number; y: number };
    rotation?: number;
    height?: number;
    toLocal?: (position: { x: number; y: number }) => { x: number; y: number };
    toGlobal?: (position: { x: number; y: number }) => { x: number; y: number };
    getLocalBounds?: () => { x: number; y: number; width: number; height: number };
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
    onTaskbarSinkFrame?: (sinkY: number, mode: TaskbarMode) => void;
    onEdgeTuckFrame?: (offsetX: number, side: EdgeTuckSide, mode: EdgeTuckMode) => void;
    canTaskbarHide?: () => boolean;
}

export interface NaturalMotionController {
    screenToModelUV: (screenX: number, screenY: number) => { u: number; v: number } | null;
    modelUVToScreen: (u: number, v: number) => { x: number; y: number } | null;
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
    setPoutHold: (hold: boolean) => void;
    pulseAngry: () => void;
    triggerIdleAction: (action: IdleActionName, durationSec?: number) => void;
    wakeUp: () => void;

    getIdleState: () => IdleDirectorState;
    triggerBlink: (double?: boolean) => void;
    triggerStarEyes: (durationSec?: number) => void;
    triggerBlep: (
        durationSec?: number,
        opts?: { wink?: boolean; side?: -1 | 1; tiltDeg?: number; overridePout?: boolean }
    ) => void;
    triggerBeanEyes: (durationSec?: number) => void;
    setMusicEnabled: (enabled: boolean) => void;
    setMusicBands: (bands: ArrayLike<number> | null) => void;
    setAssistantState: (state: AssistantState) => void;
    setTailMode: (mode: "auto" | "up" | "down") => void;
    triggerCheekPoke: (side?: -1 | 1) => void;
    triggerFaceFlinch: (side?: -1 | 1) => void;
    isHeadpatting: () => boolean;
    setChinGrab: (active: boolean, nx?: number, ny?: number, mood?: ChinGrabMood) => void;
    isChinGrabbing: () => boolean;
    triggerEarSlump: (side: -1 | 1) => void;
    setTaskbarMode: (mode: TaskbarMode) => void;
    getTaskbarMode: () => TaskbarMode;
    setEdgeTuck: (side: EdgeTuckSide, mode: EdgeTuckMode) => void;
    getEdgeTuck: () => { side: EdgeTuckSide; mode: EdgeTuckMode };
    triggerSmirk: (durationSec?: number) => void;
    setTtsMicPoseEnabled: (enabled: boolean) => void;
    setTyping: (active: boolean, targetX?: number, targetY?: number) => void;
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
const PAT_MISS_MIN_HOLD_SEC = 2.0; // khớp ngưỡng bật mắt tim
const PAT_MISS_BROW_SIGN = 1; // đổi sang -1 nếu rig bị đảo chiều (thành cau mày thay vì mày chữ bát)
const PAT_MISS_EYES: "sad" | "white" | "bean" = "sad"; // thử "white" (mất hồn) hoặc "bean" (ngơ ngác)
const PAT_MISS_SHADOW = 0.85;       // bóng u ám yinxian (0..1)
const PAT_MISS_PUFFY = 0.55;        // phồng má nhẹ Param42 (0..1)
const PAT_MISS_CARET_MOUTH = true;  // true: miệng chữ ^ (biaoqingzui2) | false: miệng thường trễ sâu
const THINK_BEAN_DELAY_SEC = 1.5; // chờ LLM quá 1.5s thì bật mắt hạt đậu
const TAIL_DEFAULT_UP = false; // false: rảnh ở Part16 (hạ) | true: rảnh ở Part17 (dựng)
const FLINCH_SQUEEZE_SMILE = 0.65; // 0: nhắm phẳng chặt | 0.5..0.8: nhắm nheo cong kiểu > <
const TASKBAR_V_HIDDEN = 0.015; // chìm hẳn dưới mép taskbar
const TASKBAR_V_TUCKED = 0.072; // ló nửa trên 2 tai mèo (vẫn click/xoa được)
const TASKBAR_V_PEEK = 0.152;   // ngoi lên ló tai + chân mày + mắt

// Đổi sang -1 nếu rig riêng của model bị đảo chiều so với chuẩn Live2D
const HEAD_TURN_SIGN = 1;
const HEAD_TILT_SIGN = 1;
const TAIL_SWAY_SIGN = 1; // đổi sang -1 nếu muốn đuôi vẫy ngược chiều hiện tại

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
    browLAngle: ["ParamBrowLAngle", "PARAM_BROW_L_ANGLE"],
    browRAngle: ["ParamBrowRAngle", "PARAM_BROW_R_ANGLE"],
    browLY: ["ParamBrowLY", "PARAM_BROW_L_Y"],
    browRY: ["ParamBrowRY", "PARAM_BROW_R_Y"],
    mouthOpenY: ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"],
    mouthForm: ["ParamMouthForm", "PARAM_MOUTH_FORM"],
    blush: ["lianhong"],
    wideEyes: ["zhengdayanjing"],
    puffyCheeks: ["Param42"],
    smirk: ["Param41"],
    whiteEyes: ["biaoqing2"],
    tongueOut: ["Param40"],
    mouthSurprise: ["biaoqingzui1"],
    mouthCaret: ["biaoqingzui2"],
    eyeTense: ["biaoqing4"],
    eyeLayer6: ["biaoqing6"], // layer phụ dùng chung cho mắt căng / mắt hạt đậu
    beanEyes: ["biaoqing3"],
    starEyes: ["biaoqing5"],
    heartEyes: ["biaoqing7"],
    shadow: ["yinxian"],
    tail: ["Param24"],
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
    const onTaskbarSinkFrame = options?.onTaskbarSinkFrame;
    const onEdgeTuckFrame = options?.onEdgeTuckFrame;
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
    let isNappingVfx = false;
    const idleDirector = createIdleDirector({
        napAfterDayMs: 6 * 60 * 1000,
        napAfterNightMs: 3 * 60 * 1000,
        onVfx: (ev) => {
            if (ev.type === "zzz") isNappingVfx = ev.active;
            options?.onIdleVfx?.(ev);
        },
        canTaskbarHide: options?.canTaskbarHide,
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
    // Cache hộp bao trong hệ local 1 lần để lúc thở/vẫy đuôi không làm lệch gốc UV
    let cachedLocalBox: { x: number; y: number; width: number; height: number } | null = null;
    const getLocalBox = () => {
        if (cachedLocalBox) return cachedLocalBox;
        const lb = model.getLocalBounds?.();
        if (
            lb &&
            Number.isFinite(lb.x) &&
            Number.isFinite(lb.y) &&
            Number.isFinite(lb.width) &&
            Number.isFinite(lb.height) &&
            lb.width > 0 &&
            lb.height > 0
        ) {
            cachedLocalBox = { x: lb.x, y: lb.y, width: lb.width, height: lb.height };
        }
        return cachedLocalBox;
    };
    const modelUVToScreenFn = (u: number, v: number) => {
        if (!model.toGlobal) return null;
        const lb = getLocalBox();
        if (!lb) return null;
        const pt = model.toGlobal({
            x: lb.x + u * lb.width,
            y: lb.y + v * lb.height,
        });
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
        return { x: pt.x, y: pt.y };
    };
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
    let tailDownPartIndex: number | null = null;
    let tailUpPartIndex: number | null = null;
    let armUpPartIndex: number | null = null;
    let armDownPartIndex: number | null = null;
    let armCoatDownPartIndex: number | null = null;
    if (core?.getPartCount && core.getPartId) {
        const partCount = core.getPartCount();
        for (let i = 0; i < partCount; i++) {
            const id = extractIdString(core.getPartId(i));
            if (id === "PARTS_01_MOUTH_001") mouthPartIndex = i;
            else if (id === "Part16") tailDownPartIndex = i;
            else if (id === "Part17") tailUpPartIndex = i;
            else if (id === "Part8") armUpPartIndex = i;
            else if (id === "Part14") armDownPartIndex = i;
            else if (id === "Part15") armCoatDownPartIndex = i;
        }
    }
    console.info("[Stheno] Parts:", {
        mouth: mouthPartIndex,
        tailDown_Part16: tailDownPartIndex,
        tailUp_Part17: tailUpPartIndex,
        armUp_Part8: armUpPartIndex,
        armDown_Part14: armDownPartIndex,
        armCoatDown_Part15: armCoatDownPartIndex,
    });

    const writePartOpacity = (index: number | null, opacity: number) => {
        if (!core?.setPartOpacityByIndex || index === null || !Number.isFinite(opacity)) {
            return;
        }
        core.setPartOpacityByIndex(index, clamp(opacity, 0, 1));
    };

    const writeMouthPartOpacity = (opacity: number) => writePartOpacity(mouthPartIndex, opacity);

    const writeTailPoseOpacity = (upAmount: number) => {
        if (tailDownPartIndex === null || tailUpPartIndex === null) return;
        const up = clamp(upAmount, 0, 1);
        writePartOpacity(tailUpPartIndex, up);
        writePartOpacity(tailDownPartIndex, 1 - up);
    };

    const writeArmPoseOpacity = (upAmount: number) => {
        if (armUpPartIndex === null) return;
        const up = clamp(upAmount, 0, 1);
        writePartOpacity(armUpPartIndex, up);
        writePartOpacity(armDownPartIndex, 1 - up);
        writePartOpacity(armCoatDownPartIndex, 1 - up);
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
    let curMouth = 0;
    let curBreath = 0.5;
    let curBrowLY = 0;
    let curBrowRY = 0;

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
    let poutHeld = false;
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
    let listenAmount = 0;
    let listenPhase = 0;
    let typingActive = false;
    let typingAmount = 0;
    let typingPhase = 0;
    let typingTargetX = 0.55;
    let typingTargetY = -0.35;
    let headpatHoldSec = 0;
    let heartEyeAmount = 0;
    let patMissTimeLeft = 0;
    let patMissAmount = 0;
    let patMissPhase = 0;
    let patMissSide: -1 | 1 = 1;
    let cheekTimeLeft = 0;
    let cheekAmount = 0;
    let cheekPhase = 0;
    let cheekSide: -1 | 1 = 1;
    let flinchTimeLeft = 0;
    let flinchAmount = 0;
    let flinchPhase = 0;
    let flinchSide: -1 | 1 = 1;
    let chinGrabActive = false;
    let chinTargetX = 0;
    let chinTargetY = 0;
    let chinX = 0;
    let chinY = 0;
    let chinMood: ChinGrabMood = "none";
    const getChinMood = (): ChinGrabMood => chinMood;
    let chinAmount = 0;
    let chinPhase = 0;
    let chinBlepAmount = 0;
    let chinStarAmount = 0;
    let chinBeanAmount = 0;
    let chinPoutAmount = 0;
    let earTimeLeft = 0;
    let earDuration = 1.25;
    let earAmount = 0;
    let earSide: -1 | 1 = 1;
    let earPhase = 0;
    let pokeExprTimeLeft = 0;
    let pokeExprAmount = 0;
    let taskbarMode: TaskbarMode = "none";
    let targetTaskbarSinkY = 0;
    let curTaskbarSinkY = 0;
    let lastAppliedSinkY = 0;
    let lastAppliedExtraY = 0;
    let taskbarPeekPhase = 0;
    let taskbarPeekAmount = 0;
    let peekTwitchStep = 0;
    let starEyeTimeLeft = 0;
    let starEyeAmount = 0;
    let blepTimeLeft = 0;
    let blepAmount = 0;
    let blepWink = false;
    let blepSide: -1 | 1 = 1;
    let blepTiltDeg = 6;
    let blepOverridePout = false;
    let idleBlepTimeLeft = 0;
    let idleBlepCooldown = randRange(60, 90);
    let lastPatWhilePoutAt = -Infinity;
    let pendingReconcileBlep = false;
    let thinkHoldSec = 0;
    let beanEyeTimeLeft = 0;
    let beanEyeAmount = 0;
    let idleBeanTimeLeft = 0;
    let idleBeanCooldown = randRange(20, 40);
    let idleBeanSide: -1 | 1 = 1;
    let idleBeanPose = 0;

    // Hiệu ứng nghe nhạc & lắc lư nhẹ nhàng (từ 24 dải tần stheno://audio-bands)
    let musicEnabled = true;
    let musicRawBass = 0;
    let musicRawMid = 0;
    let musicRawEnergy = 0;
    let lastMusicInputAt = -Infinity;
    let musicBass = 0;
    let musicEnergy = 0;
    let musicPhase = 0;
    let musicDip = 0;
    let musicSway = 0;
    let musicDancePrio = 0;
    let musicDanceW = 0;
    let curTail = 0;
    let tailMode: "auto" | "up" | "down" = "auto";
    let tailUpAmount = TAIL_DEFAULT_UP ? 1 : 0;
    let micArmUpAmount = 0;
    let lastEmittedSinkY = -1;
    let lastEmittedTaskbarMode: TaskbarMode | null = null;
    let edgeSide: EdgeTuckSide = "none";
    let edgeMode: EdgeTuckMode = "none";
    let targetEdgeTuckX = 0;
    let curEdgeTuckX = 0;
    let lastAppliedEdgeX = 0;
    let lastAppliedExtraX = 0;
    let edgePeekAmount = 0;
    let edgePeekPhase = 0;
    let smirkTimeLeft = 0;
    let smirkAmount = 0;
    let lastEmittedEdgeX = -1;
    let lastEmittedEdgeKey = "none:none";

    let ttsMicPoseEnabled = true;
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
        const musicTransformPrio = clamp(statePrio - Math.max(thinkNorm, blankNorm), 0, 1);
        const musicRollDeg = musicSway * 1.4 * musicTransformPrio;
        const musicDropY = musicDip * 3.2 * musicTransformPrio;
        const listenNorm =
            clamp(listenAmount, 0, 1) * statePrio * (1 - thinkNorm) * (1 - blankNorm);
        const typingNorm =
            clamp(typingAmount, 0, 1) * statePrio * (1 - thinkNorm) * (1 - blankNorm);
        const listenRollDeg =
            (-1.0 + Math.sin(listenPhase * 0.9) * 0.35) * listenNorm * (1 - typingNorm);
        const typingRollDeg = (typingTargetX >= 0 ? 1 : -1) * 1.3 * typingNorm;
        const patMissNorm =
            clamp(patMissAmount, 0, 1) * statePrio * (1 - thinkNorm) * (1 - blankNorm);
        const patMissRollDeg = patMissSide * 2.6 * patMissNorm;
        const patMissSlumpY = 9.5 * patMissNorm;
        const flinchPeek = clamp((flinchPhase - 0.44) / 0.34, 0, 1);
        const flinchNorm = clamp(flinchAmount, 0, 1) * statePrio;
        const cheekNorm = clamp(cheekAmount, 0, 1) * statePrio * (1 - flinchNorm);
        const cheekRollDeg = -cheekSide * 1.6 * cheekNorm;
        const flinchRollDeg = -flinchSide * 2.0 * flinchNorm * (1 - flinchPeek * 0.45);
        const flinchSlumpY = 4.2 * flinchNorm * (1 - flinchPeek * 0.5);
        const chinNorm = clamp(chinAmount, 0, 1) * statePrio;
        const chinRollDeg = -chinX * 2.2 * chinNorm;
        const chinSlumpY = -chinY * 3.8 * chinNorm;
        const earNorm = clamp(earAmount, 0, 1) * statePrio;
        const earDip = earNorm * (0.85 + 0.15 * Math.sin(earPhase * 11));
        const earRollDeg = -earSide * 4.2 * earDip;
        const earSlumpY = 16 * earDip;

        const totalDeg = clamp(
            patLeanDeg +
            dragLeanDeg +
            shakePreviewDeg +
            dizzySwayDeg +
            poutLeanDeg +
            curIdleRollDeg +
            thinkRollDeg +
            blankRollDeg +
            musicRollDeg +
            listenRollDeg +
            typingRollDeg +
            patMissRollDeg +
            cheekRollDeg +
            flinchRollDeg +
            chinRollDeg +
            earRollDeg,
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
            model.scale.x = baseScaleX * zoomScale * (1 - squashPos * 0.72 + earDip * 0.035);
            model.scale.y = baseScaleY * zoomScale * (1 + squashPos - earDip * 0.055);
        }

        model.rotation = baseRotation + theta;
        const extraX =
            pivotOffset * Math.sin(theta) +
            patBodyLean * BODY_SHIFT_X_PX * patAmount * zoomScale +
            dizzyShiftX +
            poutShiftX;
        lastAppliedExtraX = extraX;
        lastAppliedEdgeX = curEdgeTuckX;
        model.position.x = baseX + extraX + curEdgeTuckX;

        const extraY =
            pivotOffset * (1 - Math.cos(theta)) +
            pivotOffset * -squashPos +
            dizzyBobY +
            (hopPos +
                curSlumpY +
                blankSlumpY +
                musicDropY +
                patMissSlumpY +
                flinchSlumpY +
                chinSlumpY +
                earSlumpY) *
            zoomScale;

        lastAppliedExtraY = extraY;
        lastAppliedSinkY = curTaskbarSinkY;
        model.position.y = baseY + zoomOffsetY + extraY + curTaskbarSinkY;
    };

    const advanceState = () => {
        const now = performance.now();
        if (now - lastAdvanceAt < 4) return;
        const dt = clamp((now - lastAdvanceAt) / 1000, 0, 0.1);
        lastAdvanceAt = now;

        elapsed += dt;

        // 1. Blend headpat, blush & nghiêng theo tay xoa
        patAmount = damp(
            patAmount,
            headpatActive ? 1 : 0,
            headpatActive ? 7.5 : patMissTimeLeft > 0 ? 9.5 : 3.2,
            dt
        );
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
            listenAmount < 0.08 &&
            typingAmount < 0.08 &&
            taskbarMode === "none" &&
            edgeMode === "none" &&
            Math.abs(curEdgeTuckX) < 2 &&
            curTaskbarSinkY < 2 &&
            patMissAmount < 0.08 &&
            cheekAmount < 0.08 &&
            flinchAmount < 0.08 &&
            !chinGrabActive &&
            chinAmount < 0.08 &&
            musicEnergy < 0.1 &&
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
        if (poutTimeLeft > 0 && !poutHeld) {
            if (headpatActive) lastPatWhilePoutAt = now;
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
                if (dizzyNorm < 0.25 && now - lastPatWhilePoutAt < 1500) {
                    pendingReconcileBlep = true;
                }
            }
        }

        const hidePoutForTease = blepOverridePout && blepTimeLeft > 0;
        poutAmount = damp(
            poutAmount,
            isPouting && !hidePoutForTease ? 1 : 0,
            hidePoutForTease ? 9.5 : isPouting ? 11.0 : 4.2,
            dt
        );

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

        heartEyeAmount = damp(
            heartEyeAmount,
            heartTarget,
            heartTarget ? 7.5 : patMissTimeLeft > 0 ? 15.0 : 5.5,
            dt
        );
        pokeExprAmount = damp(pokeExprAmount, pokeExprTarget, pokeExprTarget ? 18.0 : 9.0, dt);
        starEyeAmount = damp(starEyeAmount, starTarget, starTarget ? 9.0 : 5.0, dt);
        // Mắt hạt đậu: tự bật khi LLM nghĩ quá THINK_BEAN_DELAY_SEC hoặc lâu lâu đứng hình khi idle
        const isThinkingNow = assistantState === "thinking" && !isBusyTalking;
        thinkHoldSec = isThinkingNow ? thinkHoldSec + dt : 0;

        if (beanEyeTimeLeft > 0) {
            beanEyeTimeLeft = Math.max(0, beanEyeTimeLeft - dt);
        }

        if (idleBeanTimeLeft > 0) {
            if (!idleEnabled || !canRunIdle || curIdlePose.blend >= 0.12) {
                idleBeanTimeLeft = 0;
            } else {
                idleBeanTimeLeft = Math.max(0, idleBeanTimeLeft - dt);
            }
        } else if (idleEnabled && canRunIdle && curIdlePose.blend < 0.08) {
            idleBeanCooldown -= dt;
            if (idleBeanCooldown <= 0) {
                idleBeanTimeLeft = randRange(2.4, 4.0);
                idleBeanCooldown = randRange(20, 40);
                idleBeanSide = Math.random() < 0.5 ? -1 : 1;
            }
        }

        const thinkBeanTarget =
            isThinkingNow &&
                thinkHoldSec >= THINK_BEAN_DELAY_SEC &&
                dizzyNorm < 0.2 &&
                poutNorm < 0.2 &&
                !headpatActive
                ? 1
                : 0;
        const idleBeanTarget =
            idleBeanTimeLeft > 0 && idleEnabled && canRunIdle && curIdlePose.blend < 0.12
                ? 1
                : 0;
        const manualBeanTarget =
            beanEyeTimeLeft > 0 && dizzyNorm < 0.2 && poutNorm < 0.2 && !headpatActive
                ? 1
                : 0;
        const beanTarget = Math.max(thinkBeanTarget, idleBeanTarget, manualBeanTarget);

        beanEyeAmount = damp(beanEyeAmount, beanTarget, beanTarget ? 18.0 : 12.0, dt);
        idleBeanPose = damp(idleBeanPose, idleBeanTarget, idleBeanTarget ? 7.5 : 4.5, dt);

        // Blep (Param40): chặn khi nói TTS thật, thinking, disconnected, dizzy, nap, hoặc đang ngạc nhiên
        const isNappingNow =
            isNappingVfx ||
            (curIdlePose.blend > 0.12 &&
                curIdlePose.eyeOpenMix > 0.5 &&
                curIdlePose.eyeOpen < 0.25);
        const blepBlockedInState =
            externalMouth !== null ||
            assistantState === "thinking" ||
            assistantState === "disconnected" ||
            dizzyTimeLeft > 0 ||
            dizzyNorm > 0.05 ||
            (!blepOverridePout && pokeExprAmount > 0.05) ||
            cheekAmount > 0.1 ||
            flinchAmount > 0.1 ||
            chinAmount > 0.1 ||
            isNappingNow;

        if (blepBlockedInState) {
            blepTimeLeft = 0;
            idleBlepTimeLeft = 0;
            blepOverridePout = false;
            pendingReconcileBlep = false;
        } else {
            if (pendingReconcileBlep && poutTimeLeft <= 0 && poutNorm < 0.35) {
                pendingReconcileBlep = false;
                startBlep(0.7, {
                    wink: false,
                    side: poutSide,
                    tiltDeg: 5.5,
                    overridePout: false,
                });
            }

            if (blepTimeLeft > 0) {
                blepTimeLeft = Math.max(0, blepTimeLeft - dt);
                if (blepTimeLeft === 0) blepOverridePout = false;
            }

            if (idleBlepTimeLeft > 0) {
                if (!idleEnabled || !canRunIdle || curIdlePose.blend >= 0.12) {
                    idleBlepTimeLeft = 0;
                } else {
                    idleBlepTimeLeft = Math.max(0, idleBlepTimeLeft - dt);
                }
            } else if (
                idleEnabled &&
                canRunIdle &&
                curIdlePose.blend < 0.08 &&
                blepTimeLeft <= 0
                && idleBeanTimeLeft <= 0
                // Nếu đã thêm beanEyes: thêm `&& idleBeanTimeLeft <= 0` ở đây
            ) {
                idleBlepCooldown -= dt;
                if (idleBlepCooldown <= 0) {
                    idleBlepTimeLeft = randRange(0.8, 1.2);
                    idleBlepCooldown = randRange(60, 90);
                    blepWink = false;
                    blepSide = Math.random() < 0.5 ? -1 : 1;
                    blepTiltDeg = 4.5;
                    blepOverridePout = false;
                }
            }
        }

        const blepTarget =
            !blepBlockedInState && (blepTimeLeft > 0 || idleBlepTimeLeft > 0) ? 1 : 0;
        blepAmount = damp(blepAmount, blepTarget, blepTarget ? 18.0 : 10.0, dt);

        const statePriority = clamp(
            1 - Math.max(patAmount, dizzyNorm, poutNorm, pokeReact, wakeReact, dragShakePreview),
            0,
            1
        );
        const flinchBlocked =
            chinGrabActive ||
            headpatActive ||
            dizzyTimeLeft > 0 ||
            dizzyNorm > 0.1 ||
            poutTimeLeft > 0 ||
            poutNorm > 0.1 ||
            dragShakePreview > 0.15 ||
            pokeReact > 0.15;
        if (flinchBlocked) {
            flinchTimeLeft = 0;
        } else if (flinchTimeLeft > 0) {
            flinchTimeLeft = Math.max(0, flinchTimeLeft - dt);
            flinchPhase += dt;
        }
        const flinchTarget = !flinchBlocked && flinchTimeLeft > 0 ? 1 : 0;
        flinchAmount = damp(flinchAmount, flinchTarget, flinchTarget ? 24.0 : 5.5, dt);

        const cheekBlocked = flinchBlocked;
        if (cheekBlocked) {
            cheekTimeLeft = 0;
        } else if (cheekTimeLeft > 0) {
            cheekTimeLeft = Math.max(0, cheekTimeLeft - dt);
            cheekPhase += dt;
        }
        const cheekTarget = !cheekBlocked && cheekTimeLeft > 0 ? 1 : 0;
        cheekAmount = damp(cheekAmount, cheekTarget, cheekTarget ? 14.0 : 3.6, dt);

        const chinBlocked = dizzyTimeLeft > 0 || dizzyNorm > 0.15 || dragShakePreview > 0.2;
        if (chinBlocked) {
            chinGrabActive = false;
        }
        chinAmount = damp(chinAmount, chinGrabActive ? 1 : 0, chinGrabActive ? 16.0 : 6.2, dt);
        chinX = damp(chinX, chinGrabActive ? chinTargetX : 0, chinGrabActive ? 20.0 : 8.5, dt);
        chinY = damp(chinY, chinGrabActive ? chinTargetY : 0, chinGrabActive ? 20.0 : 8.5, dt);
        if (chinAmount > 0.01) chinPhase += dt;

        chinBlepAmount = damp(chinBlepAmount, chinGrabActive && getChinMood() === "blep" ? 1 : 0, 14.0, dt);
        chinStarAmount = damp(chinStarAmount, chinGrabActive && getChinMood() === "star" ? 1 : 0, 12.0, dt);
        chinBeanAmount = damp(chinBeanAmount, chinGrabActive && getChinMood() === "bean" ? 1 : 0, 14.0, dt);
        chinPoutAmount = damp(chinPoutAmount, chinGrabActive && getChinMood() === "pout" ? 1 : 0, 12.0, dt);
        if (earTimeLeft > 0) {
            earTimeLeft = Math.max(0, earTimeLeft - dt);
            earPhase += dt;
        }
        const earTarget =
            earTimeLeft > 0
                ? clamp(earTimeLeft / Math.max(0.01, earDuration * 0.35), 0, 1)
                : 0;
        earAmount = damp(earAmount, earTarget, earTarget > earAmount ? 24.0 : 7.5, dt);

        const flinchPeek = clamp((flinchPhase - 0.44) / 0.34, 0, 1);
        const chinW = clamp(chinAmount, 0, 1) * statePriority;
        const flinchW = clamp(flinchAmount, 0, 1) * statePriority * (1 - chinW);
        const cheekW = clamp(cheekAmount, 0, 1) * statePriority * (1 - flinchW) * (1 - chinW);
        const reactSuppress = Math.max(cheekW, flinchW, chinW);
        const thinkW = clamp(thinkAmount, 0, 1) * statePriority * (1 - reactSuppress);
        const blankW = clamp(blankAmount, 0, 1) * statePriority * (1 - thinkW) * (1 - reactSuppress);
        if (
            Math.abs(thinkW - lastThinkingProgressSent) > 0.01 ||
            (thinkW === 0 && lastThinkingProgressSent !== 0)
        ) {
            lastThinkingProgressSent = thinkW;
            onThinkingProgress?.(thinkW);
        }

        // Dáng nghe mic (listening) & ngó ô gõ chữ (typing)
        const listenTarget = assistantState === "listening" && !isBusyTalking ? 1 : 0;
        const typingTarget = typingActive && !isBusyTalking ? 1 : 0;
        listenAmount = damp(listenAmount, listenTarget, listenTarget ? 6.0 : 4.2, dt);
        typingAmount = damp(typingAmount, typingTarget, typingTarget ? 9.0 : 4.8, dt);
        if (listenAmount > 0.01) listenPhase += dt;
        if (typingAmount > 0.01) typingPhase += dt;

        // Hụt hẫng khi dừng xoa đầu sau khi đã hiện mắt tim (> 2s)
        const patMissBlocked =
            headpatActive ||
            isBusyTalking ||
            assistantState === "thinking" ||
            assistantState === "disconnected" ||
            typingActive ||
            dizzyTimeLeft > 0 ||
            dizzyNorm > 0.1 ||
            poutTimeLeft > 0 ||
            poutNorm > 0.1 ||
            pokeReact > 0.15 ||
            cheekTimeLeft > 0 ||
            flinchTimeLeft > 0 ||
            chinGrabActive;
        if (patMissBlocked) {
            patMissTimeLeft = 0;
        } else if (patMissTimeLeft > 0) {
            patMissTimeLeft = Math.max(0, patMissTimeLeft - dt);
        }
        const patMissTarget = !patMissBlocked && patMissTimeLeft > 0 ? 1 : 0;
        patMissAmount = damp(
            patMissAmount,
            patMissTarget,
            patMissTarget ? 9.5 : 2.8,
            dt
        );
        if (patMissAmount > 0.01) patMissPhase += dt;

        const baseStatePrio = statePriority * (1 - Math.max(thinkW, blankW, reactSuppress));
        const patMissW = clamp(patMissAmount, 0, 1) * baseStatePrio;
        const attentivePrio = baseStatePrio * (1 - patMissW);
        const listenW = clamp(listenAmount, 0, 1) * attentivePrio;
        const typingW = clamp(typingAmount, 0, 1) * attentivePrio;
        const pureListenW = listenW * (1 - typingW);
        // Thỉnh thoảng gật chậm 1 nhịp mỗi ~4.3s (mũ 6 cho cú gật êm, không giật như máy)
        const listenNodWave = Math.pow(
            Math.max(0, Math.sin(listenPhase * 1.45 - 0.6)),
            6
        );
        const listenNod = listenNodWave * 4.8 * pureListenW;

        // Lắc lư nhẹ nhàng theo nhạc (không giật theo kick bass)
        const musicEnabledNow = musicEnabled && !isBusyTalking;
        const musicFresh = musicEnabledNow && now - lastMusicInputAt < 450;
        const targetBass = musicFresh ? musicRawBass : 0;
        const targetEnergy = musicFresh
            ? clamp(musicRawEnergy * 0.7 + musicRawMid * 0.3, 0, 1)
            : 0;

        musicEnergy = damp(musicEnergy, targetEnergy, targetEnergy > musicEnergy ? 2.2 : 1.4, dt);
        musicBass = damp(musicBass, targetBass, 3.5, dt);

        musicDancePrio = clamp(
            1 - Math.max(cheekW * 0.85, flinchW * 0.9, chinW, patMissW * 0.85, listenW * 0.8, typingW * 0.85, patAmount, dizzyNorm, poutNorm, pokeReact, wakeReact, dragShakePreview, thinkW, blankW),
            0,
            1
        );

        // Chuyển tiếp mượt (smoothstep) theo độ lớn nhạc thay vì bật/tắt gắt
        const energyT = clamp((musicEnergy - 0.05) / 0.33, 0, 1);
        const grooveAmount = energyT * energyT * (3 - 2 * energyT) * musicDancePrio;

        // Giữ pha trôi đều để đầu không bao giờ bị khựng hay đổi hướng đột ngột
        if (grooveAmount > 0.01) {
            musicPhase += dt * (3.2 + musicEnergy * 0.8);
        }

        const targetSway = Math.sin(musicPhase) * grooveAmount;
        // Nhún chữ U: 1 chu kỳ lắc trái-phải đi kèm 2 nhịp nhún nhẹ ở giữa
        const targetDip = ((1 + Math.cos(musicPhase * 2)) * 0.5) * grooveAmount;

        musicSway = damp(musicSway, targetSway, 6.0, dt);
        musicDip = damp(musicDip, targetDip, 7.0, dt);
        musicDanceW = damp(musicDanceW, grooveAmount, 2.8, dt);
        // Đuôi (Param24: -1..1): vẫy chậm khi rảnh, đánh đúng cú kick khi có nhạc
        const idleTail = idleEnabled
            ? Math.sin(elapsed * 1.9) *
            0.32 *
            clamp(1 - curIdlePose.blend * 0.5, 0.25, 1) *
            (1 - blankW)
            : 0;
        const patTail = Math.sin(elapsed * 6.8) * 0.88;
        const poutTail = Math.sin(poutPhase * 8.5) * 0.45;
        const dizzyTail = Math.sin(dizzyPhase * 4.5) * 0.6;
        const patMissTail = Math.sin(patMissPhase * 2.2) * 0.06; // đuôi gần như xìu đứng yên
        const cheekTail = Math.sin(cheekPhase * 3.8) * 0.35;
        const flinchTail = Math.sin(flinchPhase * 12) * 0.28 * (1 - flinchPeek);
        const chinTail =
            Math.sin(chinPhase * (getChinMood() === "pout" ? 8.5 : 4.2)) *
            (getChinMood() === "pout" ? 0.45 : 0.52);
        const musicTail =
            TAIL_SWAY_SIGN *
            clamp(Math.sin(musicPhase - 0.7) * (0.48 + musicEnergy * 0.25) * grooveAmount, -0.75, 0.75);
        const musicDanceMix = clamp(musicDanceW, 0, 1);

        let targetTail = idleTail;
        targetTail = lerp(targetTail, musicTail, musicDanceMix);
        targetTail = lerp(targetTail, patTail, clamp(patAmount * 1.15, 0, 1));
        targetTail = lerp(targetTail, poutTail, poutNorm);
        targetTail = lerp(targetTail, dizzyTail, dizzyNorm);
        targetTail = lerp(targetTail, patMissTail, patMissW);
        targetTail = lerp(targetTail, cheekTail, cheekW);
        targetTail = lerp(targetTail, flinchTail, flinchW);
        targetTail = lerp(targetTail, chinTail, chinW);
        targetTail = lerp(targetTail, 0, blankW * 0.9);

        const tailRate = lerp(4.8, 7.5, Math.max(musicDanceMix * 0.6, patAmount, poutNorm));
        curTail = damp(curTail, clamp(targetTail, -1, 1), tailRate, dt);
        // Đuôi dựng (Part17) / cụp (Part16) độc lập với Param24
        const tailForceDown =
            dizzyTimeLeft > 0 ||
            dizzyNorm > 0.1 ||
            poutTimeLeft > 0 ||
            poutNorm > 0.1 ||
            assistantState === "disconnected" ||
            blankW > 0.25 ||
            patMissTimeLeft > 0 ||
            patMissW > 0.15 ||
            (chinW > 0.2 && getChinMood() === "pout") ||
            isNappingNow;

        const tailWantUp =
            pokeReact > 0.15 ||
            cheekW > 0.15 ||
            (flinchW > 0.15 && flinchPhase < 0.55) ||
            (chinW > 0.15 && getChinMood() !== "pout") ||
            wakeReact > 0.25 ||
            headpatActive ||
            heartEyeAmount > 0.2 ||
            starEyeAmount > 0.2 ||
            blepAmount > 0.2 ||
            listenW > 0.25 ||
            typingW > 0.2 ||
            (musicEnabledNow && musicEnergy > 0.22 && musicDancePrio > 0.4);

        const tailUpTarget =
            tailMode === "up"
                ? 1
                : tailMode === "down" || tailForceDown
                    ? 0
                    : tailWantUp
                        ? 1
                        : TAIL_DEFAULT_UP
                            ? 1
                            : 0;
        // Dựng nhanh kiểu mèo khoái chí/giật mình, cụp mềm hơn nửa nhịp
        const tailUpRate = tailUpTarget ? 12.0 : 8.5;
        tailUpAmount = damp(tailUpAmount, tailUpTarget, tailUpRate, dt);
        // Chỉ cầm mic (Part8) khi AI đang phản hồi bằng TTS thật; câu thoại tĩnh (testSpeaking) giữ tay thường
        const micArmTarget =
            ttsMicPoseEnabled && externalMouth !== null && dizzyNorm < 0.25 ? 1 : 0;
        const micArmRate = micArmTarget ? 16.0 : 12.0;
        micArmUpAmount = damp(micArmUpAmount, micArmTarget, micArmRate, dt);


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

        // 8. Đảo mắt tự nhiên khi rảnh
        if (
            idleEnabled &&
            !pointerActive &&
            patAmount < 0.2 &&
            dizzyNorm < 0.1 &&
            poutNorm < 0.1 &&
            thinkW < 0.1 &&
            blankW < 0.1 &&
            listenW < 0.1 &&
            typingW < 0.1 &&
            cheekW < 0.1 && flinchW < 0.1 &&
            chinW < 0.1 &&
            patMissW < 0.1 &&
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
            musicDanceW * 0.25 -
            listenW * 0.35 -
            typingW * 0.95 -
            idleBeanPose * 0.72 -
            patMissW * 0.85 -
            cheekW * 0.85 - flinchW * 0.95 -
            chinW * 0.92 -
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

        const musicAngleX = HEAD_TURN_SIGN * (musicSway * 5.0) * musicDancePrio;
        const musicAngleY = (-musicDip * 3.6 + musicBass * 1.2) * musicDancePrio;
        const musicAngleZ = HEAD_TILT_SIGN * (musicSway * 6.5) * musicDancePrio;
        const musicBodyX = musicSway * 2.8 * musicDancePrio;
        const musicBodyY = (-musicDip * 1.4 + musicBass * 0.6) * musicDancePrio;
        const musicBodyZ = musicSway * 2.5 * musicDancePrio;

        const typingDir = typingTargetX >= 0 ? 1 : -1;
        const typingBob = Math.sin(typingPhase * 2.4) * 1.4;
        const listenAngleX =
            HEAD_TURN_SIGN * Math.sin(listenPhase * 0.7) * 3.5 * pureListenW;
        const listenAngleY = (2.2 - listenNod) * pureListenW;
        const listenAngleZ =
            HEAD_TILT_SIGN *
            (-8.5 + Math.sin(listenPhase * 0.9) * 1.5) *
            pureListenW;
        const listenBodyY = (1.5 - listenNodWave * 1.4) * pureListenW;
        const listenBodyZ = -2.2 * pureListenW;

        const typingAngleX = HEAD_TURN_SIGN * (typingTargetX * 20) * typingW;
        const typingAngleY = (typingTargetY * 14 + typingBob) * typingW;
        const typingAngleZ =
            HEAD_TILT_SIGN *
            (typingDir * 7.5 + Math.sin(typingPhase * 1.3) * 1.2) *
            typingW;
        const typingBodyX = typingTargetX * 5.5 * typingW;
        const typingBodyY =
            (typingTargetY * 2.5 - Math.abs(Math.sin(typingPhase * 1.2)) * 0.8) *
            typingW;
        const typingBodyZ = typingDir * 2.4 * typingW;
        const patMissAngleX =
            HEAD_TURN_SIGN *
            (-patMissSide * 8.5 + Math.sin(patMissPhase * 1.3) * 1.6) *
            patMissW;
        const patMissAngleY =
            (-13.5 - Math.sin(patMissPhase * 2.1) * 1.8) * patMissW;
        const patMissAngleZ =
            HEAD_TILT_SIGN *
            (patMissSide * 11.5 + Math.sin(patMissPhase * 1.6) * 1.8) *
            patMissW;
        const patMissBodyY = -4.5 * patMissW;
        const patMissBodyZ = patMissSide * 3.8 * patMissW;
        const cheekAngleX =
            HEAD_TURN_SIGN * (-cheekSide * 12.5 + Math.sin(cheekPhase * 2.4) * 1.2) * cheekW;
        const cheekAngleY = -3.8 * cheekW;
        const cheekAngleZ = HEAD_TILT_SIGN * (-cheekSide * 6.5) * cheekW;
        const cheekBodyX = -cheekSide * 3.2 * cheekW;
        const cheekBodyZ = -cheekSide * 2.8 * cheekW;

        const flinchAngleX =
            HEAD_TURN_SIGN * (-flinchSide * lerp(13, 4.5, flinchPeek)) * flinchW;
        const flinchAngleY = lerp(-7.5, -2.0, flinchPeek) * flinchW;
        const flinchAngleZ =
            HEAD_TILT_SIGN * (-flinchSide * lerp(9.5, 4.0, flinchPeek)) * flinchW;
        const flinchBodyY = lerp(-2.8, -1.0, flinchPeek) * flinchW;
        const flinchBodyZ = -flinchSide * lerp(3.4, 1.4, flinchPeek) * flinchW;
        const chinAngleX = HEAD_TURN_SIGN * (chinX * 30) * chinW;
        const chinAngleY = chinY * 26 * chinW;
        const chinAngleZ =
            HEAD_TILT_SIGN * (chinX * -11 + Math.sin(chinPhase * 2.1) * 1.4) * chinW;
        const chinBodyX = chinX * 10 * chinW;
        const chinBodyY = chinY * 5.5 * chinW;
        const chinBodyZ = chinX * -4.2 * chinW;
        const earW = clamp(earAmount, 0, 1) * statePriority;
        const earTwitch = Math.sin(earPhase * 28) * Math.exp(-earPhase * 4.2);
        const earAngleX = HEAD_TURN_SIGN * (-earSide * 8 + earTwitch * 6) * earW;
        const earAngleY = (-15 + earTwitch * 5) * earW;
        const earAngleZ = HEAD_TILT_SIGN * (-earSide * 9 + earTwitch * 4) * earW;
        const earBodyY = -10 * earW;
        const earBodyZ = -earSide * 3.5 * earW;
        const peekW = clamp(taskbarPeekAmount, 0, 1) * statePriority;
        const peekLookDir =
            taskbarPeekPhase < 0.4
                ? 0
                : taskbarPeekPhase < 1.35
                    ? -1
                    : taskbarPeekPhase < 2.4
                        ? 1
                        : 0;
        const peekEarPulse =
            (Math.exp(-Math.pow((taskbarPeekPhase - 0.62) / 0.16, 2)) +
                Math.exp(-Math.pow((taskbarPeekPhase - 1.82) / 0.16, 2))) *
            Math.sin(taskbarPeekPhase * 24);
        const peekAngleX = HEAD_TURN_SIGN * (peekLookDir * 15) * peekW;
        const peekAngleY = (4 + peekEarPulse * 8.5) * peekW;
        const peekAngleZ =
            HEAD_TILT_SIGN * (peekLookDir * 5 + peekEarPulse * 5.5) * peekW;
        const edgeInwardDir: -1 | 1 = edgeSide === "right" ? -1 : 1;
        const edgeW = clamp(edgePeekAmount, 0, 1) * statePriority;
        const edgeAngleX = HEAD_TURN_SIGN * (edgeInwardDir * 16) * edgeW;
        const edgeAngleY = (2.5 + Math.sin(edgePeekPhase * 1.4) * 1.2) * edgeW;
        const edgeAngleZ = HEAD_TILT_SIGN * (edgeInwardDir * 11.5) * edgeW;
        const targetAngleX =
            idleAngleX * (pointerActive ? 0.45 : 1) * gazeWeight +
            lookX * 28 +
            patAngleX +
            dragHeadX +
            dizzyAngleX +
            pokeAngleX +
            poutAngleX +
            thinkAngleX +
            musicAngleX +
            listenAngleX +
            typingAngleX +
            patMissAngleX +
            cheekAngleX +
            flinchAngleX +
            chinAngleX +
            earAngleX +
            peekAngleX +
            edgeAngleX +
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
            musicAngleY +
            listenAngleY +
            typingAngleY +
            patMissAngleY +
            cheekAngleY +
            flinchAngleY +
            chinAngleY +
            earAngleY +
            peekAngleY +
            edgeAngleY +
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
            musicAngleZ +
            HEAD_TILT_SIGN * blepSide * blepTiltDeg * blepAmount +
            HEAD_TILT_SIGN * idleBeanSide * 7.5 * idleBeanPose +
            listenAngleZ +
            typingAngleZ +
            patMissAngleZ +
            cheekAngleZ +
            flinchAngleZ +
            chinAngleZ +
            peekAngleZ +
            earAngleZ +
            edgeAngleZ +
            curIdlePose.angleZ;

        const bodyIdleScale = 1 - blankW * 0.88;
        const targetBodyX =
            idleBodyX * bodyIdleScale +
            lookX * 14 +
            patBodyLean * 6 * patAmount +
            dragSpringPos * 6 +
            awayDir * 5 * poutNorm +
            3.2 * thinkW +
            musicBodyX +
            typingBodyX +
            cheekBodyX +
            chinBodyX +
            curIdlePose.bodyX;
        const targetBodyY =
            idleBodyY * bodyIdleScale +
            lookY * 5.5 -
            1.5 * blankW +
            musicBodyY +
            listenBodyY +
            typingBodyY +
            patMissBodyY +
            flinchBodyY +
            chinBodyY +
            earBodyY +
            curIdlePose.bodyY;
        const targetBodyZ =
            idleBodyZ * bodyIdleScale +
            lookX * -5.5 +
            patBodyLean * 7 * patAmount +
            dragSpringPos * 8 +
            Math.sin(dizzyPhase * 3.1) * 7 * dizzyNorm +
            awayDir * 6 * poutNorm +
            (5.0 + Math.sin(thinkPhase * 0.9) * 1.0) * thinkW -
            2.5 * blankW +
            musicBodyZ +
            listenBodyZ +
            typingBodyZ +
            patMissBodyZ +
            cheekBodyZ +
            flinchBodyZ +
            chinBodyZ +
            earBodyZ +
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
        const listenEyeX = Math.sin(listenPhase * 0.7) * 0.14;
        const listenEyeY = 0.08 - listenNodWave * 0.06;
        const typingEyeX = clamp(typingTargetX * 0.95, -0.9, 0.9);
        const typingEyeY = clamp(typingTargetY * 0.85, -0.75, 0.75);
        const eyeWithListenX = lerp(eyeWithIdleX, listenEyeX, pureListenW * 0.45);
        const eyeWithListenY = lerp(eyeWithIdleY, listenEyeY, pureListenW * 0.45);
        const eyeWithTypingX = lerp(eyeWithListenX, typingEyeX, typingW);
        const eyeWithTypingY = lerp(eyeWithListenY, typingEyeY, typingW);
        const patMissEyeX = -patMissSide * 0.18;
        const patMissEyeY = -0.78;
        const eyeWithPatMissX = lerp(eyeWithTypingX, patMissEyeX, patMissW);
        const eyeWithPatMissY = lerp(eyeWithTypingY, patMissEyeY, patMissW);
        const eyeWithCheekX = lerp(eyeWithPatMissX, -cheekSide * 0.62, cheekW);
        const eyeWithCheekY = lerp(eyeWithPatMissY, -0.14, cheekW);
        const eyeWithFlinchX = lerp(eyeWithCheekX, flinchSide * 0.58, flinchW * flinchPeek);
        const eyeWithFlinchY = lerp(eyeWithCheekY, 0.12, flinchW * flinchPeek);
        const chinEyeBaseX = lerp(-chinX * 0.42, chinX * 0.35, Math.max(chinStarAmount, chinBlepAmount));
        const chinEyeTargetX = lerp(chinEyeBaseX, -chinX * 0.55, chinPoutAmount);
        const chinEyeTargetY = lerp(
            -0.12 + chinY * 0.28,
            0.16 + chinY * 0.2,
            Math.max(chinStarAmount, chinBeanAmount)
        );
        const eyeWithChinX = lerp(eyeWithFlinchX, chinEyeTargetX, chinW);
        const eyeWithChinY = lerp(eyeWithFlinchY, chinEyeTargetY, chinW);
        const eyeWithStateX = lerp(lerp(eyeWithChinX, thinkEyeX, thinkW), 0, blankW);
        const eyeWithStateY = lerp(lerp(eyeWithChinY, thinkEyeY, thinkW), -0.05, blankW);
        const eyeWithBeanX = lerp(eyeWithStateX, idleBeanSide * 0.35, idleBeanPose);
        const eyeWithBeanY = lerp(eyeWithStateY, 0.16, idleBeanPose);
        const eyeWithPoutX = lerp(eyeWithBeanX, awayDir * 0.72, poutNorm);
        const eyeWithPoutY = lerp(eyeWithBeanY, 0.14, poutNorm * 0.7);
        const spinX = Math.cos(dizzyPhase * 11.5) * 0.92;
        const spinY = Math.sin(dizzyPhase * 11.5) * 0.92;
        const peekEyeX = peekLookDir * 0.72;
        const peekEyeY = peekLookDir === 0 ? 0.22 : 0.08;
        const edgeEyeX = edgeInwardDir * 0.72;
        const edgeEyeY = 0.08;
        const targetEyeX = lerp(
            lerp(lerp(eyeWithPoutX, peekEyeX, peekW * 0.85), edgeEyeX, edgeW * 0.88),
            spinX,
            dizzyNorm
        );
        const targetEyeY = lerp(
            lerp(lerp(eyeWithPoutY, peekEyeY, peekW * 0.85), edgeEyeY, edgeW * 0.88),
            spinY,
            dizzyNorm
        );

        const activeEnergy = Math.max(
            chinW * 0.95,
            cheekW * 0.85, flinchW * 1.0,
            patAmount,
            dizzyNorm,
            dragShakePreview,
            pokeWide,
            wakeWide,
            poutNorm,
            thinkW * 0.85,
            blankW * 0.7,
            listenW * 0.35,
            typingW * 0.45,
            musicDanceW * 0.25,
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
        const browLift =
            (idleEnabled ? (baseBreathWave - 0.5) * 0.08 + idleAngleY * 0.012 : 0) +
            0.28 * patAmount * (1 - patMissW) +
            0.38 * pokeWide +
            0.26 * wakeWide -
            0.28 * poutNorm +
            (0.24 + listenNodWave * 0.1) * pureListenW +
            0.2 * typingW +
            0.2 * typingW -
            0.34 * patMissW +
            0.16 * cheekW -
            0.22 * flinchW * (1 - flinchPeek * 0.7) +
            (0.14 *
                clamp(
                    1 - Math.max(chinStarAmount, chinBeanAmount, chinBlepAmount, chinPoutAmount),
                    0,
                    1
                ) +
                0.24 * chinStarAmount -
                0.24 * chinPoutAmount) *
            chinW;
        curBrowLY = damp(curBrowLY, clamp(browLift, -1, 1), 10, dt);
        curBrowRY = damp(curBrowRY, clamp(browLift, -1, 1), 10, dt);

        // 10. Chớp mắt tự nhiên
        if (
            (patAmount > 0.25 ||
                dizzyNorm > 0.2 ||
                pokeWide > 0.2 ||
                blankW > 0.25 ||
                cheekW > 0.25 ||
                (blepTimeLeft > 0 && blepWink) ||
                beanEyeAmount > 0.2 ||
                flinchW > 0.15 ||
                chinStarAmount * chinW > 0.2 ||
                chinBeanAmount * chinW > 0.2 ||
                chinBlepAmount * chinW > 0.2 ||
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

        if (taskbarMode !== "none") {
            const targetV =
                taskbarMode === "hidden"
                    ? TASKBAR_V_HIDDEN
                    : taskbarMode === "tucked"
                        ? TASKBAR_V_TUCKED
                        : TASKBAR_V_PEEK;
            const pt = modelUVToScreenFn(0.5, targetV);
            if (pt) {
                const neutralY = pt.y - lastAppliedSinkY - lastAppliedExtraY;
                targetTaskbarSinkY = Math.max(0, window.innerHeight - neutralY);
            }
        } else {
            targetTaskbarSinkY = 0;
        }
        const sinkRate =
            taskbarMode === "none"
                ? 10.5
                : taskbarMode === "peek"
                    ? 9.2
                    : 7.5;
        curTaskbarSinkY = damp(curTaskbarSinkY, targetTaskbarSinkY, sinkRate, dt);
        if (taskbarMode === "none" && curTaskbarSinkY < 0.35) {
            curTaskbarSinkY = 0;
        }

        const sinkChanged =
            Math.abs(curTaskbarSinkY - lastEmittedSinkY) > 0.25 ||
            (curTaskbarSinkY === 0 && lastEmittedSinkY !== 0);
        if (sinkChanged || taskbarMode !== lastEmittedTaskbarMode) {
            lastEmittedSinkY = curTaskbarSinkY;
            lastEmittedTaskbarMode = taskbarMode;
            onTaskbarSinkFrame?.(curTaskbarSinkY, taskbarMode);
        }

        const peekActive =
            taskbarMode === "peek" &&
            !headpatActive &&
            earAmount < 0.1 &&
            dizzyNorm < 0.1 &&
            poutNorm < 0.1;
        taskbarPeekAmount = damp(taskbarPeekAmount, peekActive ? 1 : 0, peekActive ? 8.5 : 10.0, dt);
        if (taskbarMode === "peek") {
            taskbarPeekPhase += dt;
            if (taskbarPeekPhase >= 0.55 && peekTwitchStep === 0) {
                peekTwitchStep = 1;
                pendingDoubleBlink = true;
                blinkPhase = "closing";
            } else if (taskbarPeekPhase >= 1.75 && peekTwitchStep === 1) {
                peekTwitchStep = 2;
                pendingDoubleBlink = true;
                blinkPhase = "closing";
            }
        }
        if (edgeSide !== "none" && edgeMode !== "none") {
            const targetU =
                edgeSide === "right"
                    ? edgeMode === "peek"
                        ? 0.61
                        : 0.45
                    : edgeMode === "peek"
                        ? 0.39
                        : 0.55;
            const pt = modelUVToScreenFn(targetU, 0.25);
            if (pt) {
                const neutralX = pt.x - lastAppliedEdgeX - lastAppliedExtraX;
                targetEdgeTuckX =
                    edgeSide === "right"
                        ? Math.max(0, window.innerWidth - neutralX)
                        : Math.min(0, -neutralX);
            }
        } else {
            targetEdgeTuckX = 0;
        }
        const edgeRate = edgeMode === "none" ? 9.0 : edgeMode === "peek" ? 7.5 : 6.0;
        curEdgeTuckX = damp(curEdgeTuckX, targetEdgeTuckX, edgeRate, dt);
        if (edgeMode === "none" && Math.abs(curEdgeTuckX) < 0.35) {
            curEdgeTuckX = 0;
        }
        const edgeKey = `${edgeSide}:${edgeMode}`;
        const edgeChanged =
            Math.abs(curEdgeTuckX - lastEmittedEdgeX) > 0.25 ||
            (curEdgeTuckX === 0 && lastEmittedEdgeX !== 0);
        if (edgeChanged || edgeKey !== lastEmittedEdgeKey) {
            lastEmittedEdgeX = curEdgeTuckX;
            lastEmittedEdgeKey = edgeKey;
            onEdgeTuckFrame?.(curEdgeTuckX, edgeSide, edgeMode);
        }

        const edgePeekActive =
            edgeSide !== "none" &&
            edgeMode === "peek" &&
            !headpatActive &&
            dizzyNorm < 0.1 &&
            poutNorm < 0.1;
        edgePeekAmount = damp(
            edgePeekAmount,
            edgePeekActive ? 1 : 0,
            edgePeekActive ? 7.0 : 8.5,
            dt
        );
        if (edgeMode === "peek") edgePeekPhase += dt;

        if (smirkTimeLeft > 0) {
            smirkTimeLeft = Math.max(0, smirkTimeLeft - dt);
        }
        const smirkTarget =
            smirkTimeLeft > 0 && dizzyNorm < 0.2 && poutNorm < 0.2 ? 1 : 0;
        smirkAmount = damp(smirkAmount, smirkTarget, smirkTarget ? 10.0 : 5.5, dt);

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
        writeBinding("tail", curTail);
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

        const flinchPeek = clamp((flinchPhase - 0.44) / 0.34, 0, 1);
        const chinW = clamp(chinAmount, 0, 1) * statePriority;
        const chinStarW = clamp(chinStarAmount * chinW, 0, 1);
        const chinBeanW = clamp(chinBeanAmount * chinW, 0, 1);
        const chinPoutW = clamp(chinPoutAmount * chinW, 0, 1);
        const chinShyW = clamp(
            chinW * (1 - Math.max(chinStarAmount, chinBeanAmount, chinBlepAmount, chinPoutAmount)),
            0,
            1
        );
        const flinchW = clamp(flinchAmount, 0, 1) * statePriority * (1 - chinW);
        const cheekW = clamp(cheekAmount, 0, 1) * statePriority * (1 - flinchW) * (1 - chinW);
        const reactSuppress = Math.max(cheekW, flinchW, chinW);
        const thinkW = clamp(thinkAmount, 0, 1) * statePriority * (1 - reactSuppress);
        const blankW = clamp(blankAmount, 0, 1) * statePriority * (1 - thinkW) * (1 - reactSuppress);
        const effectiveIdlePriority = idlePriority * (1 - Math.max(thinkW, blankW, reactSuppress));
        const baseFacePrio = statePriority * (1 - thinkW) * (1 - blankW) * (1 - reactSuppress);
        const patMissW = clamp(patMissAmount, 0, 1) * baseFacePrio;
        const listenW = clamp(listenAmount, 0, 1) * baseFacePrio * (1 - patMissW);
        const typingW = clamp(typingAmount, 0, 1) * baseFacePrio * (1 - patMissW);
        const tenseEyeW = clamp(pokeExprAmount * (1 - dizzyNorm), 0, 1);
        const heartEyeW = clamp(
            heartEyeAmount * (1 - dizzyNorm) * (1 - poutNorm) * (1 - tenseEyeW),
            0,
            1
        );
        const starEyeW = clamp(
            Math.max(
                starEyeAmount * (1 - dizzyNorm) * (1 - poutNorm) * (1 - reactSuppress),
                chinStarW
            ) *
            (1 - tenseEyeW) *
            (1 - heartEyeW),
            0,
            1
        );
        const patMissBean = PAT_MISS_EYES === "bean" ? patMissW : 0;
        const patMissWhite = PAT_MISS_EYES === "white" ? patMissW : 0;
        const beanEyeRaw = clamp(
            Math.max(
                Math.max(beanEyeAmount, patMissBean) * (1 - reactSuppress),
                chinBeanW
            ) *
            (1 - dizzyNorm) *
            (1 - poutNorm) *
            (1 - heartEyeW) *
            (1 - starEyeW),
            0,
            1
        );
        const beanEyeW = beanEyeRaw * (1 - tenseEyeW);
        const whiteEyeW = clamp(
            Math.max(blankW, patMissWhite) *
            (1 - tenseEyeW) *
            (1 - heartEyeW) *
            (1 - starEyeW) *
            (1 - beanEyeW),
            0,
            1
        );
        const shadowW = clamp(
            Math.max(poutNorm * (1 - dizzyNorm * 0.7), patMissW * PAT_MISS_SHADOW, chinPoutW * 0.42),
            0,
            1
        );
        const isTalking = testSpeaking || externalMouth !== null;
        const hasRealSpeech = externalMouth !== null;
        const surpriseW = hasRealSpeech ? 0 : tenseEyeW;
        const caretW = isTalking
            ? 0
            : clamp(Math.max(blankW, PAT_MISS_CARET_MOUTH ? patMissW : 0), 0, 1) *
            (1 - surpriseW);
        const isNappingNow =
            isNappingVfx ||
            (curIdlePose.blend > 0.12 &&
                curIdlePose.eyeOpenMix > 0.5 &&
                curIdlePose.eyeOpen < 0.25);
        const blepGlobalBlocked =
            hasRealSpeech ||
            surpriseW > 0.01 ||
            caretW > 0.01 ||
            dizzyTimeLeft > 0 ||
            dizzyNorm > 0.05 ||
            isNappingNow;
        const chinBlepW = blepGlobalBlocked ? 0 : clamp(chinBlepAmount * chinW, 0, 1);
        const blepBlocked =
            blepGlobalBlocked ||
            assistantState === "thinking" ||
            assistantState === "disconnected" ||
            thinkW > 0.05 ||
            blankW > 0.05 ||
            cheekAmount > 0.1 ||
            flinchAmount > 0.1 ||
            chinAmount > 0.1;
        const normalBlepW = blepBlocked ? 0 : clamp(blepAmount, 0, 1);
        const blepW = clamp(Math.max(normalBlepW, chinBlepW), 0, 1);
        const winkW = normalBlepW * (blepWink ? 1 : 0) * (1 - patAmount);
        const chinWinkSide: -1 | 1 = chinX >= 0 ? -1 : 1;
        const chinWinkW = chinBlepW * 0.95;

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
        eyeL = lerp(eyeL, 1.0, Math.max(wideMix, tenseEyeW, starEyeW, beanEyeW));
        eyeR = lerp(eyeR, 1.0, Math.max(wideMix, tenseEyeW, starEyeW, beanEyeW));
        if (PAT_MISS_EYES === "white") {
            eyeL = lerp(eyeL, 0.88, patMissW);
            eyeR = lerp(eyeR, 0.88, patMissW);
        } else if (PAT_MISS_EYES === "sad") {
            eyeL = lerp(eyeL, eyeL * 0.46, patMissW);
            eyeR = lerp(eyeR, eyeR * 0.46, patMissW);
        }

        eyeL = lerp(eyeL, Math.min(eyeL, 0.86), cheekW);
        eyeR = lerp(eyeR, Math.min(eyeR, 0.86), cheekW);
        const flinchEyeL = lerp(0, flinchSide === 1 ? 0.38 : 0.62, flinchPeek);
        const flinchEyeR = lerp(0, flinchSide === 1 ? 0.62 : 0.38, flinchPeek);
        eyeL = lerp(eyeL, flinchEyeL, flinchW);
        eyeR = lerp(eyeR, flinchEyeR, flinchW);
        eyeL = lerp(eyeL, Math.min(eyeL, 0.86), chinShyW);
        eyeR = lerp(eyeR, Math.min(eyeR, 0.86), chinShyW);
        eyeL = lerp(eyeL, 0.72, chinPoutW);
        eyeR = lerp(eyeR, 0.72, chinPoutW);
        eyeL = lerp(eyeL, 1.0, Math.max(chinStarW, chinBeanW));
        eyeR = lerp(eyeR, 1.0, Math.max(chinStarW, chinBeanW));
        const patEyeMix = clamp(
            patAmount * 1.35 * (1 - dizzyNorm * 0.65) * (1 - poutNorm * 0.8) * (1 - heartEyeW) * (1 - patMissW),
            0,
            1
        );
        const rawEyeLOpen = lerp(lerp(eyeL, PAT_EYE_OPEN_TARGET, patEyeMix), 0.96, heartEyeW);
        const rawEyeROpen = lerp(lerp(eyeR, PAT_EYE_OPEN_TARGET, patEyeMix), 0.96, heartEyeW);
        const eyeLOpenBase =
            blepSide === -1
                ? lerp(rawEyeLOpen, 0, winkW)
                : lerp(rawEyeLOpen, Math.max(rawEyeLOpen, 0.94), winkW);
        const eyeROpenBase =
            blepSide === 1
                ? lerp(rawEyeROpen, 0, winkW)
                : lerp(rawEyeROpen, Math.max(rawEyeROpen, 0.94), winkW);
        const eyeLOpen =
            chinWinkSide === -1
                ? lerp(eyeLOpenBase, 0, chinWinkW)
                : lerp(eyeLOpenBase, Math.max(eyeLOpenBase, 0.95), chinWinkW);
        const eyeROpen =
            chinWinkSide === 1
                ? lerp(eyeROpenBase, 0, chinWinkW)
                : lerp(eyeROpenBase, Math.max(eyeROpenBase, 0.95), chinWinkW);

        const musicSmile = clamp((musicEnergy - 0.15) * 0.45, 0, 0.28) * musicDancePrio;
        const baseSmile = Math.max(
            Math.max(listenW * 0.14, typingW * 0.2),
            patAmount * 1.25,
            curIdlePose.eyeSmile * effectiveIdlePriority,
            musicSmile
        );
        const smileBlend = clamp(
            baseSmile *
            (1 - dizzyNorm * 0.6) *
            (1 - poutNorm * 0.85) *
            (1 - thinkW) *
            (1 - blankW) *
            (1 - tenseEyeW) *
            (1 - beanEyeW) *
            (1 - patMissW) *
            (1 - reactSuppress) *
            (1 - heartEyeW * 0.7),
            0,
            1
        );

        // const isTalking = testSpeaking || externalMouth !== null;

        const neutralMouthForm = lerp(
            0.12,
            curIdlePose.mouthForm,
            curIdlePose.mouthFormMix * effectiveIdlePriority
        );
        const stateMouthForm = lerp(
            lerp(lerp(neutralMouthForm, -0.14, idleBeanPose), -0.48, thinkW),
            -0.1,
            blankW
        );
        const attentiveMouthForm = lerp(
            stateMouthForm,
            0.32,
            Math.max(listenW * 0.7, typingW * 0.85)
        );
        const patMissMouthForm = lerp(
            attentiveMouthForm,
            -1.0,
            patMissW * (isTalking ? 0.2 : 1)
        );
        const baseMouthForm = isTalking
            ? Math.max(0.25, patAmount * 0.9)
            : lerp(patMissMouthForm, 1.0, patAmount * (1 - patMissW * 0.85));
        const cheekMouthForm = lerp(baseMouthForm, -0.22, cheekW * (isTalking ? 0.2 : 1));
        const flinchMouthForm = lerp(
            cheekMouthForm,
            lerp(-0.58, -0.24, flinchPeek),
            flinchW * (isTalking ? 0.2 : 1)
        );
        const chinTargetMouthForm = lerp(
            lerp(lerp(-0.18, 0.78, chinStarAmount), -0.12, chinBeanAmount),
            -0.68,
            chinPoutAmount
        );
        const chinMouthForm = lerp(
            flinchMouthForm,
            chinTargetMouthForm,
            chinW * (isTalking ? 0.2 : 1)
        );
        const poutMouthForm = lerp(chinMouthForm, -0.68, poutNorm * (isTalking ? 0.35 : 1));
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
                clamp(0.2 + Math.sin(dizzyPhase * 6.5) * 0.14, 0.04, 0.38) * dizzyNorm,
                0.16 * shakePanic,
                0.34 * pokeWide,
                0.2 * wakeWide,
                0.08 * idleBeanPose,
                0.12 * patMissW * (PAT_MISS_CARET_MOUTH ? 0 : 1),
                0.08 * cheekW * Math.max(0, 1 - cheekPhase * 1.4),
                lerp(0.24, 0.04, flinchPeek) * flinchW,
                0.08 * chinShyW * Math.max(0, 1 - chinPhase * 1.4),
                0.18 * chinStarW,
                0.1 * chinBeanW
            );

        const effectiveBlush = Math.max(
            blushAmount,
            dizzyNorm * 0.6,
            shakePanic * 0.35,
            poutNorm * 0.55,
            pokeWide * 0.32,
            patMissW * 0.45,
            cheekW * 0.92,
            flinchW * 0.25,
            chinW * 0.76,
            chinShyW * 0.92,
            curIdlePose.blush * effectiveIdlePriority
        );
        const browAttentive = 0.12 * listenW * (1 - typingW) + 0.14 * typingW;
        const browLAngle = clamp(
            curIdlePose.browAngle * effectiveIdlePriority -
            0.48 * thinkW -
            0.20 * blankW -
            0.55 * dizzyNorm -
            0.65 * poutNorm +
            browAttentive
            + PAT_MISS_BROW_SIGN * (1.0 * patMissW + 0.52 * cheekW)
            - 0.55 * flinchW * (1 - flinchPeek * 0.55) + PAT_MISS_BROW_SIGN * 0.48 * chinShyW
            + 0.16 * chinStarW
            - 0.62 * chinPoutW,
            -1,
            1
        );
        const browRAngle = clamp(
            curIdlePose.browAngle * effectiveIdlePriority +
            0.28 * thinkW -
            0.20 * blankW -
            0.55 * dizzyNorm -
            0.65 * poutNorm +
            browAttentive
            + PAT_MISS_BROW_SIGN * (1.0 * patMissW + 0.52 * cheekW)
            - 0.55 * flinchW * (1 - flinchPeek * 0.55) + PAT_MISS_BROW_SIGN * 0.48 * chinShyW
            + 0.16 * chinStarW
            - 0.62 * chinPoutW,
            -1,
            1
        );

        writeBinding("eyeLOpen", eyeLOpen);
        writeBinding("eyeROpen", eyeROpen);
        const flinchSquintSmile = flinchW * (1 - flinchPeek) * FLINCH_SQUEEZE_SMILE;
        const eyeLSmileFinal = Math.max(
            blepSide === -1 ? Math.max(smileBlend, winkW * 0.95) : smileBlend,
            chinWinkSide === -1 ? chinWinkW * 0.92 : 0,
            flinchSquintSmile
        );
        const eyeRSmileFinal = Math.max(
            blepSide === 1 ? Math.max(smileBlend, winkW * 0.95) : smileBlend,
            chinWinkSide === 1 ? chinWinkW * 0.92 : 0,
            flinchSquintSmile
        );
        writeNormalized01("eyeLSmile", eyeLSmileFinal);
        writeNormalized01("eyeRSmile", eyeRSmileFinal);
        writeNormalized01("blush", effectiveBlush);
        writeNormalized01("wideEyes", wideMix);
        writeNormalized01(
            "puffyCheeks",
            clamp(Math.max(chinShyW * 0.28, chinPoutW * 0.95, poutNorm * (1 - dizzyNorm * 0.7), patMissW * PAT_MISS_PUFFY, cheekW * 0.55), 0, 1)
        );

        writeRange01("whiteEyes", whiteEyeW);
        writeRange01("eyeTense", tenseEyeW);
        writeRange01("beanEyes", beanEyeW);
        writeRange01("eyeLayer6", Math.max(tenseEyeW, beanEyeRaw));
        writeRange01("starEyes", starEyeW);
        writeRange01("heartEyes", heartEyeW);
        writeRange01("shadow", shadowW);
        writeRange01("tongueOut", blepW);
        const smirkW = hasRealSpeech
            ? 0
            : clamp(
                smirkAmount * (1 - dizzyNorm) * (1 - poutNorm) * (1 - surpriseW) * (1 - caretW),
                0,
                1
            );
        // Nếu Console log [Stheno] Mapped ghi smirk: Param41 [..., -1..1] với -1 là tắt, đổi sang writeRange01
        writeNormalized01("smirk", smirkW);
        writeRange01("mouthSurprise", surpriseW);
        writeRange01("mouthCaret", caretW);
        writeMouthPartOpacity(1 - clamp(Math.max(surpriseW, caretW), 0, 1));
        writeTailPoseOpacity(tailUpAmount);
        writeArmPoseOpacity(micArmUpAmount);
        if (bindings.browLAngle) writeBinding("browLAngle", browLAngle);
        if (bindings.browRAngle) writeBinding("browRAngle", browRAngle);
        const mouthOpenWithBlep = hasRealSpeech
            ? mouthOpenFinal
            : lerp(mouthOpenFinal, 0.08, blepW); // chỉnh 0.08 nếu rig cần hé rộng/khép hơn
        const mouthFormFinal = lerp(mouthForm, 0.65, blepW);
        writeBinding("mouthOpenY", mouthOpenWithBlep);
        writeBinding("mouthForm", mouthFormFinal);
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

    const startBlep = (
        durationSec = 0.9,
        opts?: { wink?: boolean; side?: -1 | 1; tiltDeg?: number; overridePout?: boolean }
    ) => {
        blepTimeLeft = Math.max(blepTimeLeft, clamp(durationSec, 0.35, 3.0));
        blepWink = opts?.wink ?? false;
        blepSide = opts?.side ?? (Math.random() < 0.5 ? -1 : 1);
        blepTiltDeg = clamp(opts?.tiltDeg ?? 6.5, 0, 14);
        blepOverridePout = opts?.overridePout ?? false;
        if (blepOverridePout) {
            poutTimeLeft = 0;
            pendingReconcileBlep = false;
            lastPatWhilePoutAt = -Infinity;
            pokeExprTimeLeft = 0;
            pokeExprAmount = 0;
        }
        idleBlepTimeLeft = 0;
        idleBlepCooldown = randRange(60, 90);
    };

    const triggerPout = (durationSec = 3.8, side: -1 | 1 = 1) => {
        idleDirector.notifyInteraction();
        poutSide = side;
        poutTimeLeft = Math.max(poutTimeLeft, clamp(durationSec, 0.8, 20));
        pendingReconcileBlep = false;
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
        screenToModelUV(screenX: number, screenY: number) {
            if (!model.toLocal) return null;
            const lb = getLocalBox();
            if (!lb) return null;
            const pt = model.toLocal({ x: screenX, y: screenY });
            if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
            return {
                u: (pt.x - lb.x) / lb.width,
                v: (pt.y - lb.y) / lb.height,
            };
        },
        modelUVToScreen(u: number, v: number) {
            return modelUVToScreenFn(u, v);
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
            const prevSide: -1 | 1 =
                Math.abs(patHeadLean) > 0.08
                    ? patHeadLean > 0
                        ? 1
                        : -1
                    : Math.random() < 0.5
                        ? -1
                        : 1;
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
                    patMissTimeLeft = 0;
                } else {
                    if (
                        headpatHoldSec >= PAT_MISS_MIN_HOLD_SEC &&
                        heartEyeAmount > 0.35 &&
                        dizzyTimeLeft <= 0 &&
                        dizzyAmount < 0.25 &&
                        poutTimeLeft <= 0 &&
                        poutAmount < 0.2
                    ) {
                        patMissTimeLeft = randRange(2.1, 2.5);
                        patMissPhase = 0;
                        patMissSide = prevSide;
                        squashVel -= 0.16; // nhịp "xẹp người" hụt hẫng ngay lúc rút tay
                        options?.onIdleVfx?.({ type: "sigh" }); // tận dụng VFX thở dài đã nối ở App.tsx
                    }
                    if (now - headpatStartedAt >= 550) {
                        idleDirector.noteHeadpatEnded();
                    }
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
            poutHeld = false;
            poutTimeLeft = 0;
            pendingReconcileBlep = false;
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
        setPoutHold(hold: boolean) {
            poutHeld = hold;
        },
        pulseAngry() {
            if (angryActiveReported) {
                onAngryPulse?.();
            }
        },

        triggerIdleAction(action: IdleActionName, durationSec?: number) {
            earTimeLeft = 0; earAmount = 0;
            chinGrabActive = false; chinTargetX = 0; chinTargetY = 0; chinX = 0; chinY = 0; chinAmount = 0; chinMood = "none"; chinBlepAmount = 0; chinStarAmount = 0; chinBeanAmount = 0; chinPoutAmount = 0;
            cheekTimeLeft = 0; cheekAmount = 0; flinchTimeLeft = 0; flinchAmount = 0;
            patMissTimeLeft = 0;
            patMissAmount = 0;
            dizzyTimeLeft = 0;
            poutHeld = false;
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
        triggerBeanEyes(durationSec = 2.8) {
            beanEyeTimeLeft = Math.max(beanEyeTimeLeft, clamp(durationSec, 0.5, 8));
        },
        triggerBlep(
            durationSec = 0.9,
            opts?: { wink?: boolean; side?: -1 | 1; tiltDeg?: number; overridePout?: boolean }
        ) {
            startBlep(durationSec, opts);
        },
        triggerStarEyes(durationSec = 2.2) {
            starEyeTimeLeft = Math.max(starEyeTimeLeft, clamp(durationSec, 0.5, 6));
            wakeReact = Math.max(wakeReact, 0.7);
        },
        setMusicEnabled(enabled: boolean) {
            musicEnabled = enabled;
            if (!enabled) {
                musicRawBass = 0;
                musicRawMid = 0;
                musicRawEnergy = 0;
            }
        },
        setMusicBands(bands: ArrayLike<number> | null) {
            if (!bands || bands.length === 0) {
                musicRawBass = 0;
                musicRawMid = 0;
                musicRawEnergy = 0;
                return;
            }
            const len = bands.length;
            const bassEnd = Math.max(1, Math.min(len, Math.ceil(len * 0.2)));
            const midEnd = Math.max(bassEnd + 1, Math.min(len, Math.ceil(len * 0.6)));
            let bassSum = 0;
            let midSum = 0;
            let totalSum = 0;
            for (let i = 0; i < len; i++) {
                const v = clamp(Number(bands[i]) || 0, 0, 1);
                totalSum += v;
                if (i < bassEnd) bassSum += v;
                else if (i < midEnd) midSum += v;
            }
            musicRawBass = bassSum / bassEnd;
            musicRawMid = midSum / Math.max(1, midEnd - bassEnd);
            musicRawEnergy = totalSum / len;
            lastMusicInputAt = performance.now();
        },
        setTyping(active: boolean, targetX?: number, targetY?: number) {
            typingActive = active;
            if (typeof targetX === "number" && Number.isFinite(targetX)) {
                typingTargetX = clamp(targetX, -1, 1);
            }
            if (typeof targetY === "number" && Number.isFinite(targetY)) {
                typingTargetY = clamp(targetY, -1, 1);
            }
            if (active) {
                idleDirector.notifyInteraction();
            }
        },
        triggerCheekPoke(side: -1 | 1 = 1) {
            if (dizzyTimeLeft > 0 || poutTimeLeft > 0 || headpatActive) return;
            idleDirector.notifyInteraction();
            patMissTimeLeft = 0;
            pokeExprTimeLeft = 0;
            pokeExprAmount = 0;
            cheekSide = side;
            cheekTimeLeft = randRange(1.45, 1.85);
            cheekPhase = 0;
            blushAmount = Math.max(blushAmount, 0.72);
            hopVel = Math.min(hopVel, -92);
            squashVel += 0.13;
            dragSpringVel += -side * 0.9;
        },
        triggerFaceFlinch(side: -1 | 1 = 1) {
            if (
                headpatActive ||
                dizzyTimeLeft > 0 ||
                dragShakePreview > 0.15 ||
                poutTimeLeft > 0 ||
                pokeReact > 0.2
            ) {
                return;
            }
            idleDirector.notifyInteraction();
            patMissTimeLeft = 0;
            pokeExprTimeLeft = 0;
            pokeExprAmount = 0;
            cheekTimeLeft = 0;
            flinchSide = side;
            flinchTimeLeft = 1.25;
            flinchPhase = 0;
            hopVel = Math.min(hopVel, -108);
            squashVel += 0.16;
            dragSpringVel += -side * 0.75;
        },

        isHeadpatting() {
            return headpatActive;
        },
        setChinGrab(active: boolean, nx = 0, ny = 0, mood: ChinGrabMood = "shy") {
            if (active) {
                if (dizzyTimeLeft > 0 || dragShakePreview > 0.2) return;
                if (!chinGrabActive) {
                    idleDirector.notifyInteraction();
                    chinPhase = 0;
                    patMissTimeLeft = 0;
                    pokeExprTimeLeft = 0;
                    pokeExprAmount = 0;
                    cheekTimeLeft = 0;
                    flinchTimeLeft = 0;
                    blushAmount = Math.max(blushAmount, 0.68);
                }
                chinGrabActive = true;
                chinTargetX = clamp(nx, -1, 1);
                chinTargetY = clamp(ny, -1, 1);
                chinMood = mood;
            } else {
                chinGrabActive = false;
                chinTargetX = 0;
                chinTargetY = 0;
            }
        },
        triggerEarSlump(side: -1 | 1) {
            if (dizzyTimeLeft > 0 || dragShakePreview > 0.2) return;
            earSide = side;
            earPhase = 0;
            earDuration = 1.25;
            earTimeLeft = 1.25;
            blushAmount = Math.max(blushAmount, 0.9);
        },
        setTtsMicPoseEnabled(enabled: boolean) {
            ttsMicPoseEnabled = enabled;
        },
        setTaskbarMode(mode: TaskbarMode) {
            if (mode === taskbarMode) return;
            taskbarMode = mode;
            if (mode === "peek") {
                taskbarPeekPhase = 0;
                peekTwitchStep = 0;
            } else if (mode !== "none") {
                idleDirector.cancel();
            }
        },
        getTaskbarMode() {
            return taskbarMode;
        },
        setEdgeTuck(side: EdgeTuckSide, mode: EdgeTuckMode) {
            edgeSide = mode === "none" ? "none" : side;
            edgeMode = side === "none" ? "none" : mode;
            if (edgeMode === "peek") {
                edgePeekPhase = 0;
            } else if (edgeMode !== "none") {
                idleDirector.cancel();
            }
        },
        getEdgeTuck() {
            return { side: edgeSide, mode: edgeMode };
        },
        triggerSmirk(durationSec = 2.6) {
            smirkTimeLeft = Math.max(smirkTimeLeft, clamp(durationSec, 0.5, 6));
        },
        isChinGrabbing() {
            return chinGrabActive;
        },
        setTailMode(mode: "auto" | "up" | "down") {
            tailMode = mode;
        },
        setAssistantState(state: AssistantState) {
            if (state === assistantState) return;
            assistantState = state;
            if (state === "thinking" || state === "disconnected" || state === "listening") {
                idleDirector.notifyInteraction();
            }
        },
        getParameterIds() {
            return parameterIds;
        },
        destroy() {
            poutHeld = false;
            taskbarMode = "none"; targetTaskbarSinkY = 0; curTaskbarSinkY = 0; lastAppliedSinkY = 0; lastAppliedExtraY = 0; taskbarPeekAmount = 0;
            lastEmittedSinkY = 0;
            lastEmittedTaskbarMode = "none";
            onTaskbarSinkFrame?.(0, "none");
            edgeSide = "none"; edgeMode = "none"; targetEdgeTuckX = 0; curEdgeTuckX = 0; lastAppliedEdgeX = 0; lastAppliedExtraX = 0; edgePeekAmount = 0; smirkTimeLeft = 0; smirkAmount = 0;
            lastEmittedEdgeX = 0;
            lastEmittedEdgeKey = "none:none";
            onEdgeTuckFrame?.(0, "none", "none");
            writeNormalized01("smirk", 0);

            earTimeLeft = 0; earAmount = 0;
            chinGrabActive = false; chinTargetX = 0; chinTargetY = 0; chinX = 0; chinY = 0; chinAmount = 0; chinMood = "none"; chinBlepAmount = 0; chinStarAmount = 0; chinBeanAmount = 0; chinPoutAmount = 0;
            cheekTimeLeft = 0; cheekAmount = 0; flinchTimeLeft = 0; flinchAmount = 0;
            patMissTimeLeft = 0;
            patMissAmount = 0;
            typingActive = false;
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
            writeRange01("beanEyes", 0);
            writeRange01("starEyes", 0);
            writeRange01("heartEyes", 0);
            writeRange01("shadow", 0);
            writeRange01("tongueOut", 0);
            writeRange01("mouthSurprise", 0);
            writeRange01("mouthCaret", 0);
            writeBinding("tail", 0);
            writeBinding("browLY", 0);
            writeBinding("browRY", 0);
            writeMouthPartOpacity(1);
            tailMode = "auto";
            tailUpAmount = TAIL_DEFAULT_UP ? 1 : 0;
            writeTailPoseOpacity(tailUpAmount);
            micArmUpAmount = 0;
            writeArmPoseOpacity(0);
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
