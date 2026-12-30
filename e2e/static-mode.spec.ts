import { expect, test } from './fixtures.js';

async function yellowPixelCount(page: import('@playwright/test').Page, tag: string) {
  return page.evaluate(async target => {
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const card = document.querySelector('[data-role="selection-tag"]');
    const deadline = performance.now() + 20_000;
    while (card?.textContent !== target) {
      if (performance.now() >= deadline) throw new Error(`未到达 ${target}`);
      await frame();
    }
    // Sample during the stop itself. A round trip to the test process can
    // otherwise consume the entire visible interval on a busy renderer.
    const end = performance.now() + 1_200;
    const canvas = document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2');
    const panel = document.querySelector('.conversation-panel');
    if (!canvas || !gl || !panel) {
      throw new Error('scene canvas or conversation panel is missing');
    }
    const width = canvas.width;
    const height = canvas.height;
    const visibleWidth = Math.max(
      0,
      Math.min(width, Math.round(panel.getBoundingClientRect().left)),
    );
    const pixels = new Uint8Array(visibleWidth * height * 4);
    let peak = 0;
    do {
      if (card?.textContent !== target || card.closest('[hidden]')) break;
      gl.readPixels(0, 0, visibleWidth, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let count = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < visibleWidth; x += 1) {
          const offset = (y * visibleWidth + x) * 4;
          const red = pixels[offset]!;
          const green = pixels[offset + 1]!;
          const blue = pixels[offset + 2]!;
          if (
            red > 180
            && green > 120
            && green < 245
            && blue < 90
            && red > green + 15
            && green > blue + 50
          ) {
            count += 1;
          }
        }
      }
      peak = Math.max(peak, count);
      if (peak > 500) break;
      await frame();
    } while (performance.now() < end);
    return peak;
  }, tag);
}

test('runs the static demo without an Agent server', async ({ page }) => {
  const backendRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(':8099')) {
      backendRequests.push(request.url());
    }
  });
  await page.goto('http://127.0.0.1:8111/?demo=1&autoplay=0');
  await expect(page.locator('[data-role="agent-mode"]'))
    .toHaveText('剧本模式');
  await expect(page.locator('[data-role="scene-status"]'))
    .toHaveText('场景已就绪', { timeout: 60_000 });
  await page.getByRole('button', { name: '二沉池', exact: true }).click();
  await expect(page.locator('[data-role="selection-tag"]'))
    .toHaveText('SC-101', { timeout: 10_000 });
  expect(backendRequests).toEqual([]);
});

test('runs a grouped system scenario in the static build', async ({ page }) => {
  const backendRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(':8099')) {
      backendRequests.push(request.url());
    }
  });
  await page.goto('http://127.0.0.1:8111/?demo=1&autoplay=0');
  await expect(page.locator('[data-role="scene-status"]'))
    .toHaveText('场景已就绪', { timeout: 60_000 });

  await page.getByRole('button', { name: '曝气系统', exact: true }).click();
  await expect(page.locator('[data-role="selection-tag"]'))
    .toHaveText('BLW-101', { timeout: 10_000 });
  await expect(page.locator('[data-role="selection-tag"]'))
    .toHaveText('BLW-101-A', { timeout: 10_000 });
  expect(backendRequests).toEqual([]);
});

test('keeps the selected equipment highlighted during scenario playback', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:8111/?demo=1&autoplay=0');
  await expect(page.locator('[data-role="scene-status"]'))
    .toHaveText('场景已就绪', { timeout: 60_000 });

  await page.getByRole('button', { name: 'AAO 生化段', exact: true }).click();
  const pixels = await yellowPixelCount(page, 'RWS-101');
  test.info().annotations.push({ type: 'RWS-101', description: `${pixels} yellow pixels` });
  expect(pixels).toBeGreaterThan(500);
});

test('returns to overview and hides the focus card after a complete scenario', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:8111/?demo=1&autoplay=0');
  await expect(page.locator('[data-role="scene-status"]'))
    .toHaveText('场景已就绪', { timeout: 60_000 });
  const initial = await page.evaluate(() => (
    window.__ICE3_AGENT_CONSOLE__!.snapshot()
  ));

  await page.getByRole('button', { name: '二沉池', exact: true }).click();
  // Wait and capture in the page. A separate assertion round trip can
  // outlast the final stop, especially while collecting a trace.
  const capture = (tag?: string) => page.evaluate(async target => {
    const scene = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]')!;
    const card = document.querySelector('[data-role="selection-tag"]')!;
    const deadline = performance.now() + 20_000;
    while (target && card.textContent !== target) {
      if (performance.now() >= deadline) throw new Error(`未到达 ${target}`);
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return {
      tag: card.textContent,
      snapshot: window.__ICE3_AGENT_CONSOLE__!.snapshot(),
      pixels: scene.toDataURL(),
    };
  }, tag);
  const focused = await capture('SC-103');
  expect(focused.tag).toBe('SC-103');
  expect(focused.snapshot.view).toBe('equipment');
  expect(focused.snapshot.selectedIds).toHaveLength(1);
  expect(focused.snapshot.selectedIds[0]).toMatch(/\/SC-103$/);
  await expect.poll(
    () => page.evaluate(() => {
      const snapshot = window.__ICE3_AGENT_CONSOLE__!.snapshot();
      return snapshot.view === 'overview'
        && snapshot.selectedIds.length === 0;
    }),
    { timeout: 20_000 },
  ).toBe(true);
  await page.waitForTimeout(500);

  expect(await page.evaluate(() => (
    window.__ICE3_AGENT_CONSOLE__!.selectedIds()
  ))).toEqual([]);
  const returned = await capture();
  expect(returned.snapshot).toEqual({
    ...initial,
    cameraPosition: initial.cameraPosition.map(value => expect.closeTo(value, 9)),
    cameraTarget: initial.cameraTarget.map(value => expect.closeTo(value, 9)),
  });
  expect(returned.pixels).not.toEqual(focused.pixels);
  await expect(page.locator('[data-role="equipment-card"]')).toBeHidden();
});
