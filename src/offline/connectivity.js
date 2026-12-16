export class ConnectivityMonitor {
  constructor({ onChange = null } = {}) {
    this.onChange = onChange;
    this.online =
      typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true;
    this._onOnline = () => this._setOnline(true);
    this._onOffline = () => this._setOnline(false);
    this._bound = false;
  }

  _setOnline(next) {
    if (this.online === next) return;
    this.online = next;
    this.onChange?.(this.online);
  }

  start() {
    if (this._bound || typeof window === 'undefined') return;
    window.addEventListener('online', this._onOnline);
    window.addEventListener('offline', this._onOffline);
    this._bound = true;
  }

  stop() {
    if (!this._bound || typeof window === 'undefined') return;
    window.removeEventListener('online', this._onOnline);
    window.removeEventListener('offline', this._onOffline);
    this._bound = false;
  }
}
