export interface ConfirmActionOptions {
  title: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

/**
 * Asks the user to confirm a destructive action and resolves to whether they
 * agreed.
 *
 * Uses Element Plus' message box rather than the native `window.confirm`:
 * browsers may silently suppress native dialogs (e.g. after "prevent this page
 * from creating additional dialogs", or inside sandboxed frames), in which case
 * `confirm()` returns `false` and the action looks like it does nothing at all.
 *
 * The message box is imported lazily: this util sits on the app-shell import
 * chain (App → useAppController → useNotifications → useNotificationActions →
 * here), and a static `ElMessageBox` import drags Element Plus plus its
 * lodash-es/tinycolor dependencies into the initial bundle for every login.
 * The box is only needed after the user clicks a destructive button, by which
 * time the async chunk has long since loaded.
 */
export async function confirmAction(message: string, options: ConfirmActionOptions): Promise<boolean> {
  try {
    // unplugin-element-plus injects per-component styles only for static named
    // imports; a dynamic import bypasses it, so pull the message-box css chunk
    // explicitly alongside the JS.
    const [{ ElMessageBox }] = await Promise.all([
      import("element-plus"),
      import("element-plus/es/components/message-box/style/css")
    ]);
    await ElMessageBox.confirm(message, options.title, {
      type: "warning",
      confirmButtonText: options.confirmLabel ?? "确定",
      cancelButtonText: options.cancelLabel ?? "取消"
    });
    return true;
  } catch {
    return false;
  }
}
