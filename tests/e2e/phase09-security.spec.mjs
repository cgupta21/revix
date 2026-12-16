import { expect, test } from '@playwright/test';

test('production CSP and inert HTML import keep private imports local', async ({
  page,
  baseURL,
}) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  const response = await page.goto('/');
  const headers = response.headers();
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['content-security-policy']).toContain("form-action 'none'");
  expect(headers['content-security-policy']).toContain("worker-src 'self';");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');

  const html =
    '<p>Private review</p><figure data-asset-id="sample"><img data-asset-id="sample" src="/private-import-resource.png"></figure><p><a href="https://example.com/">Allowed link</a></p>';
  await page.locator('#file-input').setInputFiles({
    name: 'local-review.html',
    mimeType: 'text/html',
    buffer: Buffer.from(html),
  });
  const editor = page.locator('.revix-doc-prosemirror');
  await expect(editor).toContainText('Private review');
  await expect(editor.getByRole('link', { name: 'Allowed link' })).toHaveAttribute(
    'href',
    'https://example.com/',
  );
  await expect(editor.locator('img[src]')).toHaveCount(0);
  expect(
    requests.filter(
      (url) =>
        url.includes('private-import-resource') || url.includes('local-review.html'),
    ),
  ).toEqual([]);
  expect(requests.every((url) => new URL(url).origin === new URL(baseURL).origin)).toBe(
    true,
  );
});
