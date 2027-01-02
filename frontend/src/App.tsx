import { useEffect, useRef, useState } from "react";
import { Application, Ticker, extensions } from "pixi.js";
import { Live2DModel, Live2DPlugin } from "untitled-pixi-live2d-engine/cubism";
import {
  attachNaturalMotion,
  type NaturalMotionController,
} from "./engine/naturalMotion";
import { attachDesktopCursor } from "./engine/desktopCursor";
import { attachHeadpatDetector } from "./engine/headpatDetector";
import {
  createDragInertia,
  type DragInertiaHandle,
} from "./engine/dragInertia";
import { useSpeechQueue } from "./hooks/useSpeechQueue";
import { SpeechBubble } from "./components/SpeechBubble";
import { listen, emit } from "@tauri-apps/api/event";
import {
  DEFAULT_SETTINGS,
  loadStoredSettings,
  type EntranceSettingMode,
  type SthenoSettings,
} from "./types/settings";
import "./App.css";
import { createVfxOverlay } from "./engine/vfxOverlay";
import {
  createPokeDetector,
  type PokeDetectorHandle,
} from "./engine/pokeDetector";
import { createRunawayController } from "./engine/runawayController";
import { startWindowWatcher } from "./engine/windowWatcher";
import {
  playEntranceAnimation,
  startPresenceHeartbeat,
  type EntranceMode,
} from "./engine/entrance";
import {
  createAudioVisualizer,
  type AudioVisualizerController,
  type VisualizerMode,
} from "./engine/audioVisualizer";
import { startPinBarsAboveTaskbar } from "./engine/pinBarsAboveTaskbar";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  QUICK_MENU_EST_H,
  QUICK_MENU_EVENTS,
  QUICK_MENU_LABEL,
  QUICK_MENU_WIN_W,
  splitTranscriptWords,
  type QuickMenuAction,
  type QuickMenuSnapshot,
  type AssistantState,
  type WsStatus,
} from "./types/quickMenu";
import { TTSLipSyncPlayer } from "./engine/ttsLipSyncPlayer";
import { createBargeInDetector } from "./engine/bargeInDetector";
import { getAudioInputConstraints } from "./engine/audioInput";
import { createChinGrab, type ChinGrabHandle } from "./engine/chinGrab";
import {
  createTaskbarHideController,
  type TaskbarHideHandle,
  type TaskbarHideReason,
  type TaskbarHideState,
} from "./engine/taskbarHide";
import {
  createEdgeTuckController,
  type EdgeTuckHandle,
} from "./engine/edgeTuck";

interface SttCapture {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  silentGain: GainNode;
}

extensions.add(Live2DPlugin);
Live2DModel.registerTicker(Ticker);

const MODEL_URL = "/avatars/stheno_original/stheno.model3.json";
const AI_BACKEND_ENABLED = import.meta.env.VITE_AI_ENABLED !== "false";
const WS_CONNECTION_ERROR = "Chưa kết nối được tới máy chủ.";

const ZERO_BANDS = new Float32Array(24);
const LAST_ENTRANCE_MODE_KEY = "stheno.lastEntranceMode.v1";
const RANDOM_ENTRANCE_MODES = [
  "hop",
  "curtain",
  "slide-left",
  "slide-right",
] as const;


function resolveEntranceMode(mode: EntranceSettingMode): EntranceMode {
  if (mode !== "random") return mode;
  let last: string | null = null;
  try {
    last = window.localStorage.getItem(LAST_ENTRANCE_MODE_KEY);
  } catch {
    // Bỏ qua nếu storage bị chặn
  }
  const pool = RANDOM_ENTRANCE_MODES.filter((m) => m !== last);
  const picked = pool[Math.floor(Math.random() * pool.length)];
  try {
    window.localStorage.setItem(LAST_ENTRANCE_MODE_KEY, picked);
  } catch {
    // Bỏ qua nếu storage bị chặn
  }
  return picked;
}

const POUT_POKES_TO_HIDE = 2; // đổi thành 1 nếu muốn chọt thêm 1 cái lúc dỗi là tụt xuống luôn
const TASKBAR_HIDE_LINES = [
  "Hứ! Chọc nữa là mình xuống dưới taskbar trốn luôn đó!",
  "Thôi không chơi với bạn nữa, mình đi trốn đây!",
  "Mệt quá à, lặn xuống đây cho yên thân...",
];
const TASKBAR_FOUND_LINES = [
  "Á! Tai ló có tí xíu mà cũng bấm trúng nữa à...",
  "Hyaa! Bị bắt gặp rồi, thôi tha cho mình đi!",
  "Ơ... vừa nhú lên chút xíu đã bị túm rồi!",
];
const TASKBAR_PAT_LINES = [
  "Ư... xoa đầu năn nỉ thì mình ngoi lên lại vậy...",
  "Thôi được rồi, hết giận rồi nè~",
  "Hứ, lần này tha đó nha...",
];

const CHIN_LINES = {
  shy: [
    "Ơ... sao tự nhiên nâng cằm vậy!",
    "Này, ngại đấy đừng có túm cằm mà...",
  ],
  blep: [
    "Lêu lêu, định điều khiển mặt mình à~",
    "Bị túm cằm cũng dễ thương chứ bộ!",
  ],
  star: [
    "Ồ! Đang được nựng à? Mắt sáng lên luôn nè!",
    "Oa, nâng cao nữa đi, thích thế!",
  ],
  bean: [
    "Hả? Sao tự nhiên quay mình qua lại vậy...",
    "Ơ... đứng hình mất 5 giây rồi nè.",
  ],
  pout: [
    "Hứ! Mặt mình không phải cần analog đâu nha!",
    "Thả ra đi, lắc mãi mỏi cổ rồi đấy!",
  ],
} as const;

const CHEEK_POKE_LINES = [
  "Ơ... sao lại chọt má vậy!",
  "Má không phải bánh bao đâu nha!",
  "Này, ngại đấy...",
];

const HEADPAT_LINES = [
  "Hửm? Tự nhiên xoa đầu nữa à...",
  "Ưm... dễ chịu thật đấy~",
  "Này, rối hết tóc rồi kìa!",
  "Hôm nay ngoan đột xuất vậy ta?",
];

const DIZZY_LINES = [
  "Ư... quay mòng mòng hết cả rồi...",
  "Khoan đã! Thế giới đang xoay đó!!",
  "Này, ai mượn lắc như máy giặt vậy trời...",
  "Cho... cho mình đứng yên tí đi mà...",
];

const TEST_TALK_LINE =
  "Ê Dũng, mình vừa thử chia câu dài thành từng bong bóng ngắn nè! Mỗi câu sẽ thay chữ mượt mà ngay trong một khung duy nhất, không bị chồng chéo che mặt đâu. Đợi mình nói xong hết câu này khoảng ba giây là bong bóng tự mờ biến mất nhé.";

const POKE_LINES = [
  "Á! Đừng có chọt bất ngờ thế chứ!",
  "Này, giật cả mình!",
  "Hửm? Có chuyện gì à?",
];
const POUT_LINES = [
  "Hứ! Chọt nữa là dỗi thật đấy!",
  "Đã bảo đừng có chọt liên tục rồi mà!",
  "Ứ thèm nhìn luôn, tự đi mà chơi đi!",
  "Phồng má rồi đấy, lo mà dỗ đi!",
];

const EAR_POKE_LINES = [
  "Áá! Đừng có chạm vào tai mèo mà, nhột muốn xỉu!",
  "Hyaa! Tai là chỗ nhạy cảm đó đồ ngốc!",
  "Ư... sao cứ hay chọt lén tai người ta thế...",
];

