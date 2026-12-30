import { EventType } from '@ag-ui/core';
import { expect } from '#test-expect';
import { test } from 'node:test';
import {
  createSession,
  type SessionView,
} from '../src/app/session.js';
import type { RunTransport } from '../src/protocol/run-input.js';
import type {
  EquipmentRecord,
  SceneController,
} from '../src/scene/types.js';

class FakeScene implements SceneController {
  readonly commands: unknown[] = [];
  readonly recordsValue: readonly EquipmentRecord[] = [{
    selectionId: 'ice3-virtual-wwtp/equipment/SC-101',
    name: '二沉池 A',
    metadata: { equipmentTag: 'SC-101' },
    bounds: { min: [-7, 0, -7], max: [7, 5, 7] },
  }];

  records(): readonly EquipmentRecord[] {
    return this.recordsValue;
  }

  setSelection(): void {}

  async focus(): Promise<void> {}

  async setView(): Promise<void> {}

  snapshot() {
    return {
      selectedIds: [],
      view: 'overview' as const,
      cameraPosition: [0, 10, 20] as const,
      cameraTarget: [0, 0, 0] as const,
    };
  }

  async execute(command: unknown) {
    this.commands.push(command);
    const type = (command as { readonly type?: string }).type;
    return {
      ok: true,
      selectionIds: type === 'clear'
        ? []
        : ['ice3-virtual-wwtp/equipment/SC-101'],
      message: type === 'clear' ? '已返回全厂视角' : '已定位二沉池 A',
    };
  }

  onSelection(): () => void {
    return () => {};
  }

  onUserCameraIntent(): () => void {
    return () => {};
  }

  async whenReady(): Promise<void> {}

  dispose(): void {}
}

class FakeView implements SessionView {
  readonly busyStates: boolean[] = [];
  readonly equipment: Array<unknown> = [];

  render(): void {}

  renderEquipment(equipment: unknown): void {
    this.equipment.push(equipment);
  }

  setBusy(busy: boolean): void {
    this.busyStates.push(busy);
  }

  setError(): void {}
}

function scriptedTransport(
  capture?: (request: Parameters<RunTransport>[0]) => void,
): RunTransport {
  return async (request, handlers) => {
    capture?.(request);
    handlers.onEvent({
      type: EventType.RUN_STARTED,
      threadId: 'thread-1',
      runId: 'run-1',
    });
    handlers.onEvent({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'tool-1',
      toolCallName: 'focus_equipment',
    });
    handlers.onEvent({
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: 'tool-1',
      delta: '{"selectionId":"ice3-virtual-wwtp/equipment/SC-101"}',
    });
    handlers.onEvent({
      type: EventType.TOOL_CALL_END,
      toolCallId: 'tool-1',
    });
    handlers.onEvent({
      type: EventType.RUN_FINISHED,
      threadId: 'thread-1',
      runId: 'run-1',
    });
    handlers.onDone?.();
  };
}

test('routes a complete scene tool call to the controller', async () => {
  const scene = new FakeScene();
  const session = createSession({
    transport: scriptedTransport(),
    scene,
    view: new FakeView(),
    threadId: 'thread-1',
  });

  await session.send('定位二沉池');

  expect(scene.commands).toEqual([{
    type: 'focus',
    selectionIds: ['ice3-virtual-wwtp/equipment/SC-101'],
  }]);
  expect(session.state.status).toBe('idle');
});

test('clears the equipment card after returning to overview', async () => {
  const view = new FakeView();
  const session = createSession({
    transport: async (_request, handlers) => {
      handlers.onEvent({
        type: EventType.RUN_STARTED,
        threadId: 'thread-1',
        runId: 'run-1',
      });
      handlers.onEvent({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'tool-1',
        toolCallName: 'clear_scene_focus',
      });
      handlers.onEvent({
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'tool-1',
        delta: '{}',
      });
      handlers.onEvent({
        type: EventType.TOOL_CALL_END,
        toolCallId: 'tool-1',
      });
      handlers.onEvent({
        type: EventType.RUN_FINISHED,
        threadId: 'thread-1',
        runId: 'run-1',
      });
      handlers.onDone?.();
    },
    scene: new FakeScene(),
    view,
    threadId: 'thread-1',
  });

  await session.send('回到全厂');

  expect(view.equipment.at(-1)).toBeNull();
});

