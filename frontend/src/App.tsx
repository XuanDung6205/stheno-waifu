import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { listen } from "@tauri-apps/api/event";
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
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TTSLipSyncPlayer } from "./engine/ttsLipSyncPlayer";
import { createBargeInDetector } from "./engine/bargeInDetector";

interface QuickMenuState {
  open: boolean;
  x: number;
  y: number;
}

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
const ZERO_BANDS = new Float32Array(24);
const LAST_ENTRANCE_MODE_KEY = "stheno.lastEntranceMode.v1";
const RANDOM_ENTRANCE_MODES = [
  "hop",
  "curtain",
  "slide-left",
  "slide-right",
] as const;

function splitTranscriptWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}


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
    maxChars: 90,
    hideDelayMs: 3000,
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

  const MENU_W = 270;
  const MENU_H = 360;

  const [quickMenu, setQuickMenu] = useState<QuickMenuState>({
    open: false,
    x: 0,
    y: 0,
  });
  const [chatDraft, setChatDraft] = useState("");
  const [micStatus, setMicStatus] = useState<
    "off" | "waiting" | "active" | "error"
  >(settings.bargeInEnabled ? "waiting" : "off");
  const micStatusRef = useRef(micStatus);
  micStatusRef.current = micStatus;
  const [sttStatus, setSttStatus] = useState<
    "idle" | "listening" | "processing" | "error"
  >("idle");
  const [sttTranscript, setSttTranscript] = useState("");
  const [sttError, setSttError] = useState("");
  const sttTranscriptRef = useRef("");
  const suppressedSttWordCountRef = useRef(0);
  const discardNextSttFinalRef = useRef(false);
  const restartSttAfterFinalRef = useRef(false);
  const sttSessionActiveRef = useRef(false);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const sendChatRef = useRef<((text: string) => Promise<void>) | null>(null);
  const userActivatedMicRef = useRef(false);
  const sttCaptureRef = useRef<SttCapture | null>(null);
  const sttStartingRef = useRef(false);
  const sttStartGenerationRef = useRef(0);
  const sttControlsRef = useRef<{
    start: () => Promise<void>;
    stop: () => void;
  } | null>(null);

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

  // 2) Ghim bars trên thanh taskbar (tự tắt và trả về 44px khi bỏ chọn hoặc đổi sang halo)
  useEffect(() => {
    const shouldPin =
      settings.visualizerEnabled &&
      settings.visualizerMode === "bars" &&
      settings.pinBarsAboveTaskbar;
    if (!shouldPin) return;

    return startPinBarsAboveTaskbar({
      baseBottomPx: 44, // Sẽ nối theo showDebugButtons khi qua tab Chung
      taskbarGapPx: settings.taskbarGapPx,
      barHeightPx: 42,
    });
  }, [
    settings.visualizerEnabled,
    settings.visualizerMode,
    settings.pinBarsAboveTaskbar,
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

    const restoreFromGaming = (ctrl?: NaturalMotionController | null) => {
      if (hiddenByGamingRef.current) {
        hiddenByGamingRef.current = false;
        setMainWindowHidden(false);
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

    const stop = startWindowWatcher({
      dwellMs: settings.windowDwellMs,
      cooldownMs: settings.windowCooldownMs,
      idleThresholdSec: settings.idleThresholdSec,
      browserSiteTracking: settings.browserSiteTracking,
      privateKeywords: extraKeywords,
      debug: settings.windowDebugLog,
      onChange: (_info, kind) => {
        const s = settingsRef.current;

        // Rời khỏi game thì hiện lại cửa sổ và khôi phục trạng thái Idle trước đó
        if (prevActivityKindRef.current === "gaming" && kind !== "gaming") {
          restoreFromGaming(motionController);
        }
        prevActivityKindRef.current = kind;

        if (kind === "coding") {
          motionController.wakeUp();
          vfxRef.current?.spawnSparkle(1);
        } else if (kind === "gaming") {
          if (s.gamingBehavior === "disable_idle") {
            disabledIdleByGamingRef.current = true;
            motionController.setIdleEnabled(false);
          } else if (s.gamingBehavior === "minimize") {
            hiddenByGamingRef.current = true;
            disabledIdleByGamingRef.current = true;
            motionController.setIdleEnabled(false);
            speechRef.current.interrupt();
            setMainWindowHidden(true);
          }
        } else if (kind === "idle") {
          motionController.triggerIdleAction("nap");
        }
      },
    });

    return () => {
      stop();
      prevActivityKindRef.current = null;
      restoreFromGaming(controllerRef.current);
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
    }

    let zoomScale = 1;
    let zoomOffsetY = 0;
    document.documentElement.style.setProperty("--stheno-zoom-scale", "1");
    document.documentElement.style.setProperty("--stheno-zoom-head-delta", "0px");
    document.documentElement.style.setProperty("--stheno-zoom-offset-y", "0px");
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
        onZoomFrame: (scale, headDeltaY, offsetY) => {
          zoomScale = scale;
          zoomOffsetY = offsetY;
          document.documentElement.style.setProperty("--stheno-zoom-scale", scale.toString());
          document.documentElement.style.setProperty(
            "--stheno-zoom-head-delta",
            `${headDeltaY}px`
          );
          document.documentElement.style.setProperty("--stheno-zoom-offset-y", `${offsetY}px`);
        },
        onHeadpatChange: (active) => {
          vfx?.setHeadpatActive(active);
        },
        onAngryChange: (active, side) => {
          angryActiveRef.current = active;
          vfx?.setAngryActive(active, side);
          if (!active) runaway?.resetEscapes();
        },
        onAngryPulse: () => {
          vfx?.pulseAnger();
        },
        onIdleVfx: (ev) => {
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

      runaway = createRunawayController({
        pokesWhilePoutingToFlee: 1,
        onFleeStart: (side) => {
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
        },
      });
      runawayRef.current = runaway;
      (window as unknown as Record<string, unknown>).__sthenoRunaway = runaway;

      try {
        const dispose = await attachDesktopCursor({
          canvas: instance.canvas,
          controller: motionController,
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

      try {
        const dispose = await attachHeadpatDetector({
          canvas: instance.canvas,
          controller: motionController,
          getHeadZone: () => {
            const height = Math.max(1, window.innerHeight);
            return {
              xMin: 0.5 + (0.18 - 0.5) * zoomScale,
              xMax: 0.5 + (0.82 - 0.5) * zoomScale,
              yMin: (0.55 * height + (0.09 - 0.55) * height * zoomScale + zoomOffsetY) / height,
              yMax: (0.55 * height + (0.28 - 0.55) * height * zoomScale + zoomOffsetY) / height,
            };
          },
          onPatStart: () => {
            if (speechRef.current.isSpeaking) return;
            const line =
              HEADPAT_LINES[Math.floor(Math.random() * HEADPAT_LINES.length)];
            speechRef.current.say(line);
          },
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
          onDizzyStart: () => {
            if (dizzySpeechTimerRef.current !== null) {
              window.clearTimeout(dizzySpeechTimerRef.current);
            }
            dizzySpeechTimerRef.current = window.setTimeout(() => {
              dizzySpeechTimerRef.current = null;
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
          isPouting: () => angryActiveRef.current,
          onPoke: ({ escalated }) => {
            const now = performance.now();
            if (speechRef.current.isSpeaking) return;
            if (escalated) {
              if (now - lastPoutReplyAtRef.current < 3200) return;
              lastPoutReplyAtRef.current = now;
              const line = POUT_LINES[Math.floor(Math.random() * POUT_LINES.length)];
              speechRef.current.say(line);
            } else {
              if (now - lastPokeReplyAtRef.current < 2600) return;
              lastPokeReplyAtRef.current = now;
              const line = POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)];
              speechRef.current.say(line);
            }
          },
        });
        pokeHandleRef.current = poke;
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
      if (!s.visualizerEnabled || speechRef.current.isSpeaking) return;
      const payload = event.payload;
      if (!Array.isArray(payload)) return;

      let maxVal = 0;
      for (let i = 0; i < payload.length; i++) {
        if (payload[i] > maxVal) maxVal = payload[i];
      }
      if (maxVal <= s.audioThreshold) {
        viz?.setBands(ZERO_BANDS);
        return;
      }
      viz?.setBands(payload);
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
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenSettings = fn;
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

      vfx?.destroy();
      vfxRef.current = null;
      stopEntrance();
      stopHeartbeat();
      delete (window as unknown as Record<string, unknown>).__sthenoEntrance;
      document.documentElement.style.removeProperty("--stheno-zoom-scale");
      document.documentElement.style.removeProperty("--stheno-zoom-head-delta");
      document.documentElement.style.removeProperty("--stheno-zoom-offset-y");
      unlistenTray?.();
      unlistenSettings?.();
      unlistenAudio?.();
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
        speechRef.current.showChunk(sentence);
      },
      onQueueEmpty: () => {
        speechRef.current.finishSpeaking();
        controllerRef.current?.setMouthOpen(null);
      },
    });

    const triggerBargeIn = () => {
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
    });
    bargeInDetectorRef.current = bargeIn;

    const connectWs = () => {
      if (disposed) return;
      ws = new WebSocket("ws://127.0.0.1:8000/ws/stheno");

      ws.onopen = () => {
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
              setChatDraft((draft) =>
                [draft.trim(), recognized].filter(Boolean).join(" ")
              );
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
            setChatDraft((draft) =>
              [draft.trim(), partial].filter(Boolean).join(" ")
            );
          }
          suppressedSttWordCountRef.current = 0;
          sttTranscriptRef.current = "";
          setSttError(String(msg.message ?? "Không nhận dạng được giọng nói."));
          setSttStatus("error");
          setSttTranscript("");
          return;
        }

        if (msg.type === "barge_in") {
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
          activeTurnId = msg.turn_id;
          player.stop();
        } else if (msg.type === "audio_chunk") {
          player.enqueue({
            turnId: msg.turn_id,
            text: msg.text,
            audioBase64: msg.audio_base64,
          });
        } else if (msg.type === "done" && !player.isPlaying) {
          speechRef.current.finishSpeaking();
          controllerRef.current?.setMouthOpen(null);
        } else if (msg.type === "error") {
          console.error("[SthenoServer error]", msg.message);
        }
      };

      ws.onclose = () => {
        sttSessionActiveRef.current = false;
        discardNextSttFinalRef.current = false;
        restartSttAfterFinalRef.current = false;
        if (sttCaptureRef.current) {
          releaseSttCapture();
          setSttError("Mất kết nối tới máy chủ STT.");
          setSttStatus("error");
        }
        if (!disposed) {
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
        setSttError("Mất kết nối tới máy chủ STT.");
      }
    };

    const startStt = async () => {
      if (sttCaptureRef.current || sttStartingRef.current) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        setSttError("Chưa kết nối được tới máy chủ.");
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
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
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

    connectWs();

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
      ws.send(
        JSON.stringify({ type: "chat", turn_id: activeTurnId, message: clean })
      );
    };
    sendChatRef.current = sendChat;

    (window as unknown as Record<string, unknown>).__sthenoChat = {
      send: sendChat,
      bargeIn: triggerBargeIn,
      reset: (title = "New conversation") => {
        ws?.send(JSON.stringify({ type: "reset", title }));
      },
    };

    return () => {
      disposed = true;
      bargeInActionRef.current = null;
      sendChatRef.current = null;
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
    if (!detector || !settings.bargeInEnabled) {
      detector?.stop();
      setMicStatus("off");
      return;
    }

    let cancelled = false;
    let starting = false;
    let started = false;

    const startDetector = () => {
      if (cancelled || starting || started) return;
      starting = true;
      userActivatedMicRef.current = true;
      void detector
        .start()
        .then(() => {
          if (cancelled) {
            detector.stop();
            return;
          }
          started = true;
          setMicStatus("active");
          window.removeEventListener("pointerdown", startDetector);
          console.info("[Stheno] Barge-in microphone is active.");
        })
        .catch((error) => {
          if (!cancelled) setMicStatus("error");
          console.warn("[Stheno] Could not start barge-in microphone:", error);
        })
        .finally(() => {
          starting = false;
        });
    };

    setMicStatus("waiting");
    window.addEventListener("pointerdown", startDetector);
    if (userActivatedMicRef.current) {
      startDetector();
    }

    return () => {
      cancelled = true;
      window.removeEventListener("pointerdown", startDetector);
      detector.stop();
    };
  }, [settings.bargeInEnabled]);

  useEffect(() => {
    if (settings.bargeInEnabled && micStatus === "active") {
      void sttControlsRef.current?.start();
    } else {
      sttControlsRef.current?.stop();
    }

    return () => sttControlsRef.current?.stop();
  }, [settings.bargeInEnabled, micStatus]);

  useEffect(() => {
    if (!quickMenu.open) return;
    const close = () => {
      setQuickMenu((m) => (m.open ? { ...m, open: false } : m));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [quickMenu.open]);

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x = Math.min(e.clientX, window.innerWidth - MENU_W - 12);
    const y = Math.min(e.clientY, window.innerHeight - MENU_H - 12);
    setQuickMenu({ open: true, x: Math.max(12, x), y: Math.max(12, y) });
  };

  const handleToggleMic = () => {
    const detector = bargeInDetectorRef.current;
    if (
      settingsRef.current.bargeInEnabled &&
      (micStatus === "waiting" || micStatus === "error") &&
      detector
    ) {
      userActivatedMicRef.current = true;
      void detector
        .start()
        .then(() => {
          setMicStatus("active");
          console.info("[Stheno] Barge-in microphone is active.");
        })
        .catch((error) => {
          setMicStatus("error");
          console.warn("[Stheno] Could not start barge-in microphone:", error);
        });
      return;
    }

    const next = !settingsRef.current.bargeInEnabled;
    if (next) userActivatedMicRef.current = true;
    setSettings((prev) => ({ ...prev, bargeInEnabled: next }));
  };

  const chatDraftWithTranscript = sttTranscript
    ? `${chatDraft}${chatDraft && !/\s$/.test(chatDraft) ? " " : ""}${sttTranscript}`
    : chatDraft;

  const sendQuickChat = () => {
    const text = chatDraftWithTranscript.trim();
    if (!text) return;
    const sttPending =
      sttStatus === "listening" || sttStatus === "processing";
    const restartStt =
      settingsRef.current.bargeInEnabled && micStatusRef.current === "active";
    if (sttSessionActiveRef.current) {
      discardNextSttFinalRef.current = true;
      restartSttAfterFinalRef.current = restartStt;
      sttControlsRef.current?.stop();
    } else if (sttPending) {
      sttControlsRef.current?.stop();
    }
    void sendChatRef.current?.(text);
    setChatDraft("");
    setSttTranscript("");
    sttTranscriptRef.current = "";
    suppressedSttWordCountRef.current = 0;
    setQuickMenu((m) => ({ ...m, open: false }));
    if (restartStt && !sttSessionActiveRef.current) {
      void sttControlsRef.current?.start();
    }
  };

  const handleQuickSend = (e: React.FormEvent) => {
    e.preventDefault();
    sendQuickChat();
  };

  useLayoutEffect(() => {
    const input = chatInputRef.current;
    if (!input) return;
    const maxHeight = 220;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
    input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [chatDraftWithTranscript, quickMenu.open]);

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, [data-no-drag]")) return;
    e.preventDefault();
    runawayRef.current?.cancel();
    pokeHandleRef.current?.handlePointerDown(e);
    dragHandleRef.current?.beginDrag(e);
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
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: 0,
        visibility: settings.visualizerEnabled ? "visible" : "hidden",
        transformOrigin: "50% 18%",
        transform:
          "translateY(var(--stheno-vfx-shift-y, 0px)) scale(var(--stheno-vfx-scale, 1))",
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
        onContextMenu={handleContextMenu}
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
        }}
      >
        <SpeechBubble
          text={speech.text}
          visible={speech.visible}
          chunkKey={speech.chunkKey}
        />
      </div>

      <div
        ref={vfxElRef}
        className="stheno-vfx-layer"
        style={{ zIndex: 10 }}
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
      </div>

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
      {quickMenu.open && (
        <div
          data-hit-target
          data-no-drag
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: "fixed",
            left: quickMenu.x,
            top: quickMenu.y,
            width: MENU_W,
            zIndex: 40,
            borderRadius: 12,
            padding: 12,
            background: "rgba(18, 22, 32, 0.92)",
            border: "1px solid rgba(255, 255, 255, 0.18)",
            backdropFilter: "blur(10px)",
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
            color: "#f4f6fb",
            fontSize: 12,
            boxSizing: "border-box",
          }}
        >
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            <button
              type="button"
              onClick={handleToggleMic}
              style={{
                ...pillBtnStyle,
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                borderRadius: 8,
                padding: "6px 8px",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background:
                    micStatus === "active"
                      ? "#34d399"
                      : micStatus === "waiting"
                        ? "#fbbf24"
                        : micStatus === "error"
                          ? "#f87171"
                          : "#94a3b8",
                }}
              />
              {micStatus === "active"
                ? "Mic: Bật"
                : micStatus === "waiting"
                  ? "Mic: Chờ chạm"
                  : micStatus === "error"
                    ? "Mic: Lỗi"
                    : "Mic: Tắt"}
            </button>

            <button
              type="button"
              onClick={() => {
                bargeInActionRef.current?.();
                setQuickMenu((m) => ({ ...m, open: false }));
              }}
              style={{
                ...pillBtnStyle,
                borderRadius: 8,
                padding: "6px 10px",
                opacity: speech.isSpeaking ? 1 : 0.65,
              }}
            >
              Dừng nói
            </button>
          </div>

          <form
            onSubmit={handleQuickSend}
            style={{ display: "flex", alignItems: "flex-end", gap: 6 }}
          >
            <textarea
              ref={chatInputRef}
              autoFocus
              rows={1}
              value={chatDraftWithTranscript}
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing
                ) {
                  return;
                }
                e.preventDefault();
                sendQuickChat();
              }}
              onChange={(e) => {
                const nextValue = e.currentTarget.value;
                const partialWords = splitTranscriptWords(
                  sttTranscriptRef.current
                ).length;
                if (partialWords > 0) {
                  suppressedSttWordCountRef.current += partialWords;
                  sttTranscriptRef.current = "";
                  setSttTranscript("");
                }
                setChatDraft(nextValue);
              }}
              placeholder="Nhắn Stheno..."
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 34,
                maxHeight: 220,
                padding: "7px 10px",
                borderRadius: 8,
                border: "1px solid rgba(255, 255, 255, 0.16)",
                background: "rgba(0, 0, 0, 0.35)",
                color: "#f4f6fb",
                fontSize: 13,
                lineHeight: 1.4,
                fontFamily: "inherit",
                outline: "none",
                resize: "none",
                overflowY: "hidden",
              }}
            />
            <button
              type="submit"
              disabled={!chatDraftWithTranscript.trim()}
              style={{
                border: "none",
                borderRadius: 8,
                padding: "7px 12px",
                background: chatDraftWithTranscript.trim()
                  ? "#6366f1"
                  : "rgba(99, 102, 241, 0.45)",
                color: "#fff",
                fontSize: 12,
                fontWeight: 600,
                cursor: chatDraftWithTranscript.trim()
                  ? "pointer"
                  : "not-allowed",
              }}
            >
              Gửi
            </button>
          </form>

          {sttError && (
            <div
              style={{
                marginTop: 6,
                color: "#fca5a5",
                fontSize: 11,
                lineHeight: 1.4,
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {sttError}
            </div>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              marginTop: 8,
              paddingTop: 6,
              borderTop: "1px solid rgba(255, 255, 255, 0.1)",
            }}
          >
            <button
              type="button"
              onClick={() => {
                setQuickMenu((m) => ({ ...m, open: false }));
              }}
              style={{
                background: "transparent",
                border: "none",
                color: "rgba(244, 246, 251, 0.7)",
                fontSize: 11,
                cursor: "pointer",
                padding: 0,
              }}
            >
              Đóng (Esc)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}