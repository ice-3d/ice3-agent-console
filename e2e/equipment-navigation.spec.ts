import { expect, test, type Page } from './fixtures.js';
import { readFileSync } from 'node:fs';
import { SCRIPTED_SCENARIOS } from '../shared/scenarios.js';

const bindings = JSON.parse(readFileSync(
  'public/assets/wastewater-plant/equipment.json', 'utf8',
)).bindings as {
  tag: string;
  selectionId: string;
  bounds: { min: number[]; max: number[] };
}[];

async function open(page: Page, local: boolean) {
  const address = local ? '8111/?demo=1' : '8110/?demo=0';
  await page.goto('http://127.0.0.1:' + address + '&autoplay=0');
  await expect(page.locator('[data-role="scene-status"]')).toHaveText('场景已就绪', { timeout: 60_000 });
}

async function send(page: Page, text: string, enter = true) {
  const input = page.locator('[data-role="composer-input"]');
  await input.fill(text);
  if (enter) await input.press('Enter');
  else await page.locator('[data-role="composer-submit"]').click();
}

async function ready(page: Page) {
  await expect(page.locator('[data-role="composer-submit"]')).toBeEnabled({ timeout: 25_000 });
  await expect(page.locator('[data-role="agent-state"]')).toHaveText('就绪');
  await expect(page.locator('.conversation-error')).toHaveCount(0);
}

for (const local of [true, false]) {
  const mode = local ? 'local' : 'server';
  test(mode + ' resolves every sample from the actual composer', async ({ page }) => {
    test.setTimeout(360_000);
    const requests: string[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/agui') {
        const selected = req.postDataJSON().context.find(
          (entry: { description: string }) => entry.description === 'selected equipment',
        );
        requests.push(selected?.value);
      }
    });
    await open(page, local);
    expect(bindings).toHaveLength(53);
    for (const [index, row] of bindings.entries()) {
      await test.step(row.tag, async () => {
        await send(page, '定位 ' + row.tag, index % 2 === 0);
        await ready(page);
        await expect(page.locator('.message--user')).toHaveCount(index + 1);
        await expect(page.locator('[data-role="equipment-card"]')).toBeVisible();
        await expect(page.locator('[data-role="selection-tag"]')).toHaveText(row.tag);
        const snapshot = await page.evaluate(() => window.__ICE3_AGENT_CONSOLE__!.snapshot());
        expect(snapshot.selectedIds).toEqual([row.selectionId]);
        expect(snapshot.view).toBe('equipment');
        if (row.tag === 'BLW-101-A') {
          expect(snapshot.cameraPosition[2]).toBeLessThan(snapshot.cameraTarget[2]);
        }
        row.bounds.min.forEach((min, axis) => {
          expect(snapshot.cameraTarget[axis]).toBeCloseTo((min + row.bounds.max[axis]) / 2, 3);
        });
        if (!local) expect(requests[index]).toBe(bindings[index - 1]?.selectionId);
      });
    }
    expect(requests).toHaveLength(local ? 0 : bindings.length);
    await expect(page.locator('canvas[data-layer="scene"]')).toHaveCount(1);
  });

  test(mode + ' preserves every tour, then accepts another message', async ({ page }) => {
    test.setTimeout(420_000);
    await open(page, local);
    const snapshot = () => page.evaluate(() => window.__ICE3_AGENT_CONSOLE__!.snapshot());
    const initial = await snapshot();
    for (const tour of SCRIPTED_SCENARIOS) {
      await test.step(tour.label, async () => {
        await page.getByRole('button', { name: tour.label, exact: true }).click();
        for (const step of tour.steps) {
          if (step.tool.name !== 'focus_equipment') continue;
          const tag = String(step.tool.args.selectionId).split('/').at(-1)!;
          await expect(page.locator('[data-role="selection-tag"]')).toHaveText(tag, { timeout: 15_000 });
          if (tag === 'BLW-101-A') {
            const pose = await snapshot();
            expect(pose.cameraPosition[2]).toBeGreaterThan(pose.cameraTarget[2]);
          }
        }
        await ready(page);
        const restored = await snapshot();
        expect(restored.view).toBe(initial.view);
        expect(restored.selectedIds).toEqual(initial.selectedIds);
        for (const key of ['cameraPosition', 'cameraTarget'] as const) {
          initial[key].forEach((value, axis) => {
            expect(restored[key][axis]).toBeCloseTo(value, 9);
          });
        }
        await expect(page.locator('[data-role="equipment-card"]')).toBeHidden();
      });
    }
    await send(page, '定位 RAS-WALL-101');
    await ready(page);
    await expect(page.locator('[data-role="selection-tag"]')).toHaveText('RAS-WALL-101');
  });
}