test('manual scene intent cancels pending autoplay', async () => {
  let calls = 0;
  const transport: RunTransport = async (_request, handlers) => {
    calls += 1;
    handlers.onDone?.();
  };
  const session = createSession({
    transport,
    scene: new FakeScene(),
    view: new FakeView(),
    threadId: 'thread-1',
    autoplay: { enabled: true, delayMs: 40 },
  });
  session.start();
  session.notifyUserSceneIntent();
  await new Promise((resolve) => setTimeout(resolve, 70));
  expect(calls).toBe(0);
});

test('marks an autoplay request as a guided tour', async () => {
  let started!: () => void;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let captured: Parameters<RunTransport>[0] | undefined;
  const transport: RunTransport = async (request, handlers) => {
    captured = request;
    handlers.onEvent({
      type: EventType.RUN_STARTED,
      threadId: 'thread-1',
      runId: 'run-1',
    });
    handlers.onEvent({
      type: EventType.RUN_FINISHED,
      threadId: 'thread-1',
      runId: 'run-1',
    });
    handlers.onDone?.();
    started();
  };
  const session = createSession({
    transport,
    scene: new FakeScene(),
    view: new FakeView(),
    threadId: 'thread-1',
    autoplay: { enabled: true, delayMs: 0 },
  });

  session.start();
  await requestStarted;

  expect(captured?.context).toContainEqual({
    description: 'presentation mode',
    value: 'guided-tour',
  });
});

test('manual scene intent cancels an active autoplay run', async () => {
  let started!: () => void;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let signal: AbortSignal | undefined;
  const transport: RunTransport = async (_request, handlers, nextSignal) => {
    signal = nextSignal;
    handlers.onEvent({
      type: EventType.RUN_STARTED,
      threadId: 'thread-1',
      runId: 'run-1',
    });
    handlers.onEvent({
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'assistant-1',
      role: 'assistant',
    });
    handlers.onEvent({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'assistant-1',
      delta: '正在切换视角。',
    });
    started();
    await new Promise<void>((resolve) => {
      nextSignal?.addEventListener('abort', () => resolve(), { once: true });
    });
  };
  const session = createSession({
    transport,
    scene: new FakeScene(),
    view: new FakeView(),
    threadId: 'thread-1',
    autoplay: { enabled: true, delayMs: 0 },
  });

  session.start();
  await requestStarted;
  expect(session.state.items.length).toBeGreaterThan(0);

  session.notifyUserSceneIntent();

  expect(signal?.aborted).toBe(true);
  expect(session.state.items).toEqual([]);
  expect(session.state.status).toBe('idle');
  expect(session.state.runId).toBeNull();
});

test('a replacement run keeps ownership of the busy state', async () => {
  let autoplayStarted!: () => void;
  const autoplayRequestStarted = new Promise<void>((resolve) => {
    autoplayStarted = resolve;
  });
  let manualStarted!: () => void;
  const manualRequestStarted = new Promise<void>((resolve) => {
    manualStarted = resolve;
  });
  let finishManual!: () => void;
  const view = new FakeView();
  const transport: RunTransport = async (request, handlers, signal) => {
    const isAutoplay = request.messages.some(
      (message) => message.content === '带我看一下整个污水处理厂',
    );
    if (isAutoplay) {
      handlers.onEvent({
        type: EventType.RUN_STARTED,
        threadId: 'thread-1',
        runId: 'autoplay-run',
      });
      autoplayStarted();
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return;
    }
    manualStarted();
    await new Promise<void>((resolve) => {
      finishManual = resolve;
    });
  };
  const session = createSession({
    transport,
    scene: new FakeScene(),
    view,
    threadId: 'thread-1',
    autoplay: { enabled: true, delayMs: 0 },
  });

  session.start();
  await autoplayRequestStarted;
  const replacement = session.send('定位二沉池');
  await manualRequestStarted;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(view.busyStates.at(-1)).toBe(true);

  finishManual();
  await replacement;
  expect(view.busyStates.at(-1)).toBe(false);
});

