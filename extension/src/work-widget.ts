/**
 * work-widget — the /work footer's status key: `attach` keeps the session's UI
 * context, `detach` clears the key at session_shutdown.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "ensemble:work";

let activeCtx: ExtensionContext | undefined;

/** Capture the Pi extension context from session_start. */
export function attach(ctx: ExtensionContext): void {
  activeCtx = ctx;
}

/** Drop the context reference + clear the status. Called on session_shutdown. */
export function detach(): void {
  if (activeCtx) {
    try {
      activeCtx.ui.setStatus(STATUS_KEY, undefined);
    } catch {
      /* session going away anyway */
    }
  }
  activeCtx = undefined;
}
