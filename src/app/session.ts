import { resolveNavigation } from '../../shared/equipment-query.js';
import { matchScenario } from '../../shared/scenarios.js';
import type { CameraView, EquipmentSummary, SceneCommand } from '../../shared/scene.js';
import type { Effect, ThreadState } from '../protocol/reducer.js';
import { initialState, reduceThread } from '../protocol/reducer.js';
import type {
  RunMessage,
  RunRequest,
  RunTransport,
} from '../protocol/run-input.js';
import type { EquipmentRecord, SceneController } from '../scene/types.js';

export interface SessionView {
  renderCandidates?(rows: readonly EquipmentSummary[], choose: (id: string) => void): void;
  render(state: ThreadState): void;
  renderEquipment(equipment: EquipmentSummary | null): void;
  setBusy(busy: boolean): void;
  setError(message: string | null): void;
}

export interface AgentConsoleSession {
  readonly state: ThreadState;
  start(): void;
  send(text: string, scenarioId?: string): Promise<void>;
  stop(): void;
  cancelAutoplay(): void;
  notifyUserSceneIntent(): void;
  setSelectedEquipment(id: string | null): void;
  dispose(): void;
}

interface SessionOptions {
  readonly transport: RunTransport;
  readonly scene: SceneController;
  readonly view: SessionView;
  readonly threadId: string;
  readonly timeoutMs?: number;
  readonly autoplay?: {
    readonly enabled: boolean;
    readonly delayMs: number;
  };
}

function objectArgs(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {};
}

function selectionIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function commandForTool(
  name: string,
  value: unknown,
): SceneCommand | undefined {
  const args = objectArgs(value);
  switch (name) {
    case 'find_equipment':
      return {
        type: 'find',
        ...(typeof args.query === 'string' ? { query: args.query } : {}),
        ...(typeof args.area === 'string' ? { area: args.area } : {}),
      };
    case 'select_equipment':
      return { type: 'select', selectionIds: selectionIds(args.selectionIds) };
    case 'focus_equipment':
      return {
        type: 'focus',
        selectionIds: typeof args.selectionId === 'string'
          ? [args.selectionId]
          : selectionIds(args.selectionIds),
      };
    case 'highlight_equipment':
      return {
        type: 'highlight',
        selectionIds: selectionIds(args.selectionIds),
        ...(typeof args.durationMs === 'number'
          ? { durationMs: args.durationMs }
          : {}),
      };
    case 'set_camera_view': {
      const view = args.view;
      if (view !== 'overview' && view !== 'area' && view !== 'equipment' && view !== 'top') {
        return undefined;
      }
      return { type: 'camera', view: view as CameraView };
    }
    case 'clear_scene_focus':
      return { type: 'clear' };
    default:
      return undefined;
  }
}

