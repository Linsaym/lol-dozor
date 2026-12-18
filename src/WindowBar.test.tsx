import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, test, vi } from "vitest";
import WindowBar from "./WindowBar";

afterEach(() => {
  cleanup();
  clearMocks();
});

test("sends the minimize and close commands to the main window", async () => {
  mockWindows("main");
  const invoke = vi.fn(() => false);
  mockIPC(invoke);
  render(<WindowBar />);

  const bar = within(screen.getByRole("group", { name: "Управление окном" }));
  await act(async () => {
    fireEvent.click(bar.getByRole("button", { name: "Свернуть окно" }));
    fireEvent.click(bar.getByRole("button", { name: "Закрыть окно" }));
  });

  expect(invoke).toHaveBeenCalledWith("plugin:window|minimize", {
    label: "main",
  });
  expect(invoke).toHaveBeenCalledWith("plugin:window|close", {
    label: "main",
  });
});

test("maximizes and restores the window and reflects native resizing", async () => {
  mockWindows("main");
  let maximized = false;
  const invoke = vi.fn((command: string) => {
    if (command === "plugin:window|toggle_maximize") maximized = !maximized;
    if (command === "plugin:window|is_maximized") return maximized;
  });
  mockIPC(invoke);
  render(<WindowBar />);

  fireEvent.click(screen.getByRole("button", { name: "Развернуть окно" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Восстановить размер окна" }),
  );
  expect(
    await screen.findByRole("button", { name: "Развернуть окно" }),
  ).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("plugin:window|toggle_maximize", {
    label: "main",
  });

  maximized = true;
  fireEvent.resize(window);
  expect(
    await screen.findByRole("button", { name: "Восстановить размер окна" }),
  ).toBeVisible();
});
