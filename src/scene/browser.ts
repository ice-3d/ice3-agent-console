import {
  ICE3,
  ICEOrbitController,
  ICETilesetLoader,
  type ICEGeometryBounds,
  type ICETilesetHandle,
} from 'ice3';
import type {
  CameraView,
  SceneCommand,
  SceneCommandResult,
  SceneSnapshot,
} from '../../shared/scene.js';
import { DEMO_ASSET } from '../../shared/demo-asset.js';
import { resolveDemoAssetUrl } from './asset-url.js';
import { moveCamera } from './camera-controller.js';
import { SceneCommandExecutor } from './controller.js';
import type {
  EquipmentRecord,
  ICEGeometryBoundsLike,
  SceneController,
} from './types.js';
import {
  frameBounds,
  frameEquipment,
  type FramedCameraPose,
  type FocusFramingOptions,
  type ScreenRect,
} from './focus-framing.js';
import {
  blinkSelection,
  type SelectionBlinkHandle,
} from './selection-blink.js';
import { applyUserSelection } from './user-selection.js';
import { ICEViewOffsetCamera } from './view-offset-camera.js';

interface BrowserSceneOptions {
  readonly stage: HTMLElement;
  readonly assetBaseUri?: string;
  readonly visibleViewport?: () => ScreenRect;
  readonly onSelection?: (ids: readonly string[]) => void;
  readonly onUserCameraIntent?: () => void;
}

type SceneEngineFactory = (
  options: Readonly<{ renderer: 'webgl2' }>,
) => ICE3;

export async function initializeSceneEngine(
  stage: HTMLElement,
  createEngine: SceneEngineFactory = (options) => new ICE3(options),
): Promise<ICE3> {
  return createEngine({ renderer: 'webgl2' }).initAsync(stage);
}

// Camera movement queues a render. A slow frame can still show the previous
// station or the dark half of a blink when the camera first reaches its pose.
export function waitForSelectionFrame(
  engine: ICE3,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      engine.off('AFTER_RENDER', onFrame);
      signal.removeEventListener('abort', cancel);
    };
    const onFrame = () => {
      if (!engine.getSelection().includes(id)) return;
      cleanup();
      resolve();
    };
    const cancel = () => {
      cleanup();
      reject(signal.reason);
    };
    engine.on('AFTER_RENDER', onFrame);
    signal.addEventListener('abort', cancel, { once: true });
    engine.requestRender('agent-selected-frame');
  });
}

interface EquipmentManifest {
  readonly assetId: string;
  readonly displayExposure: number;
  readonly materialSlots: readonly {
    readonly id: string;
    readonly color: string;
    readonly role: string;
  }[];
  readonly bindings: readonly {
    readonly selectionId: string;
    readonly tag: string;
    readonly name: string;
    readonly stage: string;
    readonly area: string;
    readonly connections: readonly string[];
    readonly bounds: ICEGeometryBoundsLike;
    readonly slot: string;
  }[];
}

function center(bounds: ICEGeometryBoundsLike): readonly [number, number, number] {
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
}

function radius(bounds: ICEGeometryBoundsLike): number {
  return Math.max(
    1,
    Math.hypot(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2],
    ) / 2,
  );
}

