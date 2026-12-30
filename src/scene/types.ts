import type {
  CameraView,
  SceneCommand,
  SceneCommandResult,
  SceneSnapshot,
} from '../../shared/scene.js';

export type {
  CameraView,
  SceneCommand,
  SceneCommandResult,
  SceneSnapshot,
} from '../../shared/scene.js';

export interface ICEGeometryBoundsLike {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface EquipmentRecord {
  readonly selectionId: string;
  readonly name: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly bounds: ICEGeometryBoundsLike;
}

export interface ScenePort {
  records(): readonly EquipmentRecord[];
  previewSelection?(ids: readonly string[]): () => void;
  setSelection(ids: readonly string[]): void;
  highlight?(ids: readonly string[], durationMs?: number): void;
  focus(
    bounds: ICEGeometryBoundsLike,
    signal?: AbortSignal,
    obstacles?: readonly ICEGeometryBoundsLike[],
  ): Promise<void>;
  setView(view: CameraView, signal?: AbortSignal): Promise<void>;
  snapshot(): SceneSnapshot;
}

export interface SceneController extends ScenePort {
  execute(
    command: SceneCommand,
    signal?: AbortSignal,
    framing?: 'direct' | 'tour',
  ): Promise<SceneCommandResult>;
  onSelection(listener: (ids: readonly string[]) => void): () => void;
  onUserCameraIntent(listener: () => void): () => void;
  whenReady(): Promise<void>;
  dispose(): void;
}
