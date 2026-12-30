import { useEffect, useRef, type RefObject } from "react";

const layers: HTMLElement[] = [];
const release = new WeakMap<HTMLElement, () => void>();

// Scope keyboard commands to the front dialog, including nested export views.
export function useModalFocus(
  panelRef: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const opener = document.activeElement;
    layers.push(panel);
    panel.tabIndex = -1;
    const top = () => layers.at(-1) === panel;
    function keys(event: KeyboardEvent) {
      if (!top() || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(
        panel!.querySelectorAll<HTMLElement>(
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
      const first = controls[0];
      const last = controls.at(-1);
      const current = document.activeElement;
      if (
        !first ||
        current === panel ||
        !panel!.contains(current) ||
        current === (event.shiftKey ? first : last)
      ) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? panel!).focus();
      }
    }
    document.addEventListener("keydown", keys);
    if (!panel.contains(document.activeElement))
      panel.focus({ preventScroll: true });
    release.set(panel, () => {
      document.removeEventListener("keydown", keys);
      const restore = top();
      const index = layers.indexOf(panel);
      if (index >= 0) layers.splice(index, 1);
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
    return () => {
      release.get(panel)?.();
      release.delete(panel);
    };
  }, [panelRef]);
}