export async function createSceneController(
  options: BrowserSceneOptions,
): Promise<SceneController> {
  const assetBaseUri = options.assetBaseUri ?? document.baseURI;
  const manifestResponse = await fetch(resolveDemoAssetUrl(
    assetBaseUri,
    DEMO_ASSET.manifestPath,
  ));
  if (!manifestResponse.ok) {
    throw new Error(
      `ICE3_EQUIPMENT_MANIFEST_INVALID: HTTP ${manifestResponse.status}`,
    );
  }
  const manifest = await manifestResponse.json() as EquipmentManifest;
  const catalogRecords = Object.freeze(
    manifest.bindings.map((record) => Object.freeze({
      selectionId: record.selectionId,
      name: record.name,
      bounds: record.bounds,
      metadata: Object.freeze({
        equipmentTag: record.tag,
        processStage: record.stage,
        area: record.area,
        connections: record.connections,
        materialSlot: record.slot,
      }),
    })),
  );
  const selectableIds = new Set(
    catalogRecords.map(({ selectionId }) => selectionId),
  );

  const engine = await initializeSceneEngine(options.stage);
  engine.setBackgroundColor('#000000');
  const camera = new ICEViewOffsetCamera({
    id: 'agent-console-camera',
    fov: 45,
    near: 0.1,
    far: 1000,
    position: [1, 1, 1],
    target: [0, 0, 0],
  });
  // 该演示瓦片集很小（2 级 LOD / 6 块内容）。默认 maxCommitsPerFrame=1 会让
  // 粗模（抽稀后的大三角面）逐块被细模替换，肉眼表现为"旋转停下后，很多区域
  // 像低分辨率/三角形马赛克一样一片片闪入"。这里一次性并发拉取、每帧提交全部
  // 可见瓦片，把粗→细的切换压缩到一帧内完成；同时收紧屏幕空间误差阈值，让
  // 细模优先、粗模不在视野里长时间停留。
  const loader = new ICETilesetLoader(engine, {
    camera,
    maxConcurrentTiles: 6,
    maxCommitsPerFrame: 6,
    maxScreenSpaceErrorPixels: 1,
    lodSettleDelayMs: 120,
    maxResidentTiles: 128,
    prefetchMarginRatio: 0.6,
  });
  const handle: ICETilesetHandle = await loader.open(
    resolveDemoAssetUrl(assetBaseUri, DEMO_ASSET.tilesetPath),
  );
  engine.setScene(handle.scene).setCamera(camera).start();

  const overviewCenter = center(handle.bounds);
  const overviewRadius = radius(handle.bounds);
  const framingForCurrentLayout = (): FocusFramingOptions => {
    const viewport = {
      width: Math.max(1, options.stage.clientWidth),
      height: Math.max(1, options.stage.clientHeight),
    };
    return {
      viewport,
      visible: options.visibleViewport?.() ?? {
        x: 0,
        y: 0,
        ...viewport,
      },
      fovDegrees: camera.fov,
    };
  };
  const overview: FramedCameraPose = frameBounds(handle.bounds, {
    ...framingForCurrentLayout(),
    fillRatio: 0.78,
  });
  const overviewOrbitDistance = Math.hypot(
    overview.position[0] - overview.target[0],
    overview.position[1] - overview.target[1],
    overview.position[2] - overview.target[2],
  );
  const orbitOptions = Object.freeze({
    maxDistance: overviewOrbitDistance,
    minDistance: Math.max(0.35, overviewOrbitDistance * 0.0005),
    rotationRadiansPerPixel: 0.0032,
    zoomFractionPerPixel: 0.0012,
    dragThresholdPixels: 4,
  });
  camera.setDynamicClipPlanes({
    minNear: 0.02,
    maxNear: Math.max(1, Math.min(overviewRadius / 150, 4)),
    nearRatio: 0.02,
    far: Math.max(camera.far, overviewRadius * 8),
  });
  camera.setProjectionOffset(overview.projectionOffset);
  camera.setPosition(overview.position).setTarget(overview.target);
  let orbit = new ICEOrbitController(engine, camera, orbitOptions).start();

  let motion: AbortController | null = null;
  let selectionBlink: SelectionBlinkHandle | null = null;
  let logicalSelection: readonly string[] = [];
  let programmaticSelectionDepth = 0;
  let view: CameraView = 'overview';
  const selectionListeners = new Set<(ids: readonly string[]) => void>();
  const intentListeners = new Set<() => void>();
  let disposed = false;

  const animate = async (
    destination: FramedCameraPose,
    signal?: AbortSignal,
    previewId?: string,
  ): Promise<void> => {
    motion?.abort();
    const controller = new AbortController();
    motion = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    camera.setProjectionOffset(destination.projectionOffset);
    try {
      await moveCamera(
        camera,
        destination,
        420,
        controller.signal,
        () => engine.requestRender('agent-camera-motion'),
      );
      if (previewId) await waitForSelectionFrame(engine, previewId, controller.signal);
      controller.signal.throwIfAborted();
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (motion === controller) motion = null;
    }
    orbit.dispose();
    orbit = new ICEOrbitController(engine, camera, orbitOptions).start();
  };

  const boundsForArea = (area: string): ICEGeometryBounds | undefined => {
    const items = catalogRecords.filter((item) => item.metadata?.area === area);
    if (items.length === 0) return undefined;
    return {
      min: [0, 1, 2].map((axis) => (
        Math.min(...items.map((item) => item.bounds.min[axis]!))
      )) as [number, number, number],
      max: [0, 1, 2].map((axis) => (
        Math.max(...items.map((item) => item.bounds.max[axis]!))
      )) as [number, number, number],
    };
  };

  const setView = async (next: CameraView, signal?: AbortSignal): Promise<void> => {
    if (next === 'overview') {
      await animate(overview, signal);
    } else if (next === 'top') {
      const projection = frameBounds(handle.bounds, {
        ...framingForCurrentLayout(),
        fillRatio: 0.78,
      });
      await animate({
        target: overviewCenter,
        position: [
          overviewCenter[0],
          overviewCenter[1] + overviewRadius * 1.8,
          overviewCenter[2] + 0.01,
        ],
        projectionOffset: projection.projectionOffset,
      }, signal);
    }
    view = next;
  };

  const applyProgrammaticSelection = (ids: readonly string[]): void => {
    programmaticSelectionDepth += 1;
    try {
      engine.setSelection(ids);
    } finally {
      programmaticSelectionDepth -= 1;
    }
  };
  let preview: readonly string[] | null = null;
  const stopSelectionBlink = (restore = true): void => {
    preview = null;
    if (!selectionBlink) return;
    selectionBlink.cancel(false);
    selectionBlink = null;
    if (restore) applyProgrammaticSelection(logicalSelection);
  };
  const startSelectionBlink = (ids: readonly string[]): void => {
    stopSelectionBlink(false);
    applyProgrammaticSelection(ids);
    selectionBlink = ids.length === 0
      ? null
      : blinkSelection(ids, {
          apply: applyProgrammaticSelection,
          reducedMotion: window.matchMedia?.(
            '(prefers-reduced-motion: reduce)',
          ).matches ?? false,
        });
  };

  const port = {
    records: () => catalogRecords,
    previewSelection(ids: readonly string[]): () => void {
      startSelectionBlink(ids);
      preview = ids;
      return () => {
        if (preview === ids) stopSelectionBlink();
      };
    },
    setSelection(ids: readonly string[]): void {
      logicalSelection = [...new Set(ids)];
      // A tour already started this blink on approach. Keep its original timing.
      if (preview === ids) preview = null;
      else startSelectionBlink(logicalSelection);
    },
    highlight(ids: readonly string[], durationMs = 1200): void {
      stopSelectionBlink(false);
      applyProgrammaticSelection(ids);
      const restore = () => applyProgrammaticSelection(logicalSelection);
      const timer = setTimeout(restore, durationMs);
      selectionBlink = {
        cancel(reset = true) {
          clearTimeout(timer);
          if (reset) restore();
        },
      };
    },
    async focus(
      bounds: ICEGeometryBoundsLike,
      signal?: AbortSignal,
      obstacles?: readonly ICEGeometryBoundsLike[],
    ): Promise<void> {
      engine.requestRender('agent-focus');
      await animate(
        frameEquipment(bounds, framingForCurrentLayout(), obstacles),
        signal,
        preview?.[0],
      );
      view = 'equipment';
    },
    setView,
    snapshot(): SceneSnapshot {
      return {
        selectedIds: logicalSelection,
        view,
        cameraPosition: camera.getPosition().toArray(),
        cameraTarget: camera.getTarget().toArray(),
      };
    },
  };
  const executor = new SceneCommandExecutor(port);
  const cancelAgentMotion = (): void => {
    stopSelectionBlink();
    motion?.abort();
    motion = null;
    for (const listener of intentListeners) listener();
    options.onUserCameraIntent?.();
  };
  const onSelection = (event: {
    readonly param?: { readonly selection?: readonly string[] };
  }): void => {
    if (programmaticSelectionDepth > 0) return;
    stopSelectionBlink(false);
    const ids = applyUserSelection(
      event.param?.selection ?? [],
      selectableIds,
      applyProgrammaticSelection,
    );
    logicalSelection = ids;
    for (const listener of selectionListeners) listener(ids);
    options.onSelection?.(ids);
  };
  engine.on<{
    readonly selection: readonly string[];
  }>('SELECTION_CHANGE', onSelection);
  engine.on('POINTER_DOWN', cancelAgentMotion);
  options.stage.addEventListener('wheel', cancelAgentMotion, { passive: true });
  engine.on<{ readonly event?: { readonly code?: string } }>(
    'KEY_DOWN',
    (event) => {
      if (/^(Key[WASD]|Arrow(Up|Down|Left|Right))$/.test(
        event.param?.event?.code ?? '',
      )) {
        cancelAgentMotion();
      }
    },
  );

  return {
    records: port.records,
    setSelection: port.setSelection,
    focus: port.focus,
    highlight: port.highlight,
    setView: port.setView,
    snapshot: port.snapshot,
    execute(
      command: SceneCommand,
      signal?: AbortSignal,
      framing?: 'direct' | 'tour',
    ): Promise<SceneCommandResult> {
      return executor.execute(command, signal, framing);
    },
    onSelection(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    onUserCameraIntent(listener) {
      intentListeners.add(listener);
      return () => intentListeners.delete(listener);
    },
    async whenReady(): Promise<void> {
      await handle.whenReady();
      // 首帧显示前等瓦片全部加载并提交完成（细 LOD 就位），避免"粗模大三角面
      // 被细模逐片替换"的过渡闪烁。超时兜底，防止极端网络下永久卡在加载态。
      await Promise.race([
        handle.whenIdle(),
        new Promise<void>((resolve) => {
          setTimeout(resolve, 8000);
        }),
      ]);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopSelectionBlink(false);
      motion?.abort();
      options.stage.removeEventListener('wheel', cancelAgentMotion);
      orbit.dispose();
      handle.dispose();
    },
  };
}