export function createSession(options: SessionOptions): AgentConsoleSession {
  const {
    transport,
    scene,
    view,
    threadId,
    autoplay,
  } = options;
  let state = initialState(threadId);
  let active: AbortController | null = null;
  let autoplayTimer: ReturnType<typeof setTimeout> | null = null;
  let autoplayBaseState: ThreadState | null = null;
  const initialSelection = scene.snapshot().selectedIds;
  let selectedEquipment = initialSelection.length === 1 ? initialSelection[0] : null;
  let disposed = false;
  let sequence = 0;
  let candidates: readonly EquipmentSummary[] = [];

  const publish = (next: ThreadState): void => {
    state = next;
    view.render(state);
    view.setError(state.error);
  };
  const local = (action: { type: string } & Record<string, unknown>): void => {
    publish(reduceThread(state, action).state);
  };
  const stopAutoplay = (): void => {
    if (autoplayTimer !== null) {
      clearTimeout(autoplayTimer);
      autoplayTimer = null;
    }
  };
  const describe = (record: EquipmentRecord): EquipmentSummary => {
    const metadata = record.metadata ?? {};
    return {
      selectionId: record.selectionId,
      name: record.name,
      tag: typeof metadata.equipmentTag === 'string'
        ? metadata.equipmentTag
        : undefined,
      stage: typeof metadata.processStage === 'string'
        ? metadata.processStage
        : undefined,
      area: typeof metadata.area === 'string' ? metadata.area : undefined,
    };
  };
  const equipmentSummary = (id: string | null): EquipmentSummary | null => {
    if (!id) return null;
    const record = scene.records().find(item => item.selectionId === id);
    if (!record) return null;
    const connections = record.metadata?.connections;
    return {
      ...describe(record),
      connectionCount: Array.isArray(connections) ? connections.length : 0,
    };
  };
  const clearCandidates = (): void => {
    if (!candidates.length) return;
    candidates = [];
    view.renderCandidates?.([], () => {});
  };
  const setSelectedEquipment = (id: string | null): void => {
    clearCandidates();
    const equipment = equipmentSummary(id);
    selectedEquipment = equipment?.selectionId ?? null;
    view.renderEquipment(equipment);
  };

  const showCandidates = (ids: readonly string[]): void => {
    const rows = ids.map(equipmentSummary).filter((row): row is EquipmentSummary => !!row);
    candidates = rows;
    view.renderCandidates?.(rows, id => {
      if (rows !== candidates || active || disposed) return;
      const row = rows.find(item => item.selectionId === id);
      if (!row?.tag || equipmentSummary(id)?.tag !== row.tag) return;
      void send(`定位 ${row.tag}`);
    });
  };

  async function processEffect(effect: Effect, signal: AbortSignal, tour: boolean): Promise<void> {
    if (effect.type !== 'execute-tool' || signal.aborted) return;
    const command = commandForTool(effect.name, effect.args);
    if (!command) throw new Error(`不支持的场景参数：${effect.name}`);
    const result = await scene.execute(command, signal, tour ? 'tour' : 'direct');
    if (signal.aborted) return;
    local({
      type: '@local/tool-result',
      toolCallId: effect.toolCallId,
      result,
      ...(result.ok ? {} : { error: result.message }),
    });
    if (!result.ok) throw new Error(result.message);
    if (command.type === 'find') {
      showCandidates(result.selectionIds);
    } else if (command.type === 'clear') {
      setSelectedEquipment(null);
    } else if (command.type === 'focus' || command.type === 'select') {
      setSelectedEquipment(result.selectionIds.length === 1 ? result.selectionIds[0] : null);
    }
  }

  // Transport completion and the last camera movement have independent lifetimes.
  const finish = (owner: AbortController, error?: string): void => {
    if (active !== owner) return;
    active = null;
    owner.abort();
    if (disposed) return;
    if (error) clearCandidates();
    local({ type: '@local/settled', error });
    view.setBusy(false);
  };

  const stop = (): void => {
    stopAutoplay();
    if (active) finish(active);
    if (autoplayBaseState) {
      publish(autoplayBaseState);
      autoplayBaseState = null;
    }
  };

  const buildRequest = (
    currentRun: string,
    catalog: readonly EquipmentSummary[],
    opening: boolean,
    scenarioId?: string,
  ): RunRequest => {
    const snapshot = scene.snapshot();
    const messages: RunMessage[] = state.items.flatMap((item) => (
      item.kind === 'text'
        ? [{ id: item.id, role: item.role, content: item.text }]
        : []
    ));
    const selected = selectedEquipment;
    return {
      threadId,
      runId: currentRun,
      messages,
      context: [
        ...(scenarioId ? [{ description: 'scenario id', value: scenarioId }] : []),
        ...(opening
          ? [{ description: 'presentation mode', value: 'guided-tour' }]
          : []),
        ...(selected
          ? [{ description: 'selected equipment', value: selected }]
          : []),
        {
          description: 'camera state',
          value: JSON.stringify(snapshot),
        },
        {
          description: 'equipment catalog',
          value: JSON.stringify(catalog),
        },
      ],
      state: { scene: snapshot },
    };
  };

  const run = async (text: string, opening: boolean, scenarioId?: string): Promise<void> => {
    const trimmed = text.trim();
    if (!trimmed || disposed) return;
    stop();
    clearCandidates();
    if (opening) autoplayBaseState = state;
    const owner = new AbortController();
    const { signal } = owner;
    active = owner;
    const currentRun = `run-${++sequence}`;
    const userId = `user-${currentRun}`;
    local({ type: '@local/user-message', id: userId, text: trimmed, runId: currentRun });
    view.setBusy(true);

    let queue = Promise.resolve();
    let finished = false;
    const fail = (error: unknown): void => {
      finish(owner, error instanceof Error ? error.message : String(error));
    };
    const timeout = setTimeout(() => fail('操作超时，请重试。'), options.timeoutMs ?? 60_000);
    const stopped = new Promise<void>(resolve => {
      signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
    });
    try {
      const catalog = scene.records().map(describe);
      const request = buildRequest(currentRun, catalog, opening, scenarioId);
      const scenario = matchScenario(trimmed);
      // A unique equipment name can include a tour keyword (e.g. 鼓风机 1).
      const tour = opening || !!scenarioId || (!!scenario && (
        scenario.prompt === trimmed || resolveNavigation(trimmed, catalog)?.kind !== 'focus'
      ));
      const stream = transport(request, {
        onEvent(event) {
          if (signal.aborted || finished) return;
          const action = event as { type: string } & Record<string, any>;
          if (action.type === 'RUN_FINISHED') finished = true;
          const reduction = reduceThread(state, action);
          publish(reduction.state);
          if (state.status === 'error') {
            fail(state.error);
            return;
          }
          for (const effect of reduction.effects) {
            queue = queue.then(() => processEffect(effect, signal, tour)).catch(fail);
          }
        },
        onError: fail,
      }, signal);
      await Promise.race([stream, stopped]);
      if (signal.aborted) return;
      if (!finished) throw new Error('会话意外中断，请重试。');
      await Promise.race([queue, stopped]);
      finish(owner);
    } catch (error) {
      fail(error);
    }
  };

  const send = (text: string, scenarioId?: string) => run(text, false, scenarioId);
  return {
    get state() { return state; },
    start() {
      if (!autoplay?.enabled || disposed || sequence || autoplayTimer) return;
      autoplayTimer = setTimeout(() => {
        autoplayTimer = null;
        void run('带我看一下整个污水处理厂', true);
      }, autoplay.delayMs);
    },
    send,
    stop,
    cancelAutoplay() {
      if (autoplayTimer || autoplayBaseState) stop();
    },
    notifyUserSceneIntent: stop,
    setSelectedEquipment,
    dispose() {
      disposed = true;
      stopAutoplay();
      if (active) finish(active);
    },
  };
}