test('sends the complete equipment catalog to the Agent', async () => {
  let captured: Parameters<RunTransport>[0] | undefined;
  const session = createSession({
    transport: scriptedTransport((request) => {
      captured = request;
    }),
    scene: new FakeScene(),
    view: new FakeView(),
    threadId: 'thread-1',
  });
  await session.send('找一台二沉池');
  const catalog = captured?.context?.find(
    (entry) => entry.description === 'equipment catalog',
  );
  expect(catalog).toBeDefined();
  expect(catalog?.value).toContain('SC-101');
  expect(catalog?.value).toContain('二沉池 A');
});

test('waits for pending scene commands after onDone and releases exactly once', async () => {
  const scene = new FakeScene();
  const view = new FakeView();
  const gate = deferred();
  const execute = scene.execute.bind(scene);
  scene.execute = async c => { await gate.promise; return execute(c); };
  const session = createSession({ scene, view, threadId: 't', transport: scriptedTransport() });
  const pending = session.send('定位 SC-101');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(session.state.status).toBe('running');
  expect(view.busyStates).toEqual([true]);
  gate.resolve();
  await pending;
  expect(session.state.status).toBe('idle');
  expect(session.state.runId).toBeNull();
  expect(view.busyStates).toEqual([true, false]);
});

test('a cancelled scene result cannot restore an old equipment card', async () => {
  const scene = new FakeScene();
  const view = new FakeView();
  const gate = deferred();
  const started = deferred();
  const execute = scene.execute.bind(scene);
  scene.execute = async c => { started.resolve(); await gate.promise; return execute(c); };
  const session = createSession({ scene, view, threadId: 't', transport: scriptedTransport() });
  const pending = session.send('定位 SC-101');
  await started.promise;
  session.notifyUserSceneIntent();
  session.setSelectedEquipment(null);
  gate.resolve();
  await pending;
  expect(view.equipment.at(-1)).toBeNull();
  expect(view.busyStates.at(-1)).toBe(false);
});

test('find only lists candidates and leaves the next request selection empty', async () => {
  const scene = new FakeScene();
  const view = new FakeView();
  let selection: string | undefined;
  const session = createSession({
    scene, view, threadId: 't',
    transport: async (r, h) => {
      selection = r.context?.find(c => c.description === 'selected equipment')?.value;
      h.onEvent({ type: 'RUN_STARTED', runId: r.runId });
      h.onEvent({ type: 'TOOL_CALL_START', toolCallName: 'find_equipment', toolCallId: r.runId });
      h.onEvent({ type: 'TOOL_CALL_ARGS', delta: '{"query":"二沉池"}', toolCallId: r.runId });
      h.onEvent({ type: 'TOOL_CALL_END', toolCallId: r.runId });
      h.onEvent({ type: 'RUN_FINISHED', runId: r.runId });
      h.onDone?.();
    },
  });
  await session.send('找二沉池');
  await session.send('这个设备');
  expect(selection).toBeUndefined();
  expect(view.equipment).toEqual([]);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('transport failures, partial streams and timeouts all allow retry', async () => {
  const view = new FakeView();
  let attempt = 0;
  const session = createSession({
    scene: new FakeScene(), view, threadId: 't', timeoutMs: 30,
    transport: async (request, handlers, signal) => {
      switch (++attempt) {
        case 1: handlers.onError?.(new Error('offline')); return;
        case 2: handlers.onEvent({ type: 'RUN_STARTED', runId: request.runId }); return;
        case 3: await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve())); return;
        case 4: throw new Error('unexpected');
        case 5: handlers.onEvent({ type: 'RUN_ERROR', message: 'rejected' }); return;
        default: await scriptedTransport()(request, handlers, signal);
      }
    },
  });
  for (const expected of ['offline', '中断', '超时', 'unexpected', 'rejected']) {
    await session.send('定位 SC-101');
    expect(session.state.error).toContain(expected);
    expect(session.state.runId).toBeNull();
    expect(view.busyStates.at(-1)).toBe(false);
  }
  await session.send('定位 SC-101');
  expect(session.state.error).toBeNull();
  expect(session.state.status).toBe('idle');
  expect(view.busyStates).toEqual(Array(6).fill([true, false]).flat());
});

