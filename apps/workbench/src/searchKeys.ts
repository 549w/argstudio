// Give the search field the first Escape before its enclosing dialog.
export function clearSearch(event: KeyboardEvent) {
  const field = event.currentTarget;
  if (event.isComposing || !(field instanceof HTMLInputElement) || !field.value)
    return;
  event.preventDefault();
  event.stopPropagation();
  field.value = "";
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
