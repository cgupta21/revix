export class OfflineUpdateManager {
  constructor({ hasUnsavedWork = () => false, onUpdateAvailable = null } = {}) {
    this.hasUnsavedWork = hasUnsavedWork;
    this.onUpdateAvailable = onUpdateAvailable;
    this.updateAvailable = false;
    this.listeners = new AbortController();
  }

  attachRegistration(registration) {
    if (!registration) return;
    this.destroy();
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    const sync = () => {
      const waiting = registration.waiting;
      const available = Boolean(waiting && waiting.state === 'installed');
      if (available === this.updateAvailable) return;
      this.updateAvailable = available;
      this.onUpdateAvailable?.(available);
    };
    const watch = (worker) => worker?.addEventListener('statechange', sync, options);
    registration.addEventListener(
      'updatefound',
      () => watch(registration.installing),
      options,
    );
    watch(registration.waiting);
    watch(registration.installing);
    sync();
  }

  destroy() {
    this.listeners.abort();
  }

  async applyUpdate() {
    if (!this.updateAvailable) {
      return { ok: false, error: 'No pending application update is waiting.' };
    }
    return {
      ok: false,
      deferred: true,
      blockedByUnsavedWork: Boolean(this.hasUnsavedWork()),
      error:
        'Export any work you want to keep. Close every REVIX tab and installed app window, then reopen REVIX to use the update.',
    };
  }
}
