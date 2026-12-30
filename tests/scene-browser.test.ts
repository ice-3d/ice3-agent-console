import { expect } from '#test-expect';
import { test } from 'node:test';
import { ICE3, ICEPerspectiveCamera } from 'ice3';
import { moveCamera } from '../src/scene/camera-controller.ts';
import { initializeSceneEngine, waitForSelectionFrame } from '../src/scene/browser.ts';

test('initializes the Console with the stable WebGL2 renderer', async () => {
  const stage = {} as HTMLElement;
  let receivedStage: HTMLElement | undefined;
  const fakeEngine = {
    async initAsync(value: HTMLElement) {
      receivedStage = value;
      await Promise.resolve();
      return fakeEngine;
    },
  } as unknown as ICE3;
  let received: Readonly<{ renderer: 'webgl2' }> | undefined;

  const result = await initializeSceneEngine(stage, (options) => {
    received = options;
    return fakeEngine;
  });

  expect(received).toEqual({ renderer: 'webgl2' });
  expect(receivedStage).toBe(stage);
  expect(result).toBe(fakeEngine);
});

test('confirms tour focus only after a frame draws the requested selection', async (context) => {
  const engine = new ICE3({ renderer: 'webgl2' });
  const reads = context.mock.method(engine, 'getSelection');
  const abort = new AbortController();
  let ready = false;
  const rendered = waitForSelectionFrame(engine, 'target', abort.signal).then(() => {
    ready = true;
  });
  engine.setSelection(['previous']).trigger('AFTER_RENDER');
  engine.setSelection([]).trigger('AFTER_RENDER');
  engine.setSelection(['target']);
  await Promise.resolve();
  expect(ready).toBe(false);

  engine.trigger('AFTER_RENDER');
  await rendered;
  expect(ready).toBe(true);
  const count = reads.mock.callCount();
  engine.trigger('AFTER_RENDER');
  expect(reads.mock.callCount()).toBe(count);
  engine.destroy();
});

test('aborting a pending tour frame removes the render listener', async (context) => {
  const engine = new ICE3({ renderer: 'webgl2' });
  const abort = new AbortController();
  const rendered = waitForSelectionFrame(engine, 'target', abort.signal);
  abort.abort();
  await expect(rendered).rejects.toThrow();

  const reads = context.mock.method(engine, 'getSelection');
  engine.trigger('AFTER_RENDER');
  expect(reads.mock.callCount()).toBe(0);
  engine.destroy();
});

test('settles an overview already in place without scheduling an animation', async () => {
  const pose = { position: [15, 20, 30], target: [1, 2, 3] } as const;
  const camera = new ICEPerspectiveCamera({
    id: 'overview', fov: 45, near: 0.1, far: 1000, ...pose,
  });
  let renders = 0;
  await moveCamera(camera, pose, 420, new AbortController().signal, () => {
    renders += 1;
  });
  expect(renders).toBe(1);
  expect(camera.getPosition().toArray()).toEqual(pose.position);
  expect(camera.getTarget().toArray()).toEqual(pose.target);
});
