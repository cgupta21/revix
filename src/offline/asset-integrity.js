// Also embedded in the classic service worker at build time.
export async function verifyOfflineAsset(asset, response) {
  if (
    !response?.ok ||
    response.status !== 200 ||
    response.redirected ||
    response.type === 'opaque' ||
    response.type === 'opaqueredirect'
  ) {
    throw new Error(
      `Unexpected offline asset response (${response?.status || 'network error'}).`,
    );
  }
  if (!asset.sha256) return;
  const reader = response.clone().body.getReader();
  const bytes = new Uint8Array(Math.max(asset.bytes, asset.rawBytes || 0));
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw new Error('Asset size mismatch.');
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== asset.bytes && offset !== asset.rawBytes)
      throw new Error('Asset size mismatch.');
  } catch (error) {
    void reader.cancel().catch(() => {});
    void response.body.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes.subarray(0, offset)),
  );
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== (offset === asset.rawBytes ? asset.rawSha256 : asset.sha256)) {
    void response.body.cancel().catch(() => {});
    throw new Error('Asset SHA-256 mismatch.');
  }
}
