import type { ObjectDirective } from "vue";

const layers: HTMLElement[] = [];
const release = new WeakMap<HTMLElement, () => void>();

// Scope keyboard commands to the front dialog, including nested export views.
export const vModalFocus: ObjectDirective<HTMLElement, () => void> = {
  mounted(panel, binding) {
    const opener = document.activeElement;
    layers.push(panel);
    panel.tabIndex = -1;
    const top = () => layers.at(-1) === panel;
    function keys(event: KeyboardEvent) {
      if (!top() || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        binding.value();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]',
        ),
      ).filter(
        (el) =>
          el.tabIndex >= 0 &&
          !el.matches(":disabled") &&
          !el.closest(
            "[hidden], [inert], details:not([open]) > :not(summary)",
          ) &&
          el.getClientRects().length &&
          getComputedStyle(el).visibility !== "hidden",
      );
      const first = controls[0],
        last = controls.at(-1);
      const current = document.activeElement;
      if (
        !first ||
        current === panel ||
        !panel.contains(current) ||
        current === (event.shiftKey ? first : last)
      ) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? panel).focus();
      }
    }
    document.addEventListener("keydown", keys);
    if (!panel.contains(document.activeElement))
      panel.focus({ preventScroll: true });
    release.set(panel, () => {
      document.removeEventListener("keydown", keys);
      const restore = top();
      layers.splice(layers.indexOf(panel), 1);
      if (!restore) return;
      const parent = layers.at(-1);
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (!parent || parent.contains(opener))
      )
        opener.focus({ preventScroll: true });
      else
        (parent ?? document.querySelector<HTMLElement>(".fab"))?.focus({
          preventScroll: true,
        });
    });
  },
  unmounted(panel) {
    release.get(panel)?.();
    release.delete(panel);
  },
};
