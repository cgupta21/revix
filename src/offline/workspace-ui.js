import { formatBytes } from '../pdf/limits.js';
import {
  clearOptionalOfflineAssets,
  fetchOfflineManifest,
  prepareFeatureGroup,
} from './cache-manager.js';
import { OFFLINE_GROUPS } from './manifest.js';
import { getOfflineStorageOverview } from './storage.js';

export class OfflineWorkspaceUI {
  constructor({
    dialogEl,
    openBtnEl,
    connectivity,
    updateManager,
    installController,
    onStatus = () => {},
  }) {
    this.dialogEl = dialogEl;
    this.openBtnEl = openBtnEl;
    this.connectivity = connectivity;
    this.updateManager = updateManager;
    this.installController = installController;
    this.onStatus = onStatus;

    this.manifest = null;
    this.manifestController = null;
    this.abortController = null;
    this.isPreparing = false;
    this._activePreparePromise = null;
    this._bound = false;
  }

  init() {
    if (this._bound) return;
    this._bound = true;

    this.openBtnEl?.addEventListener('click', () => this.openDialog());
    document
      .getElementById('offline-close-btn')
      ?.addEventListener('click', () => this.dialogEl?.close());
    document
      .getElementById('offline-prepare-all')
      ?.addEventListener('click', () => this.prepareGroups(OFFLINE_GROUPS));
    document
      .getElementById('offline-prepare-editors')
      ?.addEventListener('click', () => this.prepareGroups(['essential', 'editors']));
    document
      .getElementById('offline-prepare-ocr')
      ?.addEventListener('click', () => this.prepareGroups(['essential', 'ocr']));
    document.getElementById('offline-cancel-btn')?.addEventListener('click', () => {
      this.abortController?.abort();
    });
    document.getElementById('offline-clear-btn')?.addEventListener('click', async () => {
      await this.clearCaches();
    });
    document
      .getElementById('offline-apply-update')
      ?.addEventListener('click', async () => {
        const res = await this.updateManager?.applyUpdate();
        if (res && !res.ok && res.error) {
          this.onStatus(res.error);
        }
      });
    document.getElementById('pwa-install-btn')?.addEventListener('click', async () => {
      if (!this.installController) return;
      const res = await this.installController.promptInstall();
      const note = document.getElementById('pwa-install-note');
      if (note && res.guidance) {
        note.textContent = res.guidance;
      }
      await this.refresh();
    });

    this.connectivity?.start();
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
      this.abortController?.abort();
      this.refresh().catch(() => {});
    });
    this._syncConnectivityUI();
    this.refresh().catch(() => {});
  }

  _syncConnectivityUI() {
    const online = this.connectivity ? this.connectivity.online : true;
    const netEl = document.getElementById('offline-net-status');
    if (netEl) {
      netEl.textContent = online ? 'Online' : 'Offline';
    }
    if (this.openBtnEl) {
      this.openBtnEl.dataset.netOnline = online ? 'true' : 'false';
      if (!this.openBtnEl.dataset.offlineReady) {
        this.openBtnEl.dataset.offlineReady = 'false';
      }
    }
  }

  async openDialog() {
    if (this.dialogEl && !this.dialogEl.open) {
      this.dialogEl.showModal?.();
    }
    await this.refresh();
  }

  async _ensureManifest() {
    const controller = navigator.serviceWorker?.controller;
    if (!controller) return null;
    if (this.manifest && this.manifestController === controller) return this.manifest;
    const res = await fetchOfflineManifest();
    if (res.ok && navigator.serviceWorker.controller === controller) {
      this.manifest = res.manifest;
      this.manifestController = controller;
      return this.manifest;
    }
    return null;
  }

  async prepareGroups(groups = OFFLINE_GROUPS) {
    if (this.isPreparing) return;
    if (this.connectivity && !this.connectivity.online) {
      this.onStatus('Connect to the network to prepare offline resources.');
      return;
    }

    this.isPreparing = true;
    this.abortController = new AbortController();
    this._syncBusyUI(true);

    const bar = document.getElementById('offline-progress-bar');
    const lbl = document.getElementById('offline-progress-label');
    const run = (async () => {
      try {
        const manifest = await this._ensureManifest();
        if (!manifest) {
          this.onStatus(
            'Offline release verification is unavailable. Try again shortly.',
          );
          return;
        }
        for (const group of groups) {
          if (this.abortController.signal.aborted) {
            this.onStatus('Offline preparation cancelled.');
            return;
          }
          const res = await prepareFeatureGroup({
            manifest,
            group,
            signal: this.abortController.signal,
            onProgress: ({ loadedCount, totalCount, loadedBytes, totalBytes }) => {
              if (bar) {
                bar.value = totalCount ? Math.round((loadedCount / totalCount) * 100) : 0;
              }
              if (lbl) {
                lbl.textContent = `Caching ${group}: ${loadedCount}/${totalCount} (${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)})`;
              }
            },
          });
          if (res.cancelled) {
            if (lbl) lbl.textContent = 'Offline preparation cancelled.';
            this.onStatus('Offline preparation cancelled.');
            return;
          }
          if (!res.ok) {
            if (lbl) lbl.textContent = res.error || 'Offline preparation failed.';
            this.onStatus(res.error || 'Offline preparation failed.');
            return;
          }
        }
        if (lbl) lbl.textContent = 'Selected offline resources are ready.';
        this.onStatus('Offline access prepared.');
      } finally {
        this.isPreparing = false;
        this.abortController = null;
        this._activePreparePromise = null;
        this._syncBusyUI(false);
        await this.refresh();
      }
    })();
    this._activePreparePromise = run;
    return run;
  }

  async clearCaches() {
    this.abortController?.abort();
    if (this._activePreparePromise) {
      await this._activePreparePromise.catch(() => {});
    }
    try {
      const manifest = await this._ensureManifest();
      if (!manifest) throw new Error('Active release unavailable.');
      await clearOptionalOfflineAssets(manifest);
      await this.refresh();
      this.onStatus('Cleared downloaded editor and OCR assets for this release.');
    } catch {
      this.onStatus('Unable to clear downloaded offline assets.');
    }
  }

  _syncBusyUI(busy) {
    const cancelBtn = document.getElementById('offline-cancel-btn');
    if (cancelBtn) cancelBtn.disabled = !busy;
    for (const id of [
      'offline-prepare-all',
      'offline-prepare-editors',
      'offline-prepare-ocr',
      'offline-clear-btn',
    ]) {
      const el = document.getElementById(id);
      if (el) el.disabled = busy;
    }
  }

  async refresh() {
    this._syncConnectivityUI();
    const manifest = await this._ensureManifest();
    const overview = await getOfflineStorageOverview({ manifest });

    const online = this.connectivity ? this.connectivity.online : true;
    const netEl = document.getElementById('offline-net-status');
    if (netEl) {
      netEl.textContent = online ? 'Online' : 'Offline';
    }
    if (this.openBtnEl) {
      const allReady =
        overview.readiness.essential?.ready &&
        overview.readiness.editors?.ready &&
        overview.readiness.ocr?.ready;
      this.openBtnEl.textContent = allReady
        ? online
          ? 'Offline Ready'
          : 'Offline Mode'
        : online
          ? 'Offline'
          : 'Offline (Limited)';
      this.openBtnEl.dataset.offlineReady = allReady ? 'true' : 'false';
      this.openBtnEl.dataset.netOnline = online ? 'true' : 'false';
    }

    const setGroup = (id, g) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (!g) {
        el.textContent = 'Unavailable';
        return;
      }
      el.textContent = g.ready
        ? `Ready (${formatBytes(g.cachedBytes)})`
        : `${formatBytes(g.cachedBytes)} / ${formatBytes(g.totalBytes)} cached`;
      el.dataset.ready = g.ready ? 'true' : 'false';
    };
    setGroup('offline-ready-essential', overview.readiness.essential);
    setGroup('offline-ready-editors', overview.readiness.editors);
    setGroup('offline-ready-ocr', overview.readiness.ocr);

    const appStoreEl = document.getElementById('offline-storage-summary');
    if (appStoreEl) {
      const estNote = overview.browserEstimate
        ? ` · Browser est.: ${formatBytes(overview.browserEstimate.usageBytes)} / ${formatBytes(overview.browserEstimate.quotaBytes)}`
        : '';
      appStoreEl.textContent = `App cache: ${formatBytes(overview.appCachedBytes)} / ${formatBytes(overview.appTotalBytes)}${estNote}`;
    }

    const ocrStoreEl = document.getElementById('offline-ocr-storage-summary');
    if (ocrStoreEl) {
      ocrStoreEl.textContent = `OCR language cache: ${overview.ocrModelsCount} model(s) (${formatBytes(overview.ocrModelsBytes)})`;
    }

    const updateBanner = document.getElementById('offline-update-banner');
    if (updateBanner) {
      updateBanner.hidden = !this.updateManager?.updateAvailable;
    }

    const installBtn = document.getElementById('pwa-install-btn');
    const installNote = document.getElementById('pwa-install-note');
    if (installBtn && this.installController) {
      installBtn.textContent = this.installController.canPromptInstall
        ? 'Install REVIX App'
        : 'Install Guide';
    }
    if (installNote && this.installController?.installed) {
      installNote.textContent = 'REVIX is installed.';
    }
  }
}