export default function App() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<NaturalMotionController | null>(null);
  const runawayRef = useRef<ReturnType<typeof createRunawayController> | null>(null);
  const dragHandleRef = useRef<DragInertiaHandle | null>(null);
  const dizzyElRef = useRef<HTMLDivElement | null>(null);
  const dizzySpeechTimerRef = useRef<number | null>(null);
  const vfxElRef = useRef<HTMLDivElement | null>(null);
  const vfxRef = useRef<ReturnType<typeof createVfxOverlay> | null>(null);
  const pokeHandleRef = useRef<PokeDetectorHandle | null>(null);
  const chinGrabRef = useRef<ChinGrabHandle | null>(null);
  const lastChinReplyAtRef = useRef(0);
  const vizCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const vizRef = useRef<AudioVisualizerController | null>(null);
  const angryActiveRef = useRef(false);
  const lastPokeReplyAtRef = useRef(0);
  const lastPoutReplyAtRef = useRef(0);
  const prevActivityKindRef = useRef<string | null>(null);
  const disabledIdleByGamingRef = useRef(false);
  const hiddenByGamingRef = useRef(false);

  const [settings, setSettings] = useState<SthenoSettings>(() => loadStoredSettings());
  const settingsRef = useRef<SthenoSettings>(settings);
  settingsRef.current = settings;

  const [motionReady, setMotionReady] = useState(false);

  // Giữ hành vi Idle cũ; sẽ nối startup của tab Avatar / Chung ở bước sau
  const [idleOn, setIdleOn] = useState(true);
  const idleOnRef = useRef(idleOn);
  idleOnRef.current = idleOn;

  const speech = useSpeechQueue({
    maxChars: settings.subtitleMaxChars,
    hideDelayMs: settings.subtitleHideSec * 1000,
    onSpeakingChange: (talking) => {
      controllerRef.current?.setTestSpeaking(talking);
    },
  });
  const speechRef = useRef(speech);
  speechRef.current = speech;

  // nút "Ngắt lời" gọi thẳng bargeIn
  const bargeInActionRef = useRef<(() => void) | null>(null);
  const bargeInDetectorRef =
    useRef<ReturnType<typeof createBargeInDetector> | null>(null);

  const [micStatus, setMicStatus] = useState<
    "off" | "waiting" | "active" | "error"
  >("off");
  const micStatusRef = useRef(micStatus);
  micStatusRef.current = micStatus;
  const micStartGenerationRef = useRef(0);
  const [sttStatus, setSttStatus] = useState<
    "idle" | "listening" | "processing" | "error"
  >("idle");
  const sttStatusRef = useRef(sttStatus);
  sttStatusRef.current = sttStatus;
  const [sttTranscript, setSttTranscript] = useState("");
  const [sttError, setSttError] = useState("");
  const sttErrorRef = useRef(sttError);
  sttErrorRef.current = sttError;
  const sttTranscriptRef = useRef("");
  const suppressedSttWordCountRef = useRef(0);
  const discardNextSttFinalRef = useRef(false);
  const restartSttAfterFinalRef = useRef(false);
  const sttSessionActiveRef = useRef(false);
  const quickMenuReadyRef = useRef(false);
  const quickMenuLookRef = useRef({ x: 0.55, y: -0.35 });
  const pendingSttFinalsRef = useRef<string[]>([]);
  const emitSttFinalRef = useRef<((text: string) => void) | null>(null);
  const taskbarHideRef = useRef<TaskbarHideHandle | null>(null);
  const edgeTuckRef = useRef<EdgeTuckHandle | null>(null);
  const poutHidePokesRef = useRef(0);
  const lastTaskbarCoaxAtRef = useRef(0);

  const sendChatRef = useRef<((text: string) => Promise<void>) | null>(null);
  const sttCaptureRef = useRef<SttCapture | null>(null);
  const sttStartingRef = useRef(false);
  const sttStartGenerationRef = useRef(0);
  const sttControlsRef = useRef<{
    start: () => Promise<void>;
    stop: () => void;
  } | null>(null);

  const resetChatRef = useRef<(() => void) | null>(null);
  const [wsStatus, setWsStatus] = useState<WsStatus>(
    AI_BACKEND_ENABLED ? "connecting" : "disabled"
  );
  const wsStatusRef = useRef<WsStatus>(wsStatus);
  wsStatusRef.current = wsStatus;
  const [isThinking, setIsThinking] = useState(false);
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);
  const isThinkingRef = useRef(isThinking);
  isThinkingRef.current = isThinking;
  const wasConnectedRef = useRef(false);
  const prevAssistantStateRef = useRef<AssistantState>(
    AI_BACKEND_ENABLED ? "connecting" : "standalone"
  );
  const thinkingElRef = useRef<HTMLDivElement | null>(null);

  const assistantState: AssistantState = !AI_BACKEND_ENABLED
    ? "standalone"
    : wsStatus === "disconnected"
      ? "disconnected"
      : wsStatus === "connecting"
        ? "connecting"
        : isThinking
          ? "thinking"
          : speech.isSpeaking
            ? "speaking"
            : sttStatus === "listening" || sttStatus === "processing"
              ? "listening"
              : "idle";
  const assistantStateRef = useRef<AssistantState>(assistantState);
  assistantStateRef.current = assistantState;

  useEffect(() => {
    if (!motionReady) return;
    const vfx = vfxRef.current;
    const prev = prevAssistantStateRef.current;
    prevAssistantStateRef.current = assistantState;
    controllerRef.current?.setAssistantState(assistantState);
    if (assistantState === "disconnected" && prev !== "disconnected") {
      vfx?.spawnSigh();
    }
  }, [assistantState, motionReady]);

  useEffect(() => {
    if (!motionReady) return;
    if (
      isThinking ||
      isAiSpeaking ||
      (sttStatus === "listening" && sttTranscript.trim().length > 0) ||
      sttStatus === "processing"
    ) {
      const tbReason = taskbarHideRef.current?.getReason() ?? "none";
      if (tbReason === "angry" || tbReason === "idle") {
        void taskbarHideRef.current?.show();
      }
    }
  }, [motionReady, isThinking, isAiSpeaking, sttStatus, sttTranscript]);

  // 1) Audio Visualizer: mode, bật/tắt và đổi màu nói vs nghe nhạc
  useEffect(() => {
    const viz = vizRef.current;
    if (!viz) return;
    viz.setMode(settings.visualizerMode);
    if (speech.isSpeaking) {
      viz.setColors(
        settings.visualizerSpeakColorStart,
        settings.visualizerSpeakColorEnd
      );
    } else {
      viz.setColors(
        settings.visualizerColorStart,
        settings.visualizerColorEnd
      );
    }
    if (!settings.visualizerEnabled) {
      viz.setBands(ZERO_BANDS);
    }
  }, [
    settings.visualizerEnabled,
    settings.visualizerMode,
    settings.visualizerColorStart,
    settings.visualizerColorEnd,
    settings.visualizerSpeakColorStart,
    settings.visualizerSpeakColorEnd,
    speech.isSpeaking,
  ]);

  useEffect(() => {
    void getCurrentWindow()
      .setAlwaysOnTop(settings.alwaysOnTop)
      .catch((error) =>
        console.warn("[Stheno] Không thể cập nhật trạng thái luôn nổi:", error)
      );
  }, [settings.alwaysOnTop]);

  useEffect(() => {
    if (motionReady) {
      controllerRef.current?.setZoom(settings.zoomScale, true);
    }
  }, [settings.zoomScale, motionReady]);

  useEffect(() => {
    if (motionReady) {
      controllerRef.current?.setTtsMicPoseEnabled(settings.ttsMicPoseEnabled);
    }
  }, [settings.ttsMicPoseEnabled, motionReady]);

  useEffect(() => {
    if (!settings.headpatEnabled) {
      controllerRef.current?.setHeadpat(false, 0);
      vfxRef.current?.setHeadpatActive(false);
    }
    if (!settings.chinGrabEnabled) {
      chinGrabRef.current?.cancel();
    }
    if (!settings.dizzyEnabled) {
      controllerRef.current?.clearDizzy();
      if (dizzySpeechTimerRef.current !== null) {
        window.clearTimeout(dizzySpeechTimerRef.current);
        dizzySpeechTimerRef.current = null;
      }
    }
    if (
      !settings.pokeEnabled ||
      !settings.runawayEnabled ||
      settings.positionLocked
    ) {
      runawayRef.current?.cancel();
    }
  }, [
    settings.headpatEnabled,
    settings.chinGrabEnabled,
    settings.dizzyEnabled,
    settings.pokeEnabled,
    settings.runawayEnabled,
    settings.positionLocked,
  ]);

  // 2) Ghim bars trên thanh taskbar (tự tắt và trả về 44px khi bỏ chọn hoặc đổi sang halo)
  useEffect(() => {
    const shouldPin =
      settings.visualizerEnabled &&
      settings.visualizerMode === "bars" &&
      settings.pinBarsAboveTaskbar;
    if (!shouldPin) return;

    return startPinBarsAboveTaskbar({
      baseBottomPx: settings.showDebugButtons ? 44 : 6,
      taskbarGapPx: settings.taskbarGapPx,
      barHeightPx: 42,
    });
  }, [
    settings.visualizerEnabled,
    settings.visualizerMode,
    settings.pinBarsAboveTaskbar,
    settings.showDebugButtons,
    settings.taskbarGapPx,
  ]);

  // 3) Window Watcher: tự khởi động lại khi lưu thay đổi trong tab Hiệu ứng
  useEffect(() => {
    if (!motionReady || !settings.windowTrackingEnabled) return;
    const motionController = controllerRef.current;
    if (!motionController) return;

    const setMainWindowHidden = (hide: boolean) => {
      try {
        const win = getCurrentWindow();
        const op = hide ? win.hide() : win.show();
        void op.catch((err) => {
          console.warn(
            `[Stheno] Không thể ${hide ? "ẩn" : "hiện"} cửa sổ main:`,
            err
          );
        });
      } catch (err) {
        console.warn("[Stheno] Ngoài môi trường Tauri:", err);
      }
    };

    const restoreFromGaming = (
      ctrl?: NaturalMotionController | null,
      allowShowTaskbar = true
    ) => {
      if (hiddenByGamingRef.current) {
        hiddenByGamingRef.current = false;
        setMainWindowHidden(false);
      }
      if (allowShowTaskbar && taskbarHideRef.current?.getReason() === "gaming") {
        void taskbarHideRef.current.show();
      }
      if (disabledIdleByGamingRef.current) {
        disabledIdleByGamingRef.current = false;
        ctrl?.setIdleEnabled(idleOnRef.current);
      }
    };

    const extraKeywords = settings.privateKeywords
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);

    let prevWasYtFs = false;
    const stop = startWindowWatcher({
      dwellMs: settings.windowDwellMs,
      cooldownMs: settings.windowCooldownMs,
      idleThresholdSec: settings.idleThresholdSec,
      browserSiteTracking: settings.browserSiteTracking,
      privateKeywords: extraKeywords,
      debug: settings.windowDebugLog,
      onChange: (info, kind, site) => {
        const s = settingsRef.current;
        const tb = taskbarHideRef.current;
        const et = edgeTuckRef.current;
        const prevKind = prevActivityKindRef.current;
        const isYtFullscreen =
          s.youtubeFullscreenHideEnabled &&
          kind === "video" &&
          site === "youtube" &&
          Boolean(info.is_fullscreen);
        const shouldHidePrivate = s.privateHideEnabled && kind === "private";
        const prevGaming = prevKind === "gaming" || prevWasYtFs;
        const nextGamingLike = kind === "gaming" || isYtFullscreen;
        const nextHidesTaskbar =
          shouldHidePrivate ||
          isYtFullscreen ||
          (kind === "gaming" && s.gamingBehavior === "peek");

        if (prevGaming && !nextGamingLike) {
          restoreFromGaming(motionController, !nextHidesTaskbar);
        } else if (
          prevGaming &&
          !nextHidesTaskbar &&
          tb?.getReason() === "gaming"
        ) {
          void tb.show();
        }
        if (prevKind === "private" && !shouldHidePrivate) {
          if (!nextHidesTaskbar && tb?.getReason() === "private") {
            void tb.show();
          }
        }
        if (prevKind === "coding" && kind !== "coding" && !nextHidesTaskbar) {
          if ((et?.getState() ?? "idle") !== "idle") {
            void et?.show();
          }
        }
        prevActivityKindRef.current = kind;
        prevWasYtFs = isYtFullscreen;

        if (shouldHidePrivate) {
          const savedPos = et?.cancelAndGetReturnPos() ?? null;
          void tb?.hide("private", {
            force: prevGaming,
            returnPosOverride: savedPos,
          });
        } else if (isYtFullscreen) {
          disabledIdleByGamingRef.current = true;
          motionController.setIdleEnabled(false);
          const savedPos = et?.cancelAndGetReturnPos() ?? null;
          void tb?.hide("gaming", {
            force: prevKind === "private",
            returnPosOverride: savedPos,
          });
        } else if (kind === "coding") {
          if (!s.codingEdgeTuckEnabled || s.positionLocked || !et) {
            motionController.wakeUp();
            motionController.triggerStarEyes(2.0);
            vfxRef.current?.spawnSparkle(1);
          } else if (et.getState() === "idle") {
            if (tb && tb.getState() !== "idle") {
              if (tb.getReason() === "idle") void tb.show();
            } else {
              void et.tuck();
            }
          }
        } else if (kind === "gaming") {
          if (s.gamingBehavior === "disable_idle") {
            disabledIdleByGamingRef.current = true;
            motionController.setIdleEnabled(false);
          } else if (s.gamingBehavior === "peek") {
            disabledIdleByGamingRef.current = true;
            motionController.setIdleEnabled(false);
            const savedPos = et?.cancelAndGetReturnPos() ?? null;
            void tb?.hide("gaming", {
              force: prevKind === "private",
              returnPosOverride: savedPos,
            });
          } else if (s.gamingBehavior === "minimize") {
            void et?.cancelAndGetReturnPos();
            hiddenByGamingRef.current = true;
            disabledIdleByGamingRef.current = true;
            motionController.setIdleEnabled(false);
            speechRef.current.interrupt();
            setMainWindowHidden(true);
          }
        } else if (kind === "idle") {
          if ((et?.getState() ?? "idle") === "idle") {
            motionController.triggerIdleAction("nap");
          }
        }
      },
    });

    return () => {
      stop();
      prevActivityKindRef.current = null;
      restoreFromGaming(controllerRef.current, true);
      if (taskbarHideRef.current?.getReason() === "private") {
        void taskbarHideRef.current.show();
      }
      if ((edgeTuckRef.current?.getState() ?? "idle") !== "idle") {
        void edgeTuckRef.current?.show();
      }
    };
  }, [
    motionReady,
    settings.windowTrackingEnabled,
    settings.browserSiteTracking,
    settings.gamingBehavior,
    settings.windowDwellMs,
    settings.windowCooldownMs,
    settings.idleThresholdSec,
    settings.privateKeywords,
    settings.windowDebugLog,
    settings.privateHideEnabled,
    settings.codingEdgeTuckEnabled,
    settings.youtubeFullscreenHideEnabled,
  ]);

  useEffect(() => {
    const container = canvasHostRef.current;
    if (!container) return;

    const vfx = vfxElRef.current
      ? createVfxOverlay(vfxElRef.current, { heartDelayMs: 2000 })
      : null;
    vfxRef.current = vfx;

    const initSettings = settingsRef.current;
    const viz = vizCanvasRef.current
      ? createAudioVisualizer({
        canvas: vizCanvasRef.current,
        mode: initSettings.visualizerMode,
        barCount: 24,
        colorStart: initSettings.visualizerColorStart,
        colorEnd: initSettings.visualizerColorEnd,
      })
      : null;
    vizRef.current = viz;

    let vizDemoTimer: number | null = null;
    const stopVizDemo = () => {
      if (vizDemoTimer !== null) {
        window.clearInterval(vizDemoTimer);
        vizDemoTimer = null;
      }
    };

    let musicDemoTimer: number | null = null;
    const stopMusicDemo = () => {
      if (musicDemoTimer !== null) {
        window.clearInterval(musicDemoTimer);
        musicDemoTimer = null;
      }
      controllerRef.current?.setMusicBands(null);
    };

    if (viz) {
      (window as unknown as Record<string, unknown>).__sthenoViz = {
        setMode: (mode: VisualizerMode) =>
          setSettings((prev) => ({ ...prev, visualizerMode: mode })),
        setBands: (bands: ArrayLike<number>) => viz.setBands(bands),
        attachAudio: (audio: HTMLAudioElement) => viz.attachAudioElement(audio),
        demo: () => {
          stopVizDemo();
          let t = 0;
          vizDemoTimer = window.setInterval(() => {
            t += 0.18;
            const bands = Array.from({ length: 24 }, (_, i) => {
              const wave =
                0.45 +
                0.35 * Math.sin(t + i * 0.55) +
                0.2 * Math.sin(t * 2.1 - i * 0.35);
              return Math.max(0, Math.min(1, wave * (1 - (i / 24) * 0.35)));
            });
            viz.setBands(bands);
          }, 40);
        },
        stopDemo: stopVizDemo,
      };

      (window as unknown as Record<string, unknown>).__sthenoMusic = {
        setEnabled: (enabled: boolean) =>
          controllerRef.current?.setMusicEnabled(enabled),
        demo: (bpm = 124) => {
          stopMusicDemo();
          const start = performance.now();
          const beatMs = 60000 / Math.max(60, Math.min(200, bpm));
          musicDemoTimer = window.setInterval(() => {
            const now = performance.now();
            const posInBeat = ((now - start) % beatMs) / beatMs;
            const kick =
              posInBeat < 0.22 ? Math.sin((posInBeat / 0.22) * Math.PI) : 0.08;
            const bands = Array.from({ length: 24 }, (_, i) => {
              if (i < 5) return Math.min(1, kick * (0.95 - i * 0.08));
              if (i < 14) {
                return Math.min(
                  1,
                  0.22 + kick * 0.35 + Math.sin(now * 0.008 + i) * 0.08
                );
              }
              return Math.min(1, 0.12 + kick * 0.18);
            });
            controllerRef.current?.setMusicBands(bands);
            if (settingsRef.current.visualizerEnabled) {
              vizRef.current?.setBands(bands);
            }
          }, 25);
        },
        stop: stopMusicDemo,
      };
    }

    document.documentElement.style.setProperty("--stheno-zoom-scale", "1");
    document.documentElement.style.setProperty("--stheno-zoom-head-delta", "0px");
    document.documentElement.style.setProperty("--stheno-zoom-offset-y", "0px");
    document.documentElement.style.setProperty("--stheno-taskbar-sink-y", "0px");
    document.documentElement.style.setProperty("--stheno-vfx-sink-y", "0px");
    document.documentElement.style.setProperty("--stheno-edge-tuck-x", "0px");
    let haloEdgeOpacity = 1;

    const applyVfxTaskbarAttrs = (
      state: TaskbarHideState,
      reason: TaskbarHideReason,
      soothing = false
    ) => {
      const el = vfxElRef.current;
      if (!el) return;
      el.dataset.taskbarState = state;
      el.dataset.taskbarReason = reason;
      el.dataset.soothing = soothing ? "true" : "false";
    };
    document.documentElement.style.setProperty("--stheno-halo-scale", "1");
    document.documentElement.style.setProperty("--stheno-halo-opacity", "1");
    let haloZoomOpacity = 1;
    let haloTaskbarOpacity = 1;
    const syncHaloOpacity = () => {
      document.documentElement.style.setProperty(
        "--stheno-halo-opacity",
        (haloZoomOpacity * haloTaskbarOpacity * haloEdgeOpacity).toFixed(3)
      );
    };

    let cancelled = false;
    let initialized = false;
    let app: Application | null = null;
    let model: Live2DModel | null = null;
    let controller: NaturalMotionController | null = null;
    let runaway: ReturnType<typeof createRunawayController> | null = null;
    let disposeCursor: (() => void) | null = null;
    let disposeHeadpat: (() => void) | null = null;
    let stopEntrance: () => void = () => { };
    let stopHeartbeat: () => void = () => { };
    let unlistenTray: (() => void) | null = null;
    let unlistenSettings: (() => void) | null = null;
    let unlistenAudio: (() => void) | null = null;
    let unlistenPreview: (() => void) | null = null;

    (async () => {
      if (!("Live2DCubismCore" in window)) {
        throw new Error(
          "Chưa nạp được live2dcubismcore.min.js. Kiểm tra lại frontend/public/live2d/ và index.html."
        );
      }

      const instance = new Application();
      app = instance;

      await instance.init({
        resizeTo: container,
        backgroundAlpha: 0,
        preference: "webgl",
        resolution: window.devicePixelRatio || 1,
        autoDensity: true,
        antialias: true,
        preserveDrawingBuffer: true, // bắt buộc để readPixels đọc đúng alpha khi click-through
      });
      initialized = true;

      if (cancelled) {
        instance.destroy({ removeView: true });
        return;
      }

      instance.canvas.style.display = "block";
      instance.canvas.style.width = "100%";
      instance.canvas.style.height = "100%";
      container.appendChild(instance.canvas);

      // Tắt autoFocus mặc định để tránh cộng dồn góc quay với naturalMotion
      const loadedModel = await Live2DModel.from(MODEL_URL, {
        autoFocus: false,
      });
      if (cancelled) {
        loadedModel.destroy();
        return;
      }

      model = loadedModel;

      const scale =
        Math.min(
          instance.screen.width / loadedModel.width,
          instance.screen.height / loadedModel.height
        ) * 0.84;

      loadedModel.scale.set(scale);
      loadedModel.anchor.set(0.5, 0.5);
      loadedModel.position.set(
        instance.screen.width / 2,
        instance.screen.height * 0.55
      );

      instance.stage.addChild(loadedModel);

      const motionController = attachNaturalMotion(loadedModel, instance.ticker, {
        onDizzyProgress: (level) => {
          const el = dizzyElRef.current;
          if (!el) return;
          el.style.opacity = level.toFixed(3);
          el.style.visibility = level > 0.005 ? "visible" : "hidden";
        },
        onThinkingProgress: (level) => {
          const el = thinkingElRef.current;
          if (!el) return;
          el.style.opacity = level.toFixed(3);
          el.style.visibility = level > 0.01 ? "visible" : "hidden";
          el.dataset.active = level > 0.01 ? "true" : "false";
        },
        onZoomFrame: (scale, headDeltaY, offsetY) => {
          const haloScale =
            scale >= 1
              ? Math.min(1.12, 1 + (scale - 1) * 0.22)
              : Math.max(0.55, 1 - (1 - scale) * 0.7);
          haloZoomOpacity =
            scale > 1.25 ? Math.max(0.72, 1 - (scale - 1.25) * 0.45) : 1;

          document.documentElement.style.setProperty("--stheno-zoom-scale", scale.toString());
          document.documentElement.style.setProperty(
            "--stheno-zoom-head-delta",
            `${headDeltaY}px`
          );
          document.documentElement.style.setProperty("--stheno-zoom-offset-y", `${offsetY}px`);
          document.documentElement.style.setProperty(
            "--stheno-halo-scale",
            haloScale.toFixed(3)
          );
          syncHaloOpacity();
        },
        onTaskbarSinkFrame: (sinkY, mode) => {

          const tbReason = taskbarHideRef.current?.getReason() ?? "none";
          if (tbReason === "private") {
            haloTaskbarOpacity = 0;
          } else if (tbReason === "gaming") {
            haloTaskbarOpacity = mode === "peek" ? 0.3 : 0;
          } else {
            haloTaskbarOpacity =
              mode === "hidden" ? 0 : mode === "tucked" ? 0.42 : mode === "peek" ? 0.85 : 1;
          }
          const zoomScale = motionController.getZoom().current || 1;
          const liftFactor = Math.min(1, sinkY / 120);
          const rawLift =
            mode === "peek"
              ? 20 + 16 * zoomScale
              : 34 + 24 * zoomScale;
          const vfxSinkY = Math.max(0, sinkY - rawLift * liftFactor);
          document.documentElement.style.setProperty(
            "--stheno-taskbar-sink-y",
            `${sinkY.toFixed(2)}px`
          );
          document.documentElement.style.setProperty(
            "--stheno-vfx-sink-y",
            `${vfxSinkY.toFixed(2)}px`
          );
          syncHaloOpacity();
        },
        onEdgeTuckFrame: (offsetX, _side, mode) => {
          haloEdgeOpacity = mode === "tucked" ? 0.65 : mode === "peek" ? 0.85 : 1;
          document.documentElement.style.setProperty(
            "--stheno-edge-tuck-x",
            `${offsetX.toFixed(2)}px`
          );
          syncHaloOpacity();
        },
        onHeadpatChange: (active) => {
          vfx?.setHeadpatActive(active);
        },
        onAngryChange: (active, side) => {
          angryActiveRef.current = active;
          vfx?.setAngryActive(active, side);
          if (!active && (taskbarHideRef.current?.getState() ?? "idle") === "idle") {
            runaway?.resetEscapes();
            poutHidePokesRef.current = 0;
          }
        },
        onAngryPulse: () => {
          vfx?.pulseAnger();
        },
        canTaskbarHide: () =>
          settingsRef.current.taskbarHideIdleEnabled &&
          !settingsRef.current.positionLocked &&
          (edgeTuckRef.current?.getState() ?? "idle") === "idle" &&
          (taskbarHideRef.current?.getState() ?? "idle") === "idle" &&
          !speechRef.current.isSpeaking &&
          !isThinkingRef.current,
        onIdleVfx: (ev) => {
          if (ev.type === "taskbarHide") {
            if (
              settingsRef.current.taskbarHideIdleEnabled &&
              !settingsRef.current.positionLocked &&
              (edgeTuckRef.current?.getState() ?? "idle") === "idle" &&
              (taskbarHideRef.current?.getState() ?? "idle") === "idle" &&
              !speechRef.current.isSpeaking &&
              !isThinkingRef.current
            ) {
              void taskbarHideRef.current?.hide("idle");
            }
            return;
          }

          if (!vfx) return;
          if (ev.type === "curious") vfx.spawnCurious(ev.side);
          else if (ev.type === "note") vfx.spawnNote(ev.side);
          else if (ev.type === "sigh") vfx.spawnSigh();
          else if (ev.type === "sparkle") vfx.spawnSparkle(ev.side);
          else if (ev.type === "exclaim") vfx.spawnExclaim(ev.side);
          else if (ev.type === "shyHeart") vfx.spawnShyHeart(ev.side);
          else if (ev.type === "zzz") vfx.setSleepActive(ev.active);
        },
      });

      controller = motionController;
      controllerRef.current = motionController;
      motionController.setMusicEnabled(settingsRef.current.musicDanceEnabled);
      motionController.setTtsMicPoseEnabled(settingsRef.current.ttsMicPoseEnabled);
      setMotionReady(true);

      stopHeartbeat = startPresenceHeartbeat();
      const launchEntrance = (
        modeOverride?: EntranceSettingMode,
        force = false,
        fakeElapsedMs?: number | null
      ) => {
        const targetEl = canvasHostRef.current;
        if (!targetEl) return () => { };
        const s = settingsRef.current;
        if (!s.entranceEnabled && !force) {
          targetEl.classList.remove("stheno-enter-hidden");
          return () => { };
        }
        const resolved = resolveEntranceMode(modeOverride ?? s.entranceMode);
        return playEntranceAnimation({
          targetEl,
          mode: resolved,
          useScreenEdge: s.entranceUseScreenEdge,
          force,
          fakeElapsedMs,
          onLand: () => {
            motionController.triggerBlink(true);
            motionController.triggerStarEyes(2.4);
            vfx?.spawnSparkle(1);
            vfx?.spawnSparkle(-1);
          },
          onGreet: (text) => {
            if (settingsRef.current.entranceGreetingEnabled) {
              speechRef.current.say(text);
            }
          },
        });
      };

      stopEntrance = launchEntrance();
      (window as unknown as Record<string, unknown>).__sthenoEntrance = {
        replay: (
          mode?: EntranceSettingMode,
          fakeElapsedMs = 24 * 60 * 60_000
        ) => launchEntrance(mode, true, fakeElapsedMs),
      };

      let lastFleeSide: -1 | 1 = 1;
      runaway = createRunawayController({
        pokesWhilePoutingToFlee: 1,
        onFleeStart: (side) => {
          lastFleeSide = side;
          motionController.setHeadpat(false);
          motionController.triggerPout(5.0, side);
          vfx?.pulseAnger();
          vfx?.spawnExclaim(side);
        },
        onMoveStep: (vx, vy) => {
          motionController.pushDragVelocity(vx, vy, 0);
        },
        onFleeEnd: (stopSpeed) => {
          motionController.notifyDragStop(stopSpeed);
          if (Math.random() < 0.5) {
            motionController.triggerBlep(0.95, {
              wink: true,
              side: lastFleeSide === 1 ? -1 : 1,
              tiltDeg: 9.5,
              overridePout: true,
            });
          }
        },
      });
      runawayRef.current = runaway;
      (window as unknown as Record<string, unknown>).__sthenoRunaway = runaway;

      try {
        const dispose = await attachDesktopCursor({
          canvas: instance.canvas,
          controller: motionController,
          faceZone: { uMin: 0.35, uMax: 0.65, vMin: 0.112, vMax: 0.150 },
          isFlinchEnabled: () => settingsRef.current.pokeEnabled,
        });
        if (cancelled) {
          dispose();
          return;
        }
        disposeCursor = dispose;
      } catch (cursorErr) {
        console.warn(
          "[Stheno] Không gắn được desktopCursor (mở ngoài Tauri hoặc thiếu quyền?):",
          cursorErr
        );

      }

      const pickRandom = (lines: readonly string[]) =>
        lines[Math.floor(Math.random() * lines.length)];

      const coaxFromTaskbar = (kind: "ear" | "head" | "cheek" | "pat", side: -1 | 1) => {
        const tb = taskbarHideRef.current;
        if (!tb || tb.getState() !== "hidden") return;
        const tbReason = tb.getReason();
        if (tbReason !== "angry" && tbReason !== "idle") return;
        poutHidePokesRef.current = 0;
        lastTaskbarCoaxAtRef.current = performance.now();
        if (tbReason === "angry") {
          motionController.setPoutHold(false);
          motionController.clearPout();
        }
        if (kind === "ear") {
          motionController.triggerPoke(side, false);
          motionController.triggerEarSlump(side);
        } else if (kind === "cheek") {
          motionController.triggerCheekPoke(side);
        } else if (kind === "head") {
          motionController.triggerPoke(side, false);
        }
        speechRef.current.say(
          pickRandom(kind === "pat" ? TASKBAR_PAT_LINES : TASKBAR_FOUND_LINES)
        );
        void tb.show();
      };

      try {
        const dispose = await attachHeadpatDetector({
          hoverZone: { uMin: 0.28, uMax: 0.72, vMin: -0.02, vMax: 0.155 },
          hoverExitPadding: 0.045,
          isHoverEnabled: () =>
            taskbarHideRef.current?.getState() === "hidden" &&
            taskbarHideRef.current?.getReason() === "idle",
          onHeadHoverChange: (hovering, side) => {
            taskbarHideRef.current?.setIdleHover(hovering, side);
          },

          onPatActive: () => {
            const tb = taskbarHideRef.current;
            if (!tb || tb.getState() !== "hidden") return;
            if (tb.getReason() === "angry") {
              tb.setPatting(true);
            } else if (tb.getReason() === "idle") {
              coaxFromTaskbar("pat", 1);
            }
          },
          onPatEnd: () => {
            taskbarHideRef.current?.setPatting(false);
          },
          onPatStart: () => {
            if ((taskbarHideRef.current?.getState() ?? "idle") !== "idle") return;
            if (performance.now() - lastTaskbarCoaxAtRef.current < 1500) return;
            if (speechRef.current.isSpeaking) return;
            const line =
              HEADPAT_LINES[Math.floor(Math.random() * HEADPAT_LINES.length)];
            speechRef.current.say(line);
          },
          canvas: instance.canvas,
          controller: motionController,
          headZone: { uMin: 0.35, uMax: 0.65, vMin: -0.01, vMax: 0.110 },
          isEnabled: () => settingsRef.current.headpatEnabled,
        });
        if (cancelled) {
          dispose();
          return;
        }
        disposeHeadpat = dispose;
      } catch (patErr) {
        console.warn("[Stheno] Không gắn được headpatDetector:", patErr);
      }

      try {
        const drag = createDragInertia({
          controller: motionController,
          onDragStart: () => {
            edgeTuckRef.current?.cancelForUserDrag();
            taskbarHideRef.current?.cancelForUserDrag();
          },
          isDizzyEnabled: () => settingsRef.current.dizzyEnabled,
          onDizzyStart: () => {
            if (dizzySpeechTimerRef.current !== null) {
              window.clearTimeout(dizzySpeechTimerRef.current);
            }
            dizzySpeechTimerRef.current = window.setTimeout(() => {
              dizzySpeechTimerRef.current = null;
              if (!settingsRef.current.dizzyEnabled) return;
              if (speechRef.current.isSpeaking) return;
              const line =
                DIZZY_LINES[Math.floor(Math.random() * DIZZY_LINES.length)];
              speechRef.current.say(line);
            }, 180);
          },
        });
        if (cancelled) {
          drag.dispose();
          return;
        }
        dragHandleRef.current = drag;

        const poke = createPokeDetector({
          controller: motionController,
          runaway: runaway ?? undefined,
          cheekZone: { uMin: 0.40, uMax: 0.63, vMin: 0.137, vMax: 0.174 },
          earLeftZone: { uMin: 0.29, uMax: 0.44, vMin: -0.01, vMax: 0.095 },
          earRightZone: { uMin: 0.56, uMax: 0.71, vMin: -0.01, vMax: 0.095 },
          isPokeEnabled: () => settingsRef.current.pokeEnabled,
          isEarPokeEnabled: () => settingsRef.current.earPokeEnabled,
          isPouting: () => angryActiveRef.current,
          isRunawayEnabled: () =>
            settingsRef.current.runawayEnabled &&
            !settingsRef.current.positionLocked,
          onPoke: ({ escalated, zone, side }) => {
            if (zone === "ear" && !escalated && settingsRef.current.vfxEnabled) {
              vfxRef.current?.spawnSparkle(side);
            }
            const now = performance.now();
            if (speechRef.current.isSpeaking) return;
            if (escalated) {
              if (now - lastPoutReplyAtRef.current < 3200) return;
              lastPoutReplyAtRef.current = now;
              const line = POUT_LINES[Math.floor(Math.random() * POUT_LINES.length)];
              speechRef.current.say(line);
            } else if (zone === "cheek") {
              if (now - lastPokeReplyAtRef.current < 2200) return;
              lastPokeReplyAtRef.current = now;
              const line =
                CHEEK_POKE_LINES[Math.floor(Math.random() * CHEEK_POKE_LINES.length)];
              speechRef.current.say(line);
            } else if (zone === "ear") {
              if (now - lastPokeReplyAtRef.current < 2200) return;
              lastPokeReplyAtRef.current = now;
              const line =
                EAR_POKE_LINES[Math.floor(Math.random() * EAR_POKE_LINES.length)];
              speechRef.current.say(line);

            } else {
              if (now - lastPokeReplyAtRef.current < 2600) return;
              lastPokeReplyAtRef.current = now;
              const line = POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)];
              speechRef.current.say(line);
            }
          },
          interceptPoke: (info) => {
            const tb = taskbarHideRef.current;
            const tbState = tb?.getState() ?? "idle";

            if (tbState === "dropping" || tbState === "returning") return true;

            if (tbState === "hidden") {
              const tbReason = tb?.getReason() ?? "none";
              if (tbReason === "private") {
                motionController.triggerBlink(true);
                if (settingsRef.current.vfxEnabled) {
                  if (Math.random() < 0.55) vfxRef.current?.spawnCurious(info.side);
                  else vfxRef.current?.spawnShyHeart(info.side);
                }
                return true;
              }
              if (tbReason === "gaming") {
                return true;
              }
              if (info.zone === "ear" || info.zone === "head" || info.zone === "cheek") {
                coaxFromTaskbar(info.zone, info.side);
              }
              return true;
            }

            if (!info.wasAlreadyPouting) {
              poutHidePokesRef.current = 0;
              return false;
            }
            if (
              !settingsRef.current.taskbarHideAngryEnabled ||
              settingsRef.current.positionLocked ||
              !tb
            ) {
              return false;
            }
            poutHidePokesRef.current += 1;
            if (poutHidePokesRef.current < POUT_POKES_TO_HIDE) return false;

            poutHidePokesRef.current = 0;
            runawayRef.current?.cancel();
            motionController.triggerPoke(info.side, true);
            speechRef.current.say(pickRandom(TASKBAR_HIDE_LINES));
            void tb.hide("angry");
            return true;
          },
        });
        pokeHandleRef.current = poke;
        const chinGrab = createChinGrab({
          controller: motionController,
          chinZone: { uMin: 0.42, uMax: 0.58, vMin: 0.170, vMax: 0.204 },
          isEnabled: () => settingsRef.current.chinGrabEnabled,
          onMoodChange: (mood) => {
            if (settingsRef.current.vfxEnabled) {
              if (mood === "pout") {
                vfxRef.current?.spawnExclaim();
              } else if (mood === "shy") {
                vfxRef.current?.spawnShyHeart();
              } else {
                vfxRef.current?.spawnSparkle();
              }
            }
            const now = performance.now();
            if (speechRef.current.isSpeaking) return;
            const cooldown = mood === "pout" ? 1800 : 2800;
            if (now - lastChinReplyAtRef.current < cooldown) return;
            lastChinReplyAtRef.current = now;
            const pool = CHIN_LINES[mood];
            speechRef.current.say(pool[Math.floor(Math.random() * pool.length)]);
          },
        });
        chinGrabRef.current = chinGrab;
        const taskbarHide = createTaskbarHideController({
          privatePeekIntervalMs: [9000, 16000],
          privatePeekDurationMs: [2000, 2800],
          gamingPeekIntervalMs: [28000, 45000],
          gamingPeekDurationMs: [2000, 2800],
          onPrivatePeek: (side) => {
            if (!settingsRef.current.vfxEnabled) return;
            if (Math.random() < 0.55) vfxRef.current?.spawnCurious(side);
            else vfxRef.current?.spawnShyHeart(side);
          },
          controller: motionController,
          isPositionLocked: () => settingsRef.current.positionLocked,
          peekIntervalMs: [6000, 9000],
          peekDurationMs: [2200, 3000],
          angryMaxHideMs: 15000,
          angrySootheMs: 1500,
          idleHideDurationMs: [15000, 15000],
          getAngryMaxHideMs: () =>
            Math.max(5, Math.min(30, settingsRef.current.taskbarHideDurationSec)) * 1000,
          getIdleHideDurationMs: () => {
            const ms =
              Math.max(5, Math.min(30, settingsRef.current.taskbarHideDurationSec)) * 1000;
            return [ms, ms];
          },
          onStateChange: (tbState, tbReason) => {
            if (tbReason === "private") {
              haloTaskbarOpacity = 0;
              syncHaloOpacity();
            } else if (tbReason === "gaming") {
              haloTaskbarOpacity = motionController.getTaskbarMode() === "peek" ? 0.3 : 0;
              syncHaloOpacity();
            } else if (tbState === "idle") {
              haloTaskbarOpacity = 1;
              syncHaloOpacity();
            }
            applyVfxTaskbarAttrs(tbState, tbReason, false);
            if (tbState === "idle") {
              poutHidePokesRef.current = 0;
            }
          },
          onSoothingChange: (soothing) => {
            const tb = taskbarHideRef.current;
            if (!tb) return;
            applyVfxTaskbarAttrs(tb.getState(), tb.getReason(), soothing);
          },
          onAngrySootheMid: () => {
            motionController.triggerBlink(true);
          },
          onAngrySoothed: () => {
            poutHidePokesRef.current = 0;
            lastTaskbarCoaxAtRef.current = performance.now();
            motionController.setPoutHold(false);
            motionController.clearPout();
            speechRef.current.say(pickRandom(TASKBAR_PAT_LINES));
          },
          onIdleHoverPeek: (side) => {
            if (!settingsRef.current.vfxEnabled) return;
            if (Math.random() < 0.6) vfxRef.current?.spawnCurious(side);
            else vfxRef.current?.spawnSigh();
          },
        });
        taskbarHideRef.current = taskbarHide;
        (window as unknown as Record<string, unknown>).__sthenoTaskbar = taskbarHide;
        const edgeTuck = createEdgeTuckController({
          controller: motionController,
          isPositionLocked: () => settingsRef.current.positionLocked,
          firstPeekDelayMs: [12000, 20000],
          peekIntervalMs: [30000, 60000],
          peekDurationMs: [2800, 3800],
          onPeek: (side) => {
            motionController.triggerSmirk(2.8);
            if (settingsRef.current.vfxEnabled && Math.random() < 0.45) {
              vfxRef.current?.spawnSparkle(side === "right" ? -1 : 1);
            }
          },
        });
        edgeTuckRef.current = edgeTuck;
        (window as unknown as Record<string, unknown>).__sthenoEdgeTuck = edgeTuck;
      } catch (dragErr) {
        console.warn("[Stheno] Không gắn được dragInertia:", dragErr);
      }
    })().catch((err) => console.error("Load Live2D lỗi:", err));

    void listen<string>("tray-action", (event) => {
      if (event.payload === "toggle_idle") {
        setIdleOn((prev) => {
          const next = !prev;
          disabledIdleByGamingRef.current = false;
          controllerRef.current?.setIdleEnabled(next);
          return next;
        });
      } else if (event.payload === "test_blink") {
        controllerRef.current?.triggerBlink(true);
      } else if (event.payload === "test_talk") {
        if (speechRef.current.isSpeaking) {
          speechRef.current.interrupt();
        } else {
          speechRef.current.say(TEST_TALK_LINE);
        }
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenTray = fn;
    });

    void listen<number[]>("stheno://audio-bands", (event) => {
      const s = settingsRef.current;
      if (speechRef.current.isSpeaking) {
        controllerRef.current?.setMusicBands(null);
        return;
      }
      const payload = event.payload;
      if (!Array.isArray(payload)) return;

      let maxVal = 0;
      for (let i = 0; i < payload.length; i++) {
        if (payload[i] > maxVal) maxVal = payload[i];
      }
      if (maxVal <= s.audioThreshold) {
        if (s.visualizerEnabled) viz?.setBands(ZERO_BANDS);
        controllerRef.current?.setMusicBands(null);
        return;
      }
      if (s.visualizerEnabled) viz?.setBands(payload);
      controllerRef.current?.setMusicBands(payload);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenAudio = fn;
    });

    void listen<SthenoSettings>("settings-updated", (event) => {
      const next: SthenoSettings = { ...DEFAULT_SETTINGS, ...event.payload };
      setSettings(next);
      setIdleOn(next.idleMotionEnabled);
      disabledIdleByGamingRef.current = false;
      controllerRef.current?.setIdleEnabled(next.idleMotionEnabled);
      controllerRef.current?.setMusicEnabled(next.musicDanceEnabled);
      const curTbReason = taskbarHideRef.current?.getReason() ?? "none";
      if (
        (curTbReason === "angry" && !next.taskbarHideAngryEnabled) ||
        (curTbReason === "idle" && !next.taskbarHideIdleEnabled)
      ) {
        void taskbarHideRef.current?.show();
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenSettings = fn;
    });

    void listen<{ action: string }>("stheno://preview-action", (event) => {
      if (settingsRef.current.positionLocked) return;
      const tb = taskbarHideRef.current;
      const et = edgeTuckRef.current;
      const action = event.payload?.action;

      if (
        action === "taskbar_angry" ||
        action === "taskbar_idle" ||
        action === "taskbar_private"
      ) {
        if (!tb) return;
        const targetReason =
          action === "taskbar_angry"
            ? "angry"
            : action === "taskbar_idle"
              ? "idle"
              : "private";
        if (tb.getState() === "hidden" && tb.getReason() === targetReason) {
          void tb.show();
        } else {
          const savedPos = et?.cancelAndGetReturnPos() ?? null;
          void tb.hide(targetReason, { force: true, returnPosOverride: savedPos });
        }
      } else if (action === "edge_tuck") {
        if (!et) return;
        if (et.getState() !== "idle") {
          void et.show();
        } else if (tb && tb.getState() !== "idle") {
          void tb.show();
        } else {
          void et.tuck();
          window.setTimeout(() => {
            if (et.getState() === "tucked") et.peekNow(2600);
          }, 900);
        }
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenPreview = fn;
    });

    return () => {
      cancelled = true;
      setMotionReady(false);
      if (dizzySpeechTimerRef.current !== null) {
        window.clearTimeout(dizzySpeechTimerRef.current);
        dizzySpeechTimerRef.current = null;
      }

      stopVizDemo();
      viz?.destroy();
      vizRef.current = null;
      delete (window as unknown as Record<string, unknown>).__sthenoViz;
      stopMusicDemo();
      delete (window as unknown as Record<string, unknown>).__sthenoMusic;

      vfx?.destroy();
      vfxRef.current = null;
      stopEntrance();
      stopHeartbeat();
      delete (window as unknown as Record<string, unknown>).__sthenoEntrance;
      document.documentElement.style.removeProperty("--stheno-zoom-scale");
      document.documentElement.style.removeProperty("--stheno-zoom-head-delta");
      document.documentElement.style.removeProperty("--stheno-zoom-offset-y");
      document.documentElement.style.removeProperty("--stheno-taskbar-sink-y");
      document.documentElement.style.removeProperty("--stheno-vfx-sink-y");
      document.documentElement.style.removeProperty("--stheno-edge-tuck-x");
      document.documentElement.style.removeProperty("--stheno-halo-scale");
      document.documentElement.style.removeProperty("--stheno-halo-opacity");

      unlistenTray?.();
      unlistenSettings?.();
      unlistenAudio?.();
      unlistenPreview?.();
      dragHandleRef.current?.dispose();
      dragHandleRef.current = null;
      runaway?.destroy();
      runaway = null;
      runawayRef.current = null;
      delete (window as unknown as Record<string, unknown>).__sthenoRunaway;
      disposeHeadpat?.();
      disposeHeadpat = null;
      disposeCursor?.();
      disposeCursor = null;
      pokeHandleRef.current?.dispose();
      pokeHandleRef.current = null;
      chinGrabRef.current?.dispose();
      chinGrabRef.current = null;
      taskbarHideRef.current?.dispose();
      taskbarHideRef.current = null;
      delete (window as unknown as Record<string, unknown>).__sthenoTaskbar;
      edgeTuckRef.current?.dispose();
      edgeTuckRef.current = null;
      delete (window as unknown as Record<string, unknown>).__sthenoEdgeTuck;
      controller?.destroy();
      controllerRef.current = null;
      if (model) {
        model.destroy();
        model = null;
      }
      if (initialized && app) {
        app.destroy({ removeView: true });
        app = null;
      }
    };
  }, []);

  useEffect(() => {
    let activeTurnId = 0;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;
    let turnActive = false;
    let pendingChatBlep = false;

    const player = new TTSLipSyncPlayer({
      onMouthFrame: (val) => {
        controllerRef.current?.setMouthOpen(val);
      },
      onBandsFrame: (bands) => {
        if (settingsRef.current.visualizerEnabled) {
          vizRef.current?.setBands(bands);
        }
      },
      onChunkStart: (sentence) => {
        setIsThinking(false);
        setIsAiSpeaking(true);
        speechRef.current.showChunk(sentence);
      },
      onQueueEmpty: () => {
        setIsAiSpeaking(false);
        speechRef.current.finishSpeaking();
        controllerRef.current?.setMouthOpen(null);
        if (pendingChatBlep) {
          pendingChatBlep = false;
          controllerRef.current?.triggerBlep(1.0, { wink: true, tiltDeg: 8 });
        }
      },
    });


    const triggerBargeIn = () => {
      turnActive = false; pendingChatBlep = false;
      setIsThinking(false);
      setIsAiSpeaking(false);

      activeTurnId += 1;
      player.stop();
      speechRef.current.interrupt();
      controllerRef.current?.setMouthOpen(null);

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "barge_in", turn_id: activeTurnId }));
      }
    };
    bargeInActionRef.current = triggerBargeIn;

    const bargeIn = createBargeInDetector({
      isAssistantSpeaking: () =>
        player.isPlaying || speechRef.current.isSpeaking,
      onBargeIn: triggerBargeIn,
      getAudioConstraints: () =>
        getAudioInputConstraints(settingsRef.current.micDevice),
    });
    bargeInDetectorRef.current = bargeIn;

    const connectWs = () => {
      if (disposed) return;
      ws = new WebSocket("ws://127.0.0.1:8000/ws/stheno");

      ws.onopen = () => {
        wasConnectedRef.current = true;
        setWsStatus("connected");
        if (sttErrorRef.current === WS_CONNECTION_ERROR) {
          setSttError("");
          setSttStatus("idle");
        }
        console.info("[Stheno] Đã nối WS ws://127.0.0.1:8000/ws/stheno");
        if (
          settingsRef.current.bargeInEnabled &&
          micStatusRef.current === "active"
        ) {
          void sttControlsRef.current?.start();
        }
      };

      ws.onmessage = (event: MessageEvent<string>) => {
        const msg = JSON.parse(event.data);

        if (msg.type === "stt_result") {
          if (msg.is_final) {
            sttSessionActiveRef.current = false;
            if (discardNextSttFinalRef.current) {
              discardNextSttFinalRef.current = false;
              suppressedSttWordCountRef.current = 0;
              sttTranscriptRef.current = "";
              setSttTranscript("");
              const restartStt =
                restartSttAfterFinalRef.current &&
                settingsRef.current.bargeInEnabled &&
                micStatusRef.current === "active";
              restartSttAfterFinalRef.current = false;
              if (restartStt) {
                void sttControlsRef.current?.start();
              } else {
                setSttStatus("idle");
              }
              return;
            }
            const recognized = splitTranscriptWords(
              String(msg.text ?? "")
            ).slice(suppressedSttWordCountRef.current).join(" ");
            if (recognized) {
              emitSttFinalRef.current?.(recognized);
            }
            suppressedSttWordCountRef.current = 0;
            sttTranscriptRef.current = "";
            setSttTranscript("");
            setSttStatus("idle");
          } else {
            const transcript = splitTranscriptWords(
              String(msg.partial ?? "")
            ).slice(suppressedSttWordCountRef.current).join(" ");
            sttTranscriptRef.current = transcript;
            setSttTranscript(transcript);
          }
          return;
        }

        if (msg.type === "stt_error") {
          sttSessionActiveRef.current = false;
          discardNextSttFinalRef.current = false;
          restartSttAfterFinalRef.current = false;
          releaseSttCapture();
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "stt_stop" }));
          }
          const partial = sttTranscriptRef.current.trim();
          if (partial) {
            emitSttFinalRef.current?.(partial);
          }
          suppressedSttWordCountRef.current = 0;
          sttTranscriptRef.current = "";
          setSttError(String(msg.message ?? "Không nhận dạng được giọng nói."));
          setSttStatus("error");
          setSttTranscript("");
          return;
        }

        if (msg.type === "barge_in") {
          turnActive = false;
          pendingChatBlep = false;
          setIsThinking(false);
          setIsAiSpeaking(false);
          if (typeof msg.turn_id === "number") {
            activeTurnId = Math.max(activeTurnId, msg.turn_id);
          }
          player.stop();
          speechRef.current.interrupt();
          controllerRef.current?.setMouthOpen(null);
          return;
        }

        if (typeof msg.turn_id === "number" && msg.turn_id !== activeTurnId) {
          return;
        }

        if (msg.type === "turn_start") {
          turnActive = true;
          setIsThinking(true);
          activeTurnId = msg.turn_id;
          player.stop();
        } else if (msg.type === "avatar_cmd" && msg.expr === "blep") {
          if (player.isPlaying || turnActive) {
            pendingChatBlep = true;
          } else {
            controllerRef.current?.triggerBlep(1.0, { wink: true, tiltDeg: 8 });
          }
        } else if (msg.type === "audio_chunk") {
          player.enqueue({
            turnId: msg.turn_id,
            text: msg.text,
            audioBase64: msg.audio_base64,
          });
        } else if (msg.type === "done") {
          turnActive = false;
          if (!player.isPlaying) {
            setIsThinking(false);
            setIsAiSpeaking(false);
            speechRef.current.finishSpeaking();
            controllerRef.current?.setMouthOpen(null);
            if (pendingChatBlep) {
              pendingChatBlep = false;
              controllerRef.current?.triggerBlep(1.0, { wink: true, tiltDeg: 8 });
            }
          }
        } else if (msg.type === "error") {
          turnActive = false;
          pendingChatBlep = false;
          setIsThinking(false);
          setIsAiSpeaking(false);
          console.error("[SthenoServer error]", msg.message);
        }
      };

      ws.onclose = () => {
        turnActive = false; pendingChatBlep = false;
        if (!disposed) {
          setWsStatus("disconnected");
          setIsThinking(false);
          setIsAiSpeaking(false);
        }
        sttSessionActiveRef.current = false;
        discardNextSttFinalRef.current = false;
        restartSttAfterFinalRef.current = false;
        if (sttCaptureRef.current) {
          releaseSttCapture();
        }
        if (!disposed) {
          setSttError(WS_CONNECTION_ERROR);
          setSttStatus("error");
          reconnectTimer = window.setTimeout(connectWs, 1500);
        }
      };
    };

    const unlockOnce = () => {
      void player.unlock();
      window.removeEventListener("pointerdown", unlockOnce);
    };
    window.addEventListener("pointerdown", unlockOnce);

    const releaseSttCapture = () => {
      const capture = sttCaptureRef.current;
      if (!capture) return;
      sttCaptureRef.current = null;
      capture.processor.onaudioprocess = null;
      capture.source.disconnect();
      capture.processor.disconnect();
      capture.silentGain.disconnect();
      capture.stream.getTracks().forEach((track) => track.stop());
      if (capture.context.state !== "closed") {
        void capture.context.close();
      }
    };

    const stopStt = () => {
      sttStartGenerationRef.current += 1;
      sttStartingRef.current = false;
      if (!sttCaptureRef.current) {
        setSttStatus((status) => status === "listening" ? "idle" : status);
        return;
      }
      releaseSttCapture();
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "stt_stop" }));
        setSttStatus("processing");
      } else {
        setSttStatus("error");
        setSttError(WS_CONNECTION_ERROR);
      }
    };

    const startStt = async () => {
      if (sttCaptureRef.current || sttStartingRef.current) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        setSttError(WS_CONNECTION_ERROR);
        setSttStatus("error");
        return;
      }

      sttStartingRef.current = true;
      const startGeneration = ++sttStartGenerationRef.current;
      suppressedSttWordCountRef.current = 0;
      sttTranscriptRef.current = "";
      setSttError("");
      setSttTranscript("");
      setSttStatus("listening");
      let stream: MediaStream | null = null;
      let context: AudioContext | null = null;

      try {
        const micStream = bargeInDetectorRef.current?.getStream();
        const micTrack = micStream
          ?.getAudioTracks()
          .find((track) => track.readyState === "live");
        if (micTrack) {
          stream = new MediaStream([micTrack.clone()]);
        } else {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: await getAudioInputConstraints(settingsRef.current.micDevice),
            video: false,
          });
        }
        if (disposed || startGeneration !== sttStartGenerationRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        context = new AudioContext({ sampleRate: 16000 });
        await context.resume();
        if (disposed || startGeneration !== sttStartGenerationRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          if (context.state !== "closed") void context.close();
          return;
        }

        const source = context.createMediaStreamSource(stream);
        const processor = context.createScriptProcessor(4096, 1, 1);
        const silentGain = context.createGain();
        silentGain.gain.value = 0;
        const capture: SttCapture = {
          stream,
          context,
          source,
          processor,
          silentGain,
        };
        sttCaptureRef.current = capture;

        ws.send(JSON.stringify({
          type: "stt_start",
          sample_rate: context.sampleRate,
        }));
        sttSessionActiveRef.current = true;
        processor.onaudioprocess = (event) => {
          if (
            sttCaptureRef.current !== capture ||
            ws?.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          ws.send(new Float32Array(event.inputBuffer.getChannelData(0)).buffer);
        };
        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(context.destination);
      } catch (error) {
        releaseSttCapture();
        stream?.getTracks().forEach((track) => track.stop());
        if (context && context.state !== "closed") {
          void context.close();
        }
        bargeInDetectorRef.current?.stop();
        setMicStatus("error");
        setSttError(
          error instanceof Error ? error.message : "Không thể mở microphone."
        );
        setSttStatus("error");
        console.warn("[Stheno] Could not start STT microphone:", error);
      } finally {
        sttStartingRef.current = false;
      }
    };
    sttControlsRef.current = { start: startStt, stop: stopStt };

    if (AI_BACKEND_ENABLED) {
      connectWs();
    }

    const sendChat = async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.warn("[Stheno] WS chưa kết nối, chưa gửi được tin nhắn.");
        return;
      }
      await player.unlock();
      activeTurnId += 1;
      player.stop();
      speechRef.current.interrupt();
      controllerRef.current?.setMouthOpen(null);
      setIsThinking(true);
      setIsAiSpeaking(false);
      turnActive = true; pendingChatBlep = false;
      ws.send(
        JSON.stringify({ type: "chat", turn_id: activeTurnId, message: clean })
      );
    };

    sendChatRef.current = sendChat;
    const resetChat = () => {
      activeTurnId += 1;
      player.stop();
      speechRef.current.interrupt();
      controllerRef.current?.setMouthOpen(null);
      setIsThinking(false);
      setIsAiSpeaking(false);
      turnActive = false; pendingChatBlep = false;
      const restartStt =
        AI_BACKEND_ENABLED &&
        settingsRef.current.bargeInEnabled &&
        micStatusRef.current === "active";
      if (sttSessionActiveRef.current) {
        discardNextSttFinalRef.current = true;
        restartSttAfterFinalRef.current = restartStt;
        sttControlsRef.current?.stop();
      }
      sttTranscriptRef.current = "";
      setSttTranscript("");
      suppressedSttWordCountRef.current = 0;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "reset", title: "New conversation" }));
      } else {
        console.warn("[Stheno] WS chưa kết nối, chưa reset được chat.");
      }
    };
    resetChatRef.current = resetChat;

    (window as unknown as Record<string, unknown>).__sthenoChat = {
      send: sendChat,
      bargeIn: triggerBargeIn,
      reset: resetChat,
    };

    return () => {
      disposed = true;
      bargeInActionRef.current = null;
      sendChatRef.current = null;
      resetChatRef.current = null;
      sttControlsRef.current = null;
      releaseSttCapture();
      window.removeEventListener("pointerdown", unlockOnce);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      bargeIn.stop();
      if (bargeInDetectorRef.current === bargeIn) {
        bargeInDetectorRef.current = null;
      }
      ws?.close();
      void player.dispose();
      delete (window as unknown as Record<string, unknown>).__sthenoChat;
    };
  }, []);

  useEffect(() => {
    const detector = bargeInDetectorRef.current;
    if (!AI_BACKEND_ENABLED || !detector || !settings.bargeInEnabled) {
      micStartGenerationRef.current += 1;
      detector?.stop();
      setMicStatus("off");
    }
  }, [settings.bargeInEnabled]);

  useEffect(() => {
    if (micStatusRef.current !== "active" || !settings.bargeInEnabled) return;
    const detector = bargeInDetectorRef.current;
    if (!detector) return;

    let cancelled = false;
    detector.stop();
    sttControlsRef.current?.stop();
    setMicStatus("waiting");
    void detector
      .start()
      .then(() => {
        if (cancelled) {
          detector.stop();
          return;
        }
        setMicStatus("active");
      })
      .catch((error) => {
        if (!cancelled) {
          setMicStatus("error");
          console.warn("[Stheno] Không thể đổi thiết bị mic:", error);
        }
      });

    return () => {
      cancelled = true;
      detector.stop();
    };
  }, [settings.micDevice]);

  useEffect(() => {
    if (settings.bargeInEnabled && micStatus === "active") {
      void sttControlsRef.current?.start();
    } else {
      sttControlsRef.current?.stop();
    }

    return () => sttControlsRef.current?.stop();
  }, [settings.bargeInEnabled, micStatus]);

  useEffect(() => {
    let cancelled = false;
    let unlistenReady: (() => void) | null = null;
    let unlistenAction: (() => void) | null = null;

    const pushState = () => {
      const payload: QuickMenuSnapshot = {
        micStatus: micStatusRef.current,
        isSpeaking: speechRef.current.isSpeaking,
        sttStatus: sttStatusRef.current,
        sttPartial: sttTranscriptRef.current,
        sttError: sttErrorRef.current,
        wsStatus: wsStatusRef.current,
        assistantState: assistantStateRef.current,
      };
      void emit(QUICK_MENU_EVENTS.state, payload);
    };

    emitSttFinalRef.current = (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      if (quickMenuReadyRef.current) {
        void emit(QUICK_MENU_EVENTS.sttFinal, { text: clean });
      } else {
        pendingSttFinalsRef.current.push(clean);
      }
    };

    void listen(QUICK_MENU_EVENTS.ready, () => {
      quickMenuReadyRef.current = true;
      pushState();
      if (pendingSttFinalsRef.current.length > 0) {
        const queued = pendingSttFinalsRef.current.splice(0);
        for (const text of queued) {
          void emit(QUICK_MENU_EVENTS.sttFinal, { text });
        }
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenReady = fn;
    });

    void listen<QuickMenuAction>(QUICK_MENU_EVENTS.action, (event) => {
      const action = event.payload;
      if (action.type === "toggle_mic") {
        if (!AI_BACKEND_ENABLED) return;
        const detector = bargeInDetectorRef.current;
        const currentMic = micStatusRef.current;
        if (currentMic === "active" || currentMic === "waiting") {
          micStartGenerationRef.current += 1;
          detector?.stop();
          setMicStatus("off");
          setSettings((prev) => ({ ...prev, bargeInEnabled: false }));
          return;
        }
        if (!detector) {
          setSttError("Chưa khởi tạo được bộ thu mic. Hãy thử mở lại ứng dụng.");
          setMicStatus("error");
          console.error("[Stheno] Barge-in microphone detector is unavailable.");
          return;
        }

        if (currentMic === "error") detector.stop();
        const generation = ++micStartGenerationRef.current;
        setSettings((prev) => ({ ...prev, bargeInEnabled: true }));
        setMicStatus("waiting");
        setSttError("");
        void detector
          .start()
          .then(() => {
            if (generation !== micStartGenerationRef.current) return;
            setMicStatus("active");
            setSttError("");
            console.info("[Stheno] Barge-in microphone is active.");
          })
          .catch((error) => {
            if (generation !== micStartGenerationRef.current) return;
            setMicStatus("error");
            setSttError(
              error instanceof Error
                ? error.message
                : "Không thể bật microphone. Hãy kiểm tra quyền truy cập mic."
            );
            console.warn(
              "[Stheno] Could not start barge-in microphone:",
              error
            );
          });
      } else if (action.type === "stop_speaking") {
        bargeInActionRef.current?.();
      } else if (action.type === "set_typing") {
        const { x, y } = quickMenuLookRef.current;
        controllerRef.current?.setTyping(action.typing, x, y);
      } else if (action.type === "reset_chat") {
        resetChatRef.current?.();
      } else if (action.type === "suppress_partial") {
        suppressedSttWordCountRef.current += action.count;
        sttTranscriptRef.current = "";
        setSttTranscript("");
      } else if (action.type === "send_chat") {
        const text = action.text.trim();
        if (!text) return;
        const sttPending =
          sttStatusRef.current === "listening" ||
          sttStatusRef.current === "processing";
        const restartStt =
          settingsRef.current.bargeInEnabled &&
          micStatusRef.current === "active";
        if (sttSessionActiveRef.current) {
          discardNextSttFinalRef.current = true;
          restartSttAfterFinalRef.current = restartStt;
          sttControlsRef.current?.stop();
        } else if (sttPending) {
          sttControlsRef.current?.stop();
        }
        void sendChatRef.current?.(text);
        sttTranscriptRef.current = "";
        setSttTranscript("");
        suppressedSttWordCountRef.current = 0;
        if (restartStt && !sttSessionActiveRef.current) {
          void sttControlsRef.current?.start();
        }
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenAction = fn;
    });

    return () => {
      cancelled = true;
      emitSttFinalRef.current = null;
      quickMenuReadyRef.current = false;
      controllerRef.current?.setTyping(false);
      unlistenReady?.();
      unlistenAction?.();
    };
  }, []);

  useEffect(() => {
    if (!quickMenuReadyRef.current) return;
    const payload: QuickMenuSnapshot = {
      micStatus,
      isSpeaking: speech.isSpeaking,
      sttStatus,
      sttPartial: sttTranscript,
      sttError,
      wsStatus,
      assistantState,
    };
    void emit(QUICK_MENU_EVENTS.state, payload);
  }, [
    micStatus,
    speech.isSpeaking,
    sttStatus,
    sttTranscript,
    sttError,
    wsStatus,
    assistantState,
  ]);

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const { clientX, clientY } = e;
    void (async () => {
      try {
        const popup = await WebviewWindow.getByLabel(QUICK_MENU_LABEL);
        if (!popup) {
          console.warn("[Stheno] Chưa khai báo window:", QUICK_MENU_LABEL);
          return;
        }
        try {
          const mainWin = getCurrentWindow();
          const [innerPos, scale] = await Promise.all([
            mainWin.innerPosition(),
            mainWin.scaleFactor(),
          ]);
          let x = Math.round(innerPos.x + clientX * scale);
          let y = Math.round(innerPos.y + clientY * scale);
          const monitor = await currentMonitor();

          if (monitor) {
            const pad = Math.round(8 * scale);
            const popupW = Math.round(QUICK_MENU_WIN_W * scale);
            const popupH = Math.round(QUICK_MENU_EST_H * scale);
            const minX = monitor.position.x + pad;
            const minY = monitor.position.y + pad;
            const maxX = monitor.position.x + monitor.size.width - popupW - pad;
            const maxY = monitor.position.y + monitor.size.height - popupH - pad;
            x = Math.max(minX, Math.min(x, Math.max(minX, maxX)));
            y = Math.max(minY, Math.min(y, Math.max(minY, maxY)));
          }
          const headScreenX = innerPos.x + window.innerWidth * 0.5 * scale;
          const headScreenY = innerPos.y + window.innerHeight * 0.26 * scale;
          const menuCenterX = x + QUICK_MENU_WIN_W * 0.5 * scale;
          const menuCenterY = y + QUICK_MENU_EST_H * 0.55 * scale;
          const safeSpan = Math.max(1, 260 * scale);
          quickMenuLookRef.current = {
            x: Math.max(-1, Math.min(1, (menuCenterX - headScreenX) / safeSpan)),
            y: Math.max(-1, Math.min(1, -(menuCenterY - headScreenY) / safeSpan)),
          };

          await popup.setPosition(new PhysicalPosition(x, y));
        } catch (err) {
          console.warn("[Stheno] Không thể định vị cửa sổ quick-menu:", err);
        }

        await popup.show();
        await popup.setFocus();
        await emit(QUICK_MENU_EVENTS.opened);
      } catch (err) {
        console.warn("[Stheno] Không mở được cửa sổ quick-menu:", err);
      }
    })();
  };

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, [data-no-drag]")) return;
    e.preventDefault();
    const tbState = taskbarHideRef.current?.getState() ?? "idle";
    const isTaskbarBusy = tbState !== "idle";
    const positionLocked = settingsRef.current.positionLocked || isTaskbarBusy;
    if (!positionLocked) runawayRef.current?.cancel();
    if (!isTaskbarBusy && chinGrabRef.current?.tryStart(e)) {
      return;
    }
    if (
      settingsRef.current.pokeEnabled ||
      settingsRef.current.earPokeEnabled
    ) {
      pokeHandleRef.current?.handlePointerDown(e);
    }
    if (!positionLocked) dragHandleRef.current?.beginDrag(e);
  };

  const handleTestTalk = () => {
    if (speech.isSpeaking) {
      bargeInActionRef.current?.();
      speech.interrupt();
      return;
    }
    speech.say(TEST_TALK_LINE);
  };

  const toggleIdle = () => {
    const next = !idleOn;
    setIdleOn(next);
    disabledIdleByGamingRef.current = false;
    controllerRef.current?.setIdleEnabled(next);
  };

  const pillBtnStyle: React.CSSProperties = {
    border: "1px solid rgba(255, 255, 255, 0.25)",
    background: "rgba(20, 24, 34, 0.65)",
    color: "#f4f6fb",
    fontSize: 12,
    padding: "4px 10px",
    borderRadius: 999,
    cursor: "pointer",
    backdropFilter: "blur(6px)",
    whiteSpace: "nowrap",
  };

  const vizStyle: React.CSSProperties =
    settings.visualizerMode === "halo"
      ? {
        visibility: settings.visualizerEnabled ? "visible" : "hidden",
      }
      : {
        position: "absolute",
        left: 12,
        right: 12,
        bottom: "var(--stheno-bars-bottom, 44px)",
        width: "calc(100% - 24px)",
        height: 42,
        pointerEvents: "none",
        zIndex: 3,
        opacity: 0.85,
        visibility: settings.visualizerEnabled ? "visible" : "hidden",
      };

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
      <canvas
        ref={vizCanvasRef}
        className={
          settings.visualizerMode === "halo"
            ? "stheno-audio-halo"
            : "stheno-audio-viz"
        }
        style={vizStyle}
        aria-hidden="true"
      />

      <div
        ref={canvasHostRef}
        className="stheno-canvas-host stheno-enter-hidden"
        onPointerDown={handleDragStart}
        onContextMenuCapture={handleContextMenu}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 1,
          width: "100%",
          height: "100%",
          touchAction: "none",
          userSelect: "none",
          cursor: "grab",
        }}
      />

      <div
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          zIndex: 15,
          transform:
            "translateY(min(var(--stheno-taskbar-sink-y, 0px), calc(100vh - 160px)))",
        }}
      >
        <SpeechBubble
          text={speech.text}
          visible={settings.speechBubbleEnabled && speech.visible}
          chunkKey={speech.chunkKey}
        />
      </div>

      <div
        ref={vfxElRef}
        className="stheno-vfx-layer"
        style={{
          zIndex: 10,
          visibility: settings.vfxEnabled ? "visible" : "hidden",
        }}
        aria-hidden="true"
      >
        <div
          ref={dizzyElRef}
          className="stheno-dizzy"
          style={{ opacity: 0, visibility: "hidden" }}
          aria-hidden="true"
        >
          {[0, 1, 2].map((i) => (
            <svg key={i} className="stheno-dizzy-star" viewBox="0 0 24 24">
              <path
                d="M12 1.5l2.8 7.7L22.5 12l-7.7 2.8L12 22.5l-2.8-7.7L1.5 12l7.7-2.8z"
                fill="#ffe066"
                stroke="#ff9f1c"
                strokeWidth="1.2"
              />
            </svg>
          ))}
        </div>
        <div
          ref={thinkingElRef}
          className="stheno-thinking"
          data-active="false"
          style={{ opacity: 0, visibility: "hidden" }}
          aria-hidden="true"
        >
          <span className="stheno-thinking-dot" />
          <span className="stheno-thinking-dot" />
          <span className="stheno-thinking-dot" />
        </div>
      </div>

      {settings.showDebugButtons && (
        <div
          data-hit-target
          style={{
            position: "absolute",
            bottom: 10,
            left: "50%",
            transform: "translateX(-50%)",
            display: "flex",
            gap: 6,
            zIndex: 20,
          }}
        >
          <button type="button" style={pillBtnStyle} onClick={toggleIdle}>
            Idle: {idleOn ? "Bật" : "Tắt"}
          </button>
          <button
            type="button"
            style={pillBtnStyle}
            onClick={() => controllerRef.current?.triggerBlink(true)}
          >
            Chớp mắt
          </button>
          <button type="button" style={pillBtnStyle} onClick={handleTestTalk}>
            {speech.isSpeaking ? "Ngắt lời" : "Thử nói"}
          </button>
        </div>
      )}

    </div>
  );
}
