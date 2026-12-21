import { useEffect, useRef } from "react";
import { Application, Ticker, extensions } from "pixi.js";
import { Live2DModel, Live2DPlugin } from "untitled-pixi-live2d-engine/cubism";
import "./App.css";

extensions.add(Live2DPlugin);
Live2DModel.registerTicker(Ticker);

// Đổi lại thành "/avatars/stheno/stheno.model3.json" nếu tên thư mục thật là stheno
const MODEL_URL = "/avatars/stheno_original/stheno.model3.json";

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let initialized = false;
    let app: Application | null = null;
    let model: Live2DModel | null = null;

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

      const loadedModel = await Live2DModel.from(MODEL_URL);
      if (cancelled) {
        loadedModel.destroy();
        return;
      }

      model = loadedModel;

      const scale =
        Math.min(
          instance.screen.width / loadedModel.width,
          instance.screen.height / loadedModel.height
        ) * 0.9;

      loadedModel.scale.set(scale);
      loadedModel.anchor.set(0.5, 0.5);
      loadedModel.position.set(
        instance.screen.width / 2,
        instance.screen.height / 2
      );

      instance.stage.addChild(loadedModel);
    })().catch((err) => console.error("Load Live2D lỗi:", err));

    return () => {
      cancelled = true;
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

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
      <div style={{ position: "relative", width: "100vw", height: "100vh" }}>
        <div
          data-tauri-drag-region
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 28,
            zIndex: 10,
            cursor: "move",
          }}
        />
        <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      </div>
    </div>

  );
}