// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { Select } from "@arg/ui";

afterEach(cleanup);

function Harness({
  onChange,
  disabled,
}: {
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState("b");
  return (
    <Select
      aria-label="测试选择"
      value={value}
      disabled={disabled}
      onChange={(event) => {
        setValue(event.target.value);
        onChange?.(event.target.value);
      }}
    >
      <option value="a">选项甲</option>
      <option value="b">选项乙</option>
      <option value="c" disabled>
        禁用丙
      </option>
    </Select>
  );
}

it("opens a custom listbox, selects options and exposes combobox state", async () => {
  const onChange = vi.fn();
  const { container } = render(<Harness onChange={onChange} />);
  const trigger = screen.getByRole("combobox", { name: "测试选择" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.dataset.value).toBe("b");
  expect(trigger.textContent).toContain("选项乙");
  expect(container.querySelector("select")).toBeNull();
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const listbox = screen.getByRole("listbox", { name: "测试选择" });
  expect(listbox).toBeDefined();
  const options = screen.getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "选项甲",
    "选项乙",
    "禁用丙",
  ]);
  expect(options[1]!.getAttribute("aria-selected")).toBe("true");
  fireEvent.click(options[0]!);
  expect(onChange).toHaveBeenCalledWith("a");
  expect(trigger.dataset.value).toBe("a");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("supports keyboard navigation, skipping disabled options, and Escape", async () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const trigger = screen.getByRole("combobox", { name: "测试选择" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(trigger, { key: "End" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  // Disabled option cannot be chosen by keyboard.
  expect(onChange).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(trigger, { key: "Home" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith("a");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("closes on outside pointer and ignores disabled triggers", () => {
  render(<Harness />);
  const trigger = screen.getByRole("combobox", { name: "测试选择" });
  fireEvent.click(trigger);
  expect(screen.getByRole("listbox")).toBeDefined();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("listbox")).toBeNull();
  cleanup();
  render(<Harness disabled />);
  const disabled = screen.getByRole("combobox", { name: "测试选择" });
  expect((disabled as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(disabled);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("positions the menu within viewport bounds near the bottom edge", async () => {
  render(<Harness />);
  const trigger = screen.getByRole("combobox", { name: "测试选择" });
  Object.defineProperty(window, "innerHeight", {
    value: 400,
    configurable: true,
  });
  Object.defineProperty(window, "innerWidth", {
    value: 320,
    configurable: true,
  });
  trigger.getBoundingClientRect = () =>
    ({
      left: 290,
      right: 310,
      top: 360,
      bottom: 388,
      width: 20,
      height: 28,
      x: 290,
      y: 360,
      toJSON: () => ({}),
    }) as DOMRect;
  fireEvent.click(trigger);
  const menu = await waitFor(() => screen.getByRole("listbox"));
  expect(menu.style.bottom).not.toBe("");
  expect(menu.style.top).toBe("");
  expect(parseFloat(menu.style.left)).toBeLessThanOrEqual(320 - 120 - 8);
});
