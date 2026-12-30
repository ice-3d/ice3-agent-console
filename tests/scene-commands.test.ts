import { expect } from '#test-expect';
import { test } from 'node:test';
import { SceneCommandExecutor } from '../src/scene/controller.js';
import type {
  CameraView,
  EquipmentRecord,
  SceneSnapshot,
} from '../src/scene/types.js';

class FakeScene {
  readonly items: readonly EquipmentRecord[] = [{
    selectionId: 'ice3-virtual-wwtp/equipment/SC-101',
    name: '二沉池 A',
    metadata: {
      equipmentTag: 'SC-101',
      processStage: 'secondary',
      area: 'SecondaryTreatmentArea',
    },
    bounds: { min: [-7, 0, -7], max: [7, 5, 7] },
  }];
  selection: readonly string[] = [];
  cameraMoves = 0;
  view: CameraView = 'overview';

  records(): readonly EquipmentRecord[] {
    return this.items;
  }

  setSelection(ids: readonly string[]): void {
    this.selection = ids;
  }

  async focus(): Promise<void> {
    this.cameraMoves += 1;
    this.view = 'equipment';
  }

  async setView(view: CameraView): Promise<void> {
    this.cameraMoves += 1;
    this.view = view;
  }

  snapshot(): SceneSnapshot {
    return {
      selectedIds: this.selection,
      view: this.view,
      cameraPosition: [0, 10, 20],
      cameraTarget: [0, 0, 0],
    };
  }
}

test('does not mutate the scene for an unknown equipment ID', async () => {
  const scene = new FakeScene();
  const executor = new SceneCommandExecutor(scene);
  const result = await executor.execute({
    type: 'focus',
    selectionIds: ['missing'],
  });
  expect(result.ok).toBe(false);
  expect(scene.selection).toEqual([]);
  expect(scene.cameraMoves).toBe(0);
});

test('focuses and clears a known device', async () => {
  const scene = new FakeScene();
  const executor = new SceneCommandExecutor(scene);
  const focused = await executor.execute({
    type: 'focus',
    selectionIds: ['ice3-virtual-wwtp/equipment/SC-101'],
  });
  expect(focused.ok).toBe(true);
  expect(scene.selection).toEqual(['ice3-virtual-wwtp/equipment/SC-101']);
  expect(scene.cameraMoves).toBe(1);
  const cleared = await executor.execute({ type: 'clear' });
  expect(cleared.ok).toBe(true);
  expect(scene.selection).toEqual([]);
  expect(scene.view).toBe('overview');
});

test('rejects partially valid and cancelled focus without committing a selection', async () => {
  const scene = new FakeScene();
  const executor = new SceneCommandExecutor(scene);
  const id = scene.records()[0].selectionId;
  expect((await executor.execute({ type: 'focus', selectionIds: [id, 'missing'] })).ok).toBe(false);
  expect(scene.selection).toEqual([]);
  const abort = new AbortController();
  scene.focus = async () => { abort.abort(); };
  const result = await executor.execute({ type: 'focus', selectionIds: [id] }, abort.signal);
  expect(result.ok).toBe(false);
  expect(scene.selection).toEqual([]);
});

test('tour previews before camera movement and only confirms on arrival', async () => {
  for (const cancel of [true, false]) {
    const events: string[] = [];
    const scene = Object.assign(new FakeScene(), {
      previewSelection(ids: readonly string[]) {
        events.push('preview ' + ids[0]);
        return () => events.push('release');
      },
    });
    const abort = new AbortController();
    scene.focus = async () => {
      events.push('move');
      expect(scene.selection).toEqual([]);
      if (cancel) abort.abort();
    };
    const id = scene.records()[0].selectionId;
    const result = await new SceneCommandExecutor(scene).execute({
      type: 'focus', selectionIds: [id],
    }, abort.signal, 'tour');
    expect(events).toEqual(['preview ' + id, 'move', 'release']);
    expect(result.ok).toBe(!cancel);
    expect(scene.selection).toEqual(cancel ? [] : [id]);
  }
});
