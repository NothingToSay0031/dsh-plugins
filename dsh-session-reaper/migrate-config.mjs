/** ConfigEditor migration; no profile I/O and no nested HMR transaction from an apply callback. */
import { upgradedConfig } from './config.mjs';

export function scheduleConfigUpgrade(ctx, raw, { onError = () => {} } = {}) {
  if (raw?.configVersion >= 1) return;
  let alive = true, pending = false, finished = false, timer = null;
  let retryAfterEvent = false, stopEvent;
  function request() {
    if (!alive || pending || finished) return;
    pending = true;
    timer = setTimeout(() => {
      timer = null;
      if (!alive) return;
      let editor, entry;
      try { editor = ctx.get('configEditor'); entry = ctx.fiber.entry; }
      catch (error) { pending = false; finished = true; onError(error); return; }
      if (!editor || !entry) {
        pending = false; finished = true;
        onError(new Error('ConfigEditor unavailable; configuration was not saved')); return;
      }
      void Promise.resolve().then(() => editor.edit(entry,
        current => current.configVersion >= 1 ? current : upgradedConfig(current))).then(() => {
        pending = false; finished = true; stopEvent?.();
      }, error => {
        pending = false;
        // A timer inherits the AsyncLocalStorage context that activated the plugin. HMR rejects
        // nested edits even after that activation returns. Retry only when an ordinary session
        // event supplies a new driver chain; never reach into HMR's private transaction state.
        if (String(error?.message ?? error).includes('HMR transactions cannot be nested')) {
          retryAfterEvent = true;
        } else { finished = true; stopEvent?.(); onError(error); }
      });
    }, 100);
    timer.unref?.();
  }
  if (typeof ctx.on === 'function') stopEvent = ctx.on('session/event', () => {
    if (retryAfterEvent) { retryAfterEvent = false; request(); }
  });
  ctx.effect(() => () => { alive = false; if (timer !== null) clearTimeout(timer); stopEvent?.(); });
  request();
}
