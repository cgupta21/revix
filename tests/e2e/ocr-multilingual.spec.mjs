import { expect, test } from '@playwright/test';

async function renderTextImageBuffer(page, text, fontSpec, mime = 'image/png') {
  const dataUrl = await page.evaluate(
    ({ txt, font, mimeType }) => {
      const c = document.createElement('canvas');
      c.width = 960;
      c.height = 240;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#000000';
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, c.width / 2, c.height / 2);
      return c.toDataURL(mimeType, 0.95);
    },
    { txt: text, font: fontSpec, mimeType: mime },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test.describe('REVIX OCR Multilingual Fixtures', () => {
  test('English PNG and JPEG fixtures recognize accurately offline-first', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#ocr-open-tool').click();
    await expect(page.locator('#ocr-workspace')).toBeVisible();

    const pngBuf = await renderTextImageBuffer(
      page,
      'REVIX ENGLISH 2026',
      'bold 48px Arial, sans-serif',
      'image/png',
    );
    await page.locator('#ocr-image-input').setInputFiles({
      name: 'eng-fixture.png',
      mimeType: 'image/png',
      buffer: pngBuf,
    });
    await page.locator('#ocr-run-btn').click();
    await expect(page.locator('#ocr-text-editor')).toHaveValue(/REVIX ENGLISH 2026/i, {
      timeout: 30_000,
    });

    const jpgBuf = await renderTextImageBuffer(
      page,
      'JPEG FIXTURE 8842',
      'bold 48px Arial, sans-serif',
      'image/jpeg',
    );
    await page.locator('#ocr-image-input').setInputFiles({
      name: 'eng-fixture.jpg',
      mimeType: 'image/jpeg',
      buffer: jpgBuf,
    });
    await page.locator('#ocr-run-btn').click();
    await expect(page.locator('#ocr-text-editor')).toHaveValue(/JPEG FIXTURE 8842/i, {
      timeout: 30_000,
    });
  });

  test('Hindi and Kannada fixtures recognize target scripts when online CDN models are enabled', async ({
    page,
  }) => {
    test.skip(
      !process.env.REVIX_ONLINE_OCR,
      'External CDN model download test runs only when REVIX_ONLINE_OCR=1',
    );

    await page.goto('/');
    await page.locator('#ocr-open-tool').click();
    await expect(page.locator('#ocr-workspace')).toBeVisible();

    for (const langCase of [
      {
        code: 'hin',
        label: 'Hindi',
        text: 'नमस्ते भारत',
        font: 'bold 54px "Nirmala UI", "Mangal", sans-serif',
        scriptRegex: /[\u0900-\u097F]/,
      },
      {
        code: 'kan',
        label: 'Kannada',
        text: 'ನಮಸ್ಕಾರ ಕರ್ನಾಟಕ',
        font: 'bold 54px "Nirmala UI", "Tunga", sans-serif',
        scriptRegex: /[\u0C80-\u0CFF]/,
      },
    ]) {
      await page.locator('#ocr-lang-search').fill(langCase.label);
      await page
        .locator('#ocr-lang-list .ocr-lang-row', { hasText: `(${langCase.code})` })
        .locator('input[type="checkbox"]')
        .check();

      await page.locator('#ocr-lang-search').fill('English');
      const engCb = page
        .locator('#ocr-lang-list .ocr-lang-row', { hasText: '(eng)' })
        .locator('input[type="checkbox"]');
      if (await engCb.isChecked()) await engCb.uncheck();

      const buf = await renderTextImageBuffer(page, langCase.text, langCase.font);
      await page.locator('#ocr-image-input').setInputFiles({
        name: `fixture-${langCase.code}.png`,
        mimeType: 'image/png',
        buffer: buf,
      });
      await page.locator('#ocr-run-btn').click();
      await expect(page.locator('#ocr-text-editor')).toHaveValue(langCase.scriptRegex, {
        timeout: 60_000,
      });
    }
  });
});