test('a new run owns the card even if the previous scene action finishes last', async () => {
  const scene = new FakeScene();
  const started = deferred();
  const release = deferred();
  const execute = scene.execute.bind(scene);
  let call = 0;
  scene.execute = async command => {
    if (++call === 1) {
      started.resolve();
      await release.promise;
    }
    return execute(command);
  };
  const view = new FakeView();
  const session = createSession({
    scene, view, threadId: 't',
    transport: async (req, h, signal) => {
      if (req.runId === 'run-1') return scriptedTransport()(req, h, signal);
      h.onEvent({ type: 'RUN_STARTED', runId: req.runId });
      h.onEvent({ type: 'TOOL_CALL_START', toolCallId: 'clear', toolCallName: 'clear_scene_focus' });
      h.onEvent({ type: 'TOOL_CALL_END', toolCallId: 'clear' });
      h.onEvent({ type: 'RUN_FINISHED' });
    },
  });
  const first = session.send('定位 SC-101');
  await started.promise;
  await session.send('清除聚焦');
  release.resolve();
  await first;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(view.equipment).toEqual([null]);
  expect(view.busyStates).toEqual([true, false, true, false]);
});

test('runs scene effects in order and ignores callbacks after stop', async () => {
  const scene = new FakeScene();
  const view = new FakeView();
  const release = deferred();
  const started = deferred();
  let count = 0;
  const execute = scene.execute.bind(scene);
  scene.execute = async command => {
    count++;
    started.resolve();
    await release.promise;
    return execute(command);
  };
  const session = createSession({
    scene, view, threadId: 't',
    transport: async (request, h) => {
      h.onEvent({ type: 'RUN_STARTED', runId: request.runId });
      for (const id of ['a', 'b']) {
        h.onEvent({ type: 'TOOL_CALL_START', toolCallId: id, toolCallName: 'clear_scene_focus' });
        h.onEvent({ type: 'TOOL_CALL_END', toolCallId: id });
      }
      h.onEvent({ type: 'RUN_FINISHED' });
      h.onDone?.();
    },
  });
  const pending = session.send('清除');
  await started.promise;
  expect(count).toBe(1);
  session.stop();
  release.resolve();
  await pending;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(count).toBe(1);
  expect(view.equipment).toEqual([]);
  expect(session.state.status).toBe('idle');
});

test('preparing a scene request can fail without keeping the session busy', async () => {
  const scene = new FakeScene();
  const view = new FakeView();
  const session = createSession({ scene, view, threadId: 't', transport: scriptedTransport() });
  scene.records = () => { throw new Error('catalog unavailable'); };
  await session.send('定位 SC-101');
  expect(session.state.error).toBe('catalog unavailable');
  expect(session.state.runId).toBeNull();
  expect(view.busyStates).toEqual([true, false]);
});

test('ignores a candidate from an old search after a manual selection', async () => {
  const view = new FakeView();
  const scene = new FakeScene();
  let choose!: (id: string) => void;
  const session = createSession({
    scene, view: Object.assign(view, {
      renderCandidates(rows: readonly unknown[], callback: (id: string) => void) {
        if (rows.length) choose = callback;
      },
    }), threadId: 't',
    transport: async (req, h) => {
      h.onEvent({ type: 'RUN_STARTED', runId: req.runId });
      h.onEvent({ type: 'TOOL_CALL_START', toolCallId: 'search', toolCallName: 'find_equipment' });
      h.onEvent({ type: 'TOOL_CALL_END', toolCallId: 'search' });
      h.onEvent({ type: 'RUN_FINISHED' });
    },
  });
  await session.send('找二沉池');
  session.setSelectedEquipment(null);
  choose(scene.records()[0].selectionId);
  expect(view.busyStates).toEqual([true, false]);
});

test('an equipment name containing a tour keyword still uses direct framing', async () => {
  const scene = new FakeScene();
  const modes: unknown[] = [];
  const execute = scene.execute.bind(scene);
  scene.execute = async (command, _signal?: AbortSignal, framing?: string) => {
    modes.push(framing);
    return execute(command);
  };
  for (const prompt of ['定位 二沉池 A', '带我看二沉池', '二沉池工艺巡览']) {
    const session = createSession({
      scene, view: new FakeView(), threadId: 't', transport: scriptedTransport(),
    });
    await session.send(prompt);
    session.dispose();
  }
  expect(modes).toEqual(['direct', 'tour', 'tour']);
});
