import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

function parseRgb(rgbStr) {
  const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function luminance([r, g, b]) {
  const [rs, gs, bs] = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function contrastRatio(c1, c2) {
  const l1 = luminance(c1);
  const l2 = luminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test.describe('REVIX UI/UX Polish & Accessibility Regression', () => {
  test('production copy, toolkit cards, typography scale, disabled controls, and contrast meet standards', async ({
    page,
  }) => {
    await page.goto('/');
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(
      /DESIGN PREVIEW|UI FOUNDATION|RX \/ SYSTEM 03|Files stay on your device in this preview/i,
    );

    await expect(page.locator('#tool-card-pdf h3')).toHaveText('PDF Editor');
    await expect(page.locator('#tool-card-image h3')).toHaveText('Image Editor');
    await expect(page.locator('#tool-card-doc h3')).toHaveText('Document Editor');
    await expect(page.locator('#tool-card-ocr h3')).toHaveText('OCR & Text Extraction');
    for (const card of [
      '#tool-card-pdf',
      '#tool-card-image',
      '#tool-card-doc',
      '#tool-card-ocr',
    ]) {
      await expect(page.locator(`${card} .tool-tag`)).toHaveText('Available');
    }

    const metrics = await page.evaluate(() => {
      const fs = (sel) =>
        parseFloat(getComputedStyle(document.querySelector(sel)).fontSize);
      const nav = document.querySelector('.nav-link');
      const disabledSide = document.getElementById('pdf-rotate-preview');
      const toolbarBtn = document.querySelector('.toolbar-btn');
      const toolbarIconBtn = document.querySelector('.toolbar-icon-btn');
      const sideTool = document.querySelector('.side-tool');
      const sidebarLabel = document.querySelector('.sidebar-label');
      const brandSmall = document.querySelector('.brand small');
      return {
        h3: fs('.tool h3'),
        p: fs('.tool p'),
        tag: fs('.tool-tag'),
        nav: fs('.nav-link'),
        editorFooter: fs('.editor-footer'),
        footer: fs('.footer'),
        toolbarBtnSize: parseFloat(getComputedStyle(toolbarBtn).fontSize),
        toolbarBtnMinHeight: parseFloat(getComputedStyle(toolbarBtn).minHeight),
        toolbarIconBtnMinHeight: parseFloat(getComputedStyle(toolbarIconBtn).minHeight),
        sideToolSize: parseFloat(getComputedStyle(sideTool).fontSize),
        sidebarLabelSize: parseFloat(getComputedStyle(sidebarLabel).fontSize),
        brandSmallSize: parseFloat(getComputedStyle(brandSmall).fontSize),
        disabledOpacity: getComputedStyle(disabledSide).opacity,
        disabledColor: getComputedStyle(disabledSide).color,
        disabledBg: getComputedStyle(disabledSide).backgroundColor,
        navColor: getComputedStyle(nav).color,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });

    expect(metrics.h3).toBeGreaterThanOrEqual(18);
    expect(metrics.p).toBeGreaterThanOrEqual(14);
    expect(metrics.tag).toBeGreaterThanOrEqual(12);
    expect(metrics.nav).toBeGreaterThanOrEqual(14);
    expect(metrics.editorFooter).toBeGreaterThanOrEqual(12);
    expect(metrics.footer).toBeGreaterThanOrEqual(12);
    expect(metrics.toolbarBtnSize).toBeGreaterThanOrEqual(13);
    expect(metrics.toolbarBtnMinHeight).toBeGreaterThanOrEqual(36);
    expect(metrics.toolbarIconBtnMinHeight).toBeGreaterThanOrEqual(36);
    expect(metrics.sideToolSize).toBeGreaterThanOrEqual(13);
    expect(metrics.sidebarLabelSize).toBeGreaterThanOrEqual(12);
    expect(metrics.brandSmallSize).toBeGreaterThanOrEqual(12);
    expect(metrics.disabledOpacity).toBe('1');
    expect(
      contrastRatio(parseRgb(metrics.disabledColor), parseRgb(metrics.disabledBg)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(parseRgb(metrics.navColor), parseRgb(metrics.bodyBg)),
    ).toBeGreaterThanOrEqual(4.5);

    // Light theme contrast check (poll so 140ms color transition settles)
    await page.locator('#theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect
      .poll(async () => {
        const m = await page.evaluate(() => ({
          navColor: getComputedStyle(document.querySelector('.nav-link')).color,
          bodyBg: getComputedStyle(document.body).backgroundColor,
        }));
        return contrastRatio(parseRgb(m.navColor), parseRgb(m.bodyBg));
      })
      .toBeGreaterThanOrEqual(4.5);
    await expect
      .poll(async () => {
        const m = await page.evaluate(() => ({
          cardBg: getComputedStyle(document.querySelector('#tool-card-pdf'))
            .backgroundColor,
          cardFg: getComputedStyle(document.querySelector('#tool-card-pdf h3')).color,
        }));
        return contrastRatio(parseRgb(m.cardFg), parseRgb(m.cardBg));
      })
      .toBeGreaterThanOrEqual(4.5);
    await expect
      .poll(async () => {
        const m = await page.evaluate(() => {
          const el = document.getElementById('pdf-rotate-preview');
          return {
            color: getComputedStyle(el).color,
            bg: getComputedStyle(el).backgroundColor,
          };
        });
        return contrastRatio(parseRgb(m.color), parseRgb(m.bg));
      })
      .toBeGreaterThanOrEqual(4.5);
  });

  test('PDF sidebar hint toggles cleanly, interactive toolkit cards work, and dark/light responsive widths have zero overflow', async ({
    page,
  }) => {
    await page.goto('/');

    const pdfHint = page.locator('#pdf-sidebar-hint');
    await expect(pdfHint).toBeVisible();
    await expect(pdfHint).toHaveText('Open a PDF to use these tools');
    await expect(page.locator('#pdf-rotate-preview')).toBeDisabled();

    for (const theme of ['dark', 'light']) {
      if (theme === 'light') {
        await page.locator('#theme').click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      }
      for (const width of [1440, 1024, 768, 390, 360, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(overflow).toBe(false);
      }
      const mobileBrandSmall = await page.evaluate(() =>
        parseFloat(getComputedStyle(document.querySelector('.brand small')).fontSize),
      );
      expect(mobileBrandSmall).toBeGreaterThanOrEqual(12);
    }

    await page.locator('#theme').click();
    await page.setViewportSize({ width: 1440, height: 900 });

    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    doc.addPage([300, 400]).drawText('PDF HINT TEST', { x: 40, y: 200, size: 20, font });
    const pdfBytes = Buffer.from(await doc.save());
    await page.locator('#file-input').setInputFiles({
      name: 'hint-check.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'true',
    );
    await expect(pdfHint).toBeHidden();
    await expect(page.locator('#pdf-rotate-preview')).toBeEnabled();
    const visibleToolbarMetrics = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.toolbar-btn')).find(
        (el) => el.getBoundingClientRect().height > 0,
      );
      const iconBtn = Array.from(document.querySelectorAll('.toolbar-icon-btn')).find(
        (el) => el.getBoundingClientRect().height > 0,
      );
      return {
        btnHeight: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
        iconBtnHeight: iconBtn ? Math.round(iconBtn.getBoundingClientRect().height) : 0,
      };
    });
    expect(visibleToolbarMetrics.btnHeight).toBeGreaterThanOrEqual(36);
    expect(visibleToolbarMetrics.iconBtnHeight).toBeGreaterThanOrEqual(36);

    await page.locator('#tool-card-doc').click();
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-document-ready',
      'true',
    );

    await page.locator('#tool-card-ocr').click();
    await expect(page.locator('#ocr-workspace')).toBeVisible();
    await expect(page.locator('#file-info')).toHaveText('Local OCR & text extraction');
    await expect(page.locator('.workspace-body > .sidebar')).toBeHidden();
    await expect(page.locator('.editor > .toolbar')).toBeHidden();
  });
});
