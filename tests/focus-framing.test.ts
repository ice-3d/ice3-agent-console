import { ICEPerspectiveCamera } from 'ice3';
import { expect } from '#test-expect';
import { test } from 'node:test';
import {
  frameBounds,
  frameEquipment,
  resolveVisibleViewport,
} from '../src/scene/focus-framing.js';
import type { ICEGeometryBoundsLike } from '../src/scene/types.js';
import { ICEViewOffsetCamera } from '../src/scene/view-offset-camera.js';

const BOUNDS = {
  min: [-4, -1, -4] as const,
  max: [4, 3, 4] as const,
};

const corners = (
  bounds: ICEGeometryBoundsLike = BOUNDS,
): [number, number, number][] => {
  const result: [number, number, number][] = [];
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        result.push([x, y, z]);
      }
    }
  }
  return result;
};

test('centers an equipment focus in the desktop area left of the panel', () => {
  const viewport = { width: 1280, height: 800 };
  const visible = { x: 0, y: 0, width: 820, height: 800 };
  const pose = frameEquipment(BOUNDS, {
    viewport,
    visible,
    fovDegrees: 45,
  });
  const camera = new ICEViewOffsetCamera({
    id: 'focus-test',
    fov: 45,
    near: 0.1,
    far: 1000,
    position: pose.position,
    target: pose.target,
  }).setProjectionOffset(pose.projectionOffset);
  const point = projectWorldPoint(camera, [0, 1, 0], {
    x: 0,
    y: 0,
    ...viewport,
  });
  const projectedCorners = corners().map((corner) => (
    projectWorldPoint(camera, corner, { x: 0, y: 0, ...viewport })
  ));
  const left = Math.min(...projectedCorners.map((corner) => corner.x));
  const right = Math.max(...projectedCorners.map((corner) => corner.x));
  const top = Math.min(...projectedCorners.map((corner) => corner.y));
  const bottom = Math.max(...projectedCorners.map((corner) => corner.y));

  expect(Math.abs(point.x - 410)).toBeLessThan(24);
  expect(Math.abs(point.y - 400)).toBeLessThan(24);
  expect(right - left).toBeLessThan(visible.width * 0.8);
  expect(bottom - top).toBeLessThan(visible.height * 0.8);
});

test('frames the complete plant inside the visible viewport', () => {
  const plantBounds = {
    min: [-10, -5, -185] as const,
    max: [610, 45, 185] as const,
  };
  const viewport = { width: 1_200, height: 720 };
  const visible = { x: 0, y: 0, width: 760, height: 720 };
  const pose = frameBounds(plantBounds, {
    viewport,
    visible,
    fovDegrees: 45,
    fillRatio: 0.78,
  });
  const camera = new ICEViewOffsetCamera({
    id: 'overview-test',
    fov: 45,
    near: 0.1,
    far: 5_000,
    position: pose.position,
    target: pose.target,
  }).setProjectionOffset(pose.projectionOffset);
  const projected = corners(plantBounds).map((corner) => (
    projectWorldPoint(camera, corner, { x: 0, y: 0, ...viewport })
  ));

  expect(Math.min(...projected.map(({ x }) => x)))
    .toBeGreaterThanOrEqual(visible.x + 8);
  expect(Math.max(...projected.map(({ x }) => x)))
    .toBeLessThanOrEqual(visible.x + visible.width - 8);
  expect(Math.min(...projected.map(({ y }) => y)))
    .toBeGreaterThanOrEqual(visible.y + 8);
  expect(Math.max(...projected.map(({ y }) => y)))
    .toBeLessThanOrEqual(visible.y + visible.height - 8);
});

test('keeps the orbit target at the scene center while shifting the view', () => {
  const bounds = {
    min: [-10, -5, -185] as const,
    max: [610, 45, 185] as const,
  };
  const pose = frameBounds(bounds, {
    viewport: { width: 1_200, height: 720 },
    visible: { x: 0, y: 0, width: 760, height: 720 },
    fovDegrees: 45,
    fillRatio: 0.78,
  });

  expect(pose.target).toEqual([300, 20, 0]);
  expect(pose.projectionOffset[0]).toBeLessThan(-0.3);
  expect(Math.abs(pose.projectionOffset[1])).toBeLessThan(0.001);
});

test('applies a projection offset without moving the camera target', () => {
  const camera = new ICEViewOffsetCamera({
    id: 'offset-test',
    fov: 45,
    near: 0.1,
    far: 100,
    position: [0, 0, 5],
    target: [0, 0, 0],
  });
  camera.setProjectionOffset([-0.5, 0.25]);

  const point = projectWorldPoint(camera, [0, 0, 0], {
    x: 0,
    y: 0,
    width: 640,
    height: 360,
  });

  expect(Math.abs(point.x - 160)).toBeLessThan(0.001);
  expect(Math.abs(point.y - 135)).toBeLessThan(0.001);
  expect(camera.getTarget().toArray()).toEqual([0, 0, 0]);
});

