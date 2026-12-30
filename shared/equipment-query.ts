import type { EquipmentSummary } from './scene.js';

export function normalizeEquipmentText(value: string): string {
  return value.normalize('NFKC').toUpperCase()
    .replace(/[‐‑‒–—−﹣]/gu, '-').replace(/\s+/gu, '');
}

export type Navigation =
  | { kind: 'focus'; equipment: EquipmentSummary }
  | { kind: 'find'; query: string; area?: string }
  | { kind: 'message'; text: string };

const lines: readonly [RegExp, string][] = [
  [/^(?:第一条线|第一线|[一1]号?生产线|[一1]号?线|TRAIN1)的?/u, 'Train1'],
  [/^(?:第二条线|第二线|[二2]号?生产线|[二2]号?线|TRAIN2)的?/u, 'Train2'],
];

export function resolveNavigation(
  input: string,
  catalog: readonly EquipmentSummary[],
): Navigation | undefined {
  const text = normalizeEquipmentText(input).replace(/[。！!]+$/u, '');
  const prefix = /^(?:请)?(?:帮我)?(?:定位到?|查找|找一下|找|搜索|查看|带我看一下|带我看)/u;
  const suffix = /(?:在哪里|在哪儿|在哪|的位置)[?？]?$/u;
  let term = text.replace(prefix, '').replace(suffix, '');
  let area: string | undefined;
  for (const [pattern, key] of lines) {
    if (pattern.test(term)) {
      area = key;
      term = term.replace(pattern, '');
      break;
    }
  }
  const tagLike = /[A-Z]+-[A-Z0-9]/u.test(term);
  const explicit = tagLike || area || prefix.test(text) || suffix.test(text);
  const message = (value: string): Navigation => ({ kind: 'message', text: value });
  if (!term) return explicit ? message('请提供设备名称或完整位号。') : undefined;
  const tags = catalog.filter(item => item.tag && normalizeEquipmentText(item.tag) === term);
  if (tags.length > 1) return message('此位号对应多条记录，请核对设备目录。');
  if (tags.length === 1) {
    if (area && area !== tags[0].area) return message('位号与指定生产线不符，请核对。');
    return { kind: 'focus', equipment: tags[0] };
  }
  // A fully specified tag must never degrade to a prefix or a scripted tour.
  if ((term.match(/[A-Z]+-(?:[A-Z]+-)*\d+/gu) ?? []).length > 1) {
    return message('请一次选择一个设备位号。');
  }
  const areaRows = area ? catalog.filter(item => item.area === area) : catalog;
  const names = areaRows.filter(item => normalizeEquipmentText(item.name) === term);
  if (names.length === 1) return { kind: 'focus', equipment: names[0] };
  if (names.length > 1 || (explicit && !tagLike && areaRows.some(item =>
    normalizeEquipmentText(item.name).includes(term)))) {
    return { kind: 'find', query: names[0]?.name ?? term, ...(area ? { area } : {}) };
  }
  if (explicit) return message('未找到匹配设备，请检查位号、名称和生产线。');
  return undefined;
}
