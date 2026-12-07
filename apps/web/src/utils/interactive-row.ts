/**
 * Keyboard activation for click-only row elements.
 *
 * Several tables and lists open a drawer / select a row on `@click` only, which
 * left them unreachable for keyboard users: a `<tr>`, `<td>` or `<article>` is
 * not focusable and emits no click on Enter/Space. The fix is deliberately split
 * in two so it stays testable without a DOM:
 *
 * - the element gets `tabindex="0"` (+ the keydown handler below);
 * - `role="button"` is added only where it does not destroy table semantics
 *   (`<tr>` / `<td>` keep their implicit `row` / `cell` roles — overriding them
 *   makes screen readers announce a broken table).
 *
 * The handler mirrors native button behaviour: Enter and Space activate, other
 * keys are ignored, held-down keys don't auto-repeat the action, and Space has
 * its default (scroll) prevented so the page doesn't jump.
 */
export interface RowKeyEvent {
  key: string;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** Native `KeyboardEvent.preventDefault`. */
  preventDefault?: () => void;
}

export function isRowActivationKey(key: string): boolean {
  // "Spacebar" is the legacy IE/Edge name for Space.
  return key === "Enter" || key === " " || key === "Spacebar";
}

/**
 * Run `activate` when `event` is an activation key.
 * Returns true when the key was consumed (useful in tests and handlers).
 */
export function activateRowOnKey(event: RowKeyEvent, activate: () => void): boolean {
  if (!isRowActivationKey(event.key)) return false;
  if (event.repeat) return false;
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  event.preventDefault?.();
  activate();
  return true;
}
