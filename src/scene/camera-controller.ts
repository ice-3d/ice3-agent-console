import type { ICEPerspectiveCamera } from 'ice3';

export interface CameraPose {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

function ease(t: number): number {
  return 1 - (1 - t) ** 3;
}

export async function moveCamera(
  camera: ICEPerspectiveCamera,
  destination: CameraPose,
  durationMs: number,
  signal: AbortSignal,
  onFrame?: () => void,
): Promise<void> {
  if (signal.aborted) return;
  const startPosition = camera.getPosition().toArray();
  const startTarget = camera.getTarget().toArray();
  // Starting the tour at the existing overview only needs a single
  // redraw for any change in projection offset.
  const atDestination = startPosition.every((value, i) => (
    Math.abs(value - destination.position[i]) < 1e-9
  )) && startTarget.every((value, i) => Math.abs(value - destination.target[i]) < 1e-9);
  if (durationMs <= 0 || atDestination) {
    camera.setPosition(destination.position).setTarget(destination.target);
    onFrame?.();
    return;
  }
  const startedAt = performance.now();
  while (!signal.aborted) {
    const t = Math.min(1, (performance.now() - startedAt) / durationMs);
    const amount = ease(t);
    camera
      .setPosition([
        startPosition[0] + (destination.position[0] - startPosition[0]) * amount,
        startPosition[1] + (destination.position[1] - startPosition[1]) * amount,
        startPosition[2] + (destination.position[2] - startPosition[2]) * amount,
      ])
      .setTarget([
        startTarget[0] + (destination.target[0] - startTarget[0]) * amount,
        startTarget[1] + (destination.target[1] - startTarget[1]) * amount,
        startTarget[2] + (destination.target[2] - startTarget[2]) * amount,
      ]);
    onFrame?.();
    if (t >= 1) return;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}
