import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const windowErrors = {
  minimize: "Не удалось свернуть окно",
  toggleMaximize: "Не удалось изменить размер окна",
  close: "Не удалось закрыть окно",
};

export default function WindowBar() {
  const [error, setError] = useState("");
  const [maximized, setMaximized] = useState(false);
  const latestStateRequest = useRef(0);

  const refreshMaximized = useCallback(async () => {
    const request = ++latestStateRequest.current;
    try {
      const current = await getCurrentWindow().isMaximized();
      if (request === latestStateRequest.current) setMaximized(current);
    } catch {
      // Keep the last known state if the window query fails.
    }
  }, []);

  useEffect(() => {
    let frame = window.requestAnimationFrame(refreshMaximized);
    const onResize = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(refreshMaximized);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
  }, [refreshMaximized]);

  const controlWindow = async (action: keyof typeof windowErrors) => {
    setError("");
    try {
      await getCurrentWindow()[action]();
      if (action === "toggleMaximize") await refreshMaximized();
    } catch {
      setError(windowErrors[action]);
    }
  };
  const maximizeLabel = maximized
    ? "Восстановить размер окна"
    : "Развернуть окно";

  return (
    <div className="window-bar" role="group" aria-label="Управление окном">
      <div className="window-drag-area" data-tauri-drag-region="deep">
        {error && <span role="alert">{error}</span>}
      </div>
      <button
        type="button"
        aria-label="Свернуть окно"
        title="Свернуть окно"
        onClick={() => void controlWindow("minimize")}
      >
        <Minus size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => void controlWindow("toggleMaximize")}
      >
        {maximized ? (
          <Copy size={14} aria-hidden="true" />
        ) : (
          <Square size={14} aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="window-close"
        aria-label="Закрыть окно"
        title="Закрыть окно"
        onClick={() => void controlWindow("close")}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
