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
import { listen } from "@tauri-apps/api/event";
import type { SthenoSettings } from "./types/settings";
import "./App.css";
import { createVfxOverlay } from "./engine/vfxOverlay";
import {
  createPokeDetector,
  type PokeDetectorHandle,
} from "./engine/pokeDetector";
import { createRunawayController } from "./engine/runawayController";

extensions.add(Live2DPlugin);
Live2DModel.registerTicker(Ticker);

const MODEL_URL = "/avatars/stheno_original/stheno.model3.json";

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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<NaturalMotionController | null>(null);
  const runawayRef = useRef<ReturnType<typeof createRunawayController> | null>(null);
  const dragHandleRef = useRef<DragInertiaHandle | null>(null);
  const dizzyElRef = useRef<HTMLDivElement | null>(null);
  const dizzySpeechTimerRef = useRef<number | null>(null);
  const vfxElRef = useRef<HTMLDivElement | null>(null);
  const pokeHandleRef = useRef<PokeDetectorHandle | null>(null);
  const angryActiveRef = useRef(false);
  const lastPokeReplyAtRef = useRef(0);
  const lastPoutReplyAtRef = useRef(0);

  const [idleOn, setIdleOn] = useState(true);

  const speech = useSpeechQueue({
    maxChars: 90,
    hideDelayMs: 3000,
    onSpeakingChange: (talking) => {
      controllerRef.current?.setTestSpeaking(talking);
    },
  });
  const speechRef = useRef(speech);
  speechRef.current = speech;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const vfx = vfxElRef.current
      ? createVfxOverlay(vfxElRef.current, { heartDelayMs: 2000 })
      : null;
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
    let unlistenTray: (() => void) | null = null;
    let unlistenSettings: (() => void) | null = null;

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

    void listen<SthenoSettings>("settings-updated", (event) => {
      setIdleOn(event.payload.idleMotionEnabled);
      controllerRef.current?.setIdleEnabled(event.payload.idleMotionEnabled);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenSettings = fn;
    });

    return () => {
      cancelled = true;
      if (dizzySpeechTimerRef.current !== null) {
        window.clearTimeout(dizzySpeechTimerRef.current);
        dizzySpeechTimerRef.current = null;
      }

      vfx?.destroy();
      document.documentElement.style.removeProperty("--stheno-zoom-scale");
      document.documentElement.style.removeProperty("--stheno-zoom-head-delta");
      document.documentElement.style.removeProperty("--stheno-zoom-offset-y");
      unlistenTray?.();
      unlistenSettings?.();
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
      speech.interrupt();
      return;
    }
    speech.say(TEST_TALK_LINE);
  };

  const toggleIdle = () => {
    const next = !idleOn;
    setIdleOn(next);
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

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
      <div
        ref={containerRef}
        onPointerDown={handleDragStart}
        style={{
          width: "100%",
          height: "100%",
          touchAction: "none",
          userSelect: "none",
          cursor: "grab",
        }}
      />

      <SpeechBubble
        text={speech.text}
        visible={speech.visible}
        chunkKey={speech.chunkKey}
      />

      <div ref={vfxElRef} className="stheno-vfx-layer" aria-hidden="true">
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
    </div>
  );
}
