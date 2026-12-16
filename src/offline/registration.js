export async function registerOfflineServiceWorker({
  swUrl = './sw.js',
  scope = './',
  updateManager = null,
} = {}) {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !navigator.serviceWorker
  ) {
    return {
      supported: false,
      registration: null,
      error: 'Service Worker is not supported in this browser.',
    };
  }
  try {
    const registration = await navigator.serviceWorker.register(swUrl, {
      scope,
      updateViaCache: 'none',
    });
    updateManager?.attachRegistration(registration);
    return { supported: true, registration, error: null };
  } catch (err) {
    return {
      supported: true,
      registration: null,
      error: err?.message || 'Unable to register offline Service Worker.',
    };
  }
}

export class PwaInstallController {
  constructor({ onAvailabilityChange = null } = {}) {
    this.deferredPrompt = null;
    this.installed = false;
    this.onAvailabilityChange = onAvailabilityChange;
    this._onBeforeInstall = (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      this.onAvailabilityChange?.(true);
    };
    this._onAppInstalled = () => {
      this.deferredPrompt = null;
      this.installed = true;
      this.onAvailabilityChange?.(false);
    };
  }

  start() {
    if (typeof window === 'undefined') return;
    window.addEventListener('beforeinstallprompt', this._onBeforeInstall);
    window.addEventListener('appinstalled', this._onAppInstalled);
  }

  stop() {
    if (typeof window === 'undefined') return;
    window.removeEventListener('beforeinstallprompt', this._onBeforeInstall);
    window.removeEventListener('appinstalled', this._onAppInstalled);
  }

  get canPromptInstall() {
    return Boolean(this.deferredPrompt && !this.installed);
  }

  async promptInstall() {
    if (!this.deferredPrompt) {
      return {
        supported: false,
        outcome: 'unavailable',
        guidance:
          'Use your browser menu (Install app / Add to Home Screen) to install REVIX.',
      };
    }
    this.deferredPrompt.prompt();
    const choice = await this.deferredPrompt.userChoice;
    this.deferredPrompt = null;
    this.onAvailabilityChange?.(false);
    return { supported: true, outcome: choice?.outcome || 'dismissed' };
  }
}
