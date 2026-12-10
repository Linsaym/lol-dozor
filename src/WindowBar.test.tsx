import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, test, vi } from "vitest";
import WindowBar from "./WindowBar";

afterEach(clearMocks);

test("sends the minimize and close commands to the main window", () => {
  mockWindows("main");
  const invoke = vi.fn();
  mockIPC(invoke);
  render(<WindowBar />);

  const bar = within(screen.getByRole("group", { name: "Управление окном" }));
  fireEvent.click(bar.getByRole("button", { name: "Свернуть окно" }));
  fireEvent.click(bar.getByRole("button", { name: "Закрыть окно" }));

  expect(invoke).toHaveBeenNthCalledWith(1, "plugin:window|minimize", {
    label: "main",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "plugin:window|close", {
    label: "main",
  });
});