test('resolves candidates only on confirmation and cancels stale tours', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, true);
  const card = page.locator('[data-role="selection-tag"]');
  const options = page.locator('[data-role="equipment-option"]');
  const snapshot = () => page.evaluate(() => window.__ICE3_AGENT_CONSOLE__!.snapshot());
  await send(page, '定位 SC-101');
  await ready(page);
  const first = await snapshot();
  await send(page, '找二沉池');
  await ready(page);
  await expect(options).toHaveCount(6);
  expect(await snapshot()).toEqual(first);
  await send(page, '找第二条线的二沉池');
  await ready(page);
  await expect(options).toHaveText(['SC-201 · 二沉池', 'SC-202 · 二沉池', 'SC-203 · 二沉池']);
  await expect(card).toHaveText('SC-101');
  await options.nth(1).click();
  await ready(page);
  await expect(card).toHaveText('SC-202');
  const second = await snapshot();
  await send(page, '定位 SC-999');
  await ready(page);
  await expect(page.locator('.message--assistant').last()).toContainText('未找到');
  expect(await snapshot()).toEqual(second);
  await send(page, '刚才这台');
  await ready(page);
  await expect(card).toHaveText('SC-202');
  // Watch the first stop before starting playback. Separate visibility and
  // position queries can outlast the stop while the browser records a trace.
  const interrupt = page.evaluate(async () => {
    const tag = document.querySelector('[data-role="selection-tag"]')!;
    const stop = document.querySelector<HTMLButtonElement>('[data-role="composer-stop"]')!;
    const deadline = performance.now() + 15_000;
    while (tag.textContent !== 'SC-101') {
      if (performance.now() >= deadline) throw new Error('未到达 SC-101');
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const box = stop.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (stop.disabled || !stop.contains(document.elementFromPoint(x, y))) {
      throw new Error('停止按钮不可点击');
    }
    return { x, y };
  }).then(({ x, y }) => page.mouse.click(x, y));
  await Promise.all([
    interrupt,
    page.getByRole('button', { name: '二沉池', exact: true }).click(),
  ]);
  await ready(page);
  // Natural completion would have returned to overview and hidden the card.
  await expect(card).toBeVisible();
  expect((await snapshot()).view).toBe('equipment');
  await send(page, '定位 ＳＣ－２０１');
  await ready(page);
  await page.waitForTimeout(2000);
  await expect(card).toHaveText('SC-201');
  await page.getByRole('button', { name: '清除聚焦', exact: true }).click();
  await ready(page);
  await expect(page.locator('[data-role="equipment-card"]')).toBeHidden();
  await send(page, '刚才这台');
  await ready(page);
  await expect(page.locator('.message--assistant').last()).toContainText('请先');
});

test('recovers from a failed request and retries the original prompt', async ({ page }) => {
  test.setTimeout(100_000);
  await open(page, false);
  await page.route('**/agui', route => route.abort(), { times: 1 });
  await send(page, '定位 SC-201');
  await expect(page.getByRole('alert')).toContainText('不可用');
  await page.getByRole('button', { name: '重试' }).click();
  await ready(page);
  await expect(page.locator('[data-role="selection-tag"]')).toHaveText('SC-201');
});

test('keeps the mobile focus point and candidate choices visible', async ({ page }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, true);
  await send(page, '定位 SC-201');
  await ready(page);
  const card = await page.locator('.equipment-card').boundingBox();
  const panel = await page.locator('.conversation-panel').boundingBox();
  expect(card!.y).toBeGreaterThan(panel!.y / 2);
  expect(card!.y + card!.height).toBeLessThan(panel!.y);
  await send(page, '找二沉池');
  await ready(page);
  const options = page.locator('[data-role="equipment-option"]');
  await expect(options).toHaveCount(6);
  await expect(options.first()).toBeInViewport();
  await expect(options.last()).toBeInViewport();
  await options.last().click();
  await ready(page);
  await expect(page.locator('[data-role="selection-tag"]')).toHaveText('SC-203');
});

test('completes the opening tour and accepts the same prompt twice', async ({ page }) => {
  test.setTimeout(140_000);
  await page.goto('http://127.0.0.1:8111/?demo=1&autoplay=1');
  await expect(page.locator('[data-role="composer-stop"]')).toBeVisible({ timeout: 75_000 });
  await expect(page.locator('[data-role="composer-submit"]')).toBeEnabled({ timeout: 60_000 });
  await expect(page.locator('[data-role="equipment-card"]')).toBeHidden();
  for (const enter of [true, false]) {
    await send(page, '定位 SC-201', enter);
    await ready(page);
    await expect(page.locator('[data-role="selection-tag"]')).toHaveText('SC-201');
  }
  await expect(page.locator('.message--user')).toHaveText(['定位 SC-201', '定位 SC-201']);
});
