import { useEffect, useRef, useState } from "react";
import { Application, Ticker, extensions } from "pixi.js";
import { Live2DModel, Live2DPlugin } from "untitled-pixi-live2d-engine/cubism";
import {
  attachNaturalMotion,
  type NaturalMotionController,
} from "./engine/naturalMotion";
import { attachDesktopCursor } from "./engine/desktopCursor";
import "./App.css";
import { useSpeechQueue } from "./hooks/useSpeechQueue";
import { SpeechBubble } from "./components/SpeechBubble";
import { listen } from "@tauri-apps/api/event";
import type { SthenoSettings } from "./types/settings";
import { getCurrentWindow } from "@tauri-apps/api/window";

extensions.add(Live2DPlugin);
Live2DModel.registerTicker(Ticker);

const MODEL_URL = "/avatars/stheno_original/stheno.model3.json";

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<NaturalMotionController | null>(null);

  const [idleOn, setIdleOn] = useState(true);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let initialized = false;
    let app: Application | null = null;
    let model: Live2DModel | null = null;
    let controller: NaturalMotionController | null = null;
    let disposeCursor: (() => void) | null = null;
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

      const motionController = attachNaturalMotion(loadedModel, instance.ticker);
      controller = motionController;
      controllerRef.current = motionController;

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
        handleTestTalk();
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
      unlistenTray?.();
      unlistenSettings?.();
      disposeCursor?.();
      disposeCursor = null;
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
    // Chỉ kéo khi nhấn giữ chuột trái (button === 0)
    if (e.button !== 0) return;
    // Bỏ qua nếu đang bấm vào nút bấm
    if ((e.target as HTMLElement).closest("button, [data-no-drag]")) return;

    void getCurrentWindow().startDragging().catch(() => {
      // Bỏ qua nếu đang mở thử ngoài môi trường Tauri (Chrome)
    });
  };

  const speech = useSpeechQueue({
    maxChars: 90,
    hideDelayMs: 3000,
    onSpeakingChange: (talking) => {
      controllerRef.current?.setTestSpeaking(talking);
    },
  });

  const handleTestTalk = () => {
    if (speech.isSpeaking) {
      speech.interrupt();
      return;
    }
    speech.say(
      "Ê Dũng, mình vừa thử chia câu dài thành từng bong bóng ngắn nè! Mỗi câu sẽ thay chữ mượt mà ngay trong một khung duy nhất, không bị chồng chéo che mặt đâu. Đợi mình nói xong hết câu này khoảng ba giây là bong bóng tự mờ biến mất nhé."
    );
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
  };

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
      <div
        ref={containerRef}
        onPointerDown={handleDragStart}
        style={{ width: "100%", height: "100%" }}
      />
      <SpeechBubble
        text={speech.text}
        visible={speech.visible}
        chunkKey={speech.chunkKey}
      />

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