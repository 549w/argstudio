import { fireEvent } from "@testing-library/react";

export function comboboxByLabel(
  container: ParentNode,
  label: string,
): HTMLButtonElement {
  const trigger = container.querySelector(
    `[role="combobox"][aria-label="${label}"]`,
  ) as HTMLButtonElement | null;
  if (!trigger) throw new Error(`missing combobox: ${label}`);
  return trigger;
}

export function chooseOption(
  container: ParentNode,
  trigger: HTMLButtonElement,
  optionText: string,
) {
  fireEvent.click(trigger);
  const options = [
    ...container.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  const option = options.find(
    (item) =>
      item.textContent?.trim() === optionText ||
      item.textContent?.includes(optionText),
  );
  if (!option) {
    throw new Error(
      `missing option: ${optionText}; available: ${options
        .map((item) => item.textContent?.trim())
        .join(", ")}`,
    );
  }
  fireEvent.click(option);
}

export function chooseByLabel(
  container: ParentNode,
  label: string,
  optionText: string,
) {
  chooseOption(container, comboboxByLabel(container, label), optionText);
}