test('moves the near clip plane with close-up camera distance', () => {
  const camera = new ICEViewOffsetCamera({
    id: 'dynamic-clip-test',
    fov: 45,
    near: 4,
    far: 5_000,
    position: [0, 0, 500],
    target: [0, 0, 0],
  }).setDynamicClipPlanes({
    minNear: 0.02,
    maxNear: 4,
    nearRatio: 0.01,
    far: 5_000,
  });

  expect(camera.near).toBe(4);
  camera.setPosition([0, 0, 0.5]);
  expect(camera.near).toBeLessThan(0.1);
  expect(camera.far).toBe(5_000);
});

test('keeps the scene center fixed through a complete orbit', () => {
  const viewport = { x: 0, y: 0, width: 1_200, height: 800 };
  const target = [300, 20, 0] as const;
  const projectionOffset = [-0.35, 0] as const;
  const projected: Array<Readonly<{ x: number; y: number }>> = [];

  for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const camera = new ICEViewOffsetCamera({
      id: 'orbit-visible-center',
      fov: 45,
      near: 0.1,
      far: 5_000,
      position: [
        target[0] + Math.sin(angle) * 700,
        target[1] + 420,
        target[2] + Math.cos(angle) * 700,
      ],
      target,
    }).setProjectionOffset(projectionOffset);
    projected.push(projectWorldPoint(camera, target, viewport));
  }

  for (const point of projected) {
    expect(Math.abs(point.x - 390)).toBeLessThan(0.001);
    expect(Math.abs(point.y - 400)).toBeLessThan(0.001);
  }
});

function projectWorldPoint(
  camera: ICEPerspectiveCamera,
  position: readonly [number, number, number],
  viewport: Readonly<{ x: number; y: number; width: number; height: number }>,
) {
  const matrix = camera.getViewProjectionMatrix(
    viewport.width / viewport.height,
  ).elements;
  const [x, y, z] = position;
  const clip = [
    matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
    matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
    matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
    matrix[3]! * x + matrix[7]! * y + matrix[11]! * z + matrix[15]!,
  ] as const;
  return {
    x: viewport.x + (clip[0] / clip[3] + 1) * viewport.width / 2,
    y: viewport.y + (1 - clip[1] / clip[3]) * viewport.height / 2,
  };
}

test('centers an equipment focus above the mobile conversation panel', () => {
  const viewport = { width: 390, height: 844 };
  const visible = { x: 0, y: 0, width: 390, height: 350 };
  const pose = frameEquipment(BOUNDS, {
    viewport,
    visible,
    fovDegrees: 45,
  });
  const camera = new ICEViewOffsetCamera({
    id: 'focus-test',
    fov: 45,
    near: 0.1,
    far: 1000,
    position: pose.position,
    target: pose.target,
  }).setProjectionOffset(pose.projectionOffset);
  const point = projectWorldPoint(camera, [0, 1, 0], {
    x: 0,
    y: 0,
    ...viewport,
  });

  expect(Math.abs(point.x - 195)).toBeLessThan(18);
  expect(Math.abs(point.y - 175)).toBeLessThan(18);
});

test('excludes a full-height desktop conversation panel', () => {
  const visible = resolveVisibleViewport(
    { x: 0, y: 0, width: 1280, height: 800 },
    { x: 840, y: 20, width: 420, height: 760 },
  );

  expect(visible).toEqual({ x: 0, y: 0, width: 840, height: 800 });
});

test('excludes a bottom conversation panel on a narrow screen', () => {
  const visible = resolveVisibleViewport(
    { x: 0, y: 0, width: 390, height: 844 },
    { x: 10, y: 470, width: 370, height: 364 },
  );

  expect(visible).toEqual({ x: 0, y: 0, width: 390, height: 470 });
});

test('direct focus approaches from the open side of a neighbouring building', () => {
  const blower: ICEGeometryBoundsLike = { min: [280, 0, 65.6], max: [288, 2.63, 70.594] };
  const building: ICEGeometryBoundsLike = { min: [283, 0, 68.25], max: [317, 8.56, 84] };
  const viewport = { x: 0, y: 0, width: 1360, height: 810 };
  const options = { viewport, visible: viewport, fovDegrees: 45 };
  const original = frameEquipment(blower, options);
  const clear = frameEquipment(blower, options, [blower, building]);
  expect(original.position[2]).toBeGreaterThan(original.target[2]);
  expect(clear.position[2]).toBeLessThan(clear.target[2]);
  expect(clear.target).toEqual(original.target);
  expect(clear.projectionOffset).toEqual(original.projectionOffset);
  expect(frameEquipment(blower, options, [blower])).toEqual(original);
});
