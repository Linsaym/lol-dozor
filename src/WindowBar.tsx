import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, X } from "lucide-react";
import { useState } from "react";

export default function WindowBar() {
  const [error, setError] = useState("");

  const controlWindow = async (action: "minimize" | "close") => {
    setError("");
    try {
      await getCurrentWindow()[action]();
    } catch {
      setError(
        action === "minimize"
          ? "Не удалось свернуть окно"
          : "Не удалось закрыть окно",
      );
    }
  };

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
