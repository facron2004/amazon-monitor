import { ElMessageBox } from "element-plus";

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
 */
export async function confirmAction(message: string, options: ConfirmActionOptions): Promise<boolean> {
  try {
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
