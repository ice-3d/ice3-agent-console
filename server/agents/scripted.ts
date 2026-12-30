import type { RunAgentInput } from '@ag-ui/core';
import { demoEquipmentSelectionId } from '../../shared/demo-asset.js';
import { resolveNavigation } from '../../shared/equipment-query.js';
import type { EquipmentSummary } from '../../shared/scene.js';
import { matchScenario, SCRIPTED_SCENARIOS } from '../../shared/scenarios.js';
import type { TextStream } from './events.js';
import { emitAgentPlan } from './events.js';
import type { AgentRun } from './types.js';

const AE_101 = demoEquipmentSelectionId('AE-101');
const AE_103 = demoEquipmentSelectionId('AE-103');
const CHEM_101_D = demoEquipmentSelectionId('CHEM-101-D');
const DW_101 = demoEquipmentSelectionId('DW-101');
const FL_101 = demoEquipmentSelectionId('FL-101');
const PS_101_P = demoEquipmentSelectionId('PS-101-P');
const SC_101 = demoEquipmentSelectionId('SC-101');

function includesAny(text: string, words: readonly string[]): boolean {
  return words.some((word) => text.includes(word));
}

function selectedEquipment(input: RunAgentInput): string | undefined {
  const value = input.context?.find((entry) => (
    entry.description === 'selected equipment'
  ))?.value;
  return typeof value === 'string' ? value : undefined;
}

function presentationMode(input: RunAgentInput): string | undefined {
  const value = input.context?.find((entry) => (
    entry.description === 'presentation mode'
  ))?.value;
  return typeof value === 'string' ? value : undefined;
}

function messageText(input: RunAgentInput): string {
  const content = input.messages.at(-1)?.content;
  return typeof content === 'string' ? content : JSON.stringify(content ?? '');
}

const OPENING_TOUR: readonly TextStream[] = [
  {
    text: '先从全厂视角建立空间方位：左侧是预处理和生化区，右侧是深度处理与出水区，下方是污泥处理区。',
    tool: { name: 'set_camera_view', args: { view: 'overview' } },
    holdMs: 1_800,
  },
  {
    text: '镜头推进到进水端。进水依次经过粗格栅、提升泵和细格栅，先完成水量提升与大颗粒拦截。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: PS_101_P },
    },
    holdMs: 1_800,
  },
  {
    text: '随后进入厌氧池。这里主要进行释磷和有机物水解，为后续缺氧、好氧反应建立条件。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: AE_101 },
    },
    holdMs: 1_800,
  },
  {
    text: '好氧池通过曝气完成有机物降解和硝化反应，混合液再回流到缺氧段完成脱氮。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: AE_103 },
    },
    holdMs: 1_800,
  },
  {
    text: '二沉池负责泥水分离。上清液继续进入深度处理，沉淀污泥则分流至回流和剩余污泥系统。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: SC_101 },
    },
    holdMs: 1_800,
  },
  {
    text: '出水进入混凝沉淀池，通过投加药剂进一步去除悬浮物和磷，为后续过滤降低负荷。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: CHEM_101_D },
    },
    holdMs: 1_800,
  },
  {
    text: '滤布滤池继续拦截细小悬浮物，反冲洗系统会定期恢复滤布通量。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: FL_101 },
    },
    holdMs: 1_800,
  },
  {
    text: '最后查看污泥区。浓缩、脱水和外运构成剩余污泥处理主线，上清液与滤液回流至前端。',
    tool: {
      name: 'focus_equipment',
      args: { selectionId: DW_101 },
    },
    holdMs: 1_800,
  },
  {
    text: '导览结束，镜头回到全厂。现在可以用鼠标旋转、缩放，或者选择任意设备继续查看。',
    tool: { name: 'clear_scene_focus', args: {} },
    holdMs: 600,
  },
];

function catalogFrom(input: RunAgentInput): readonly EquipmentSummary[] {
  const raw = input.context?.find(entry => entry.description === 'equipment catalog')?.value;
  if (!raw) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    return rows.filter(item => item && typeof item.selectionId === 'string'
      && item.selectionId && typeof item.name === 'string'
      && (item.tag === undefined || typeof item.tag === 'string'));
  } catch {
    return [];
  }
}

export function scriptedPlan(input: RunAgentInput): readonly TextStream[] {
  const text = messageText(input);
  const selected = selectedEquipment(input);

  if (
    presentationMode(input) === 'guided-tour'
    && includesAny(text, ['整个污水', '污水处理厂'])
  ) {
    return OPENING_TOUR;
  }
  if (includesAny(text, ['清除', '复位', '回到全厂'])) {
    return [{
      text: '好的，已清除设备聚焦并返回全厂视角。',
      tool: { name: 'clear_scene_focus', args: {} },
    }];
  }
  const prompt = text.trim();
  const shortcut = input.context?.find(entry => entry.description === 'scenario id')?.value;
  const tour = SCRIPTED_SCENARIOS.find(item => item.id === shortcut || item.prompt === prompt);
  if (tour) return tour.steps;

  if (includesAny(text, ['故障', '运行状态', '异常', '报警', '是否运行', '运行吗', '现在的', '实时', '多少', '水位'])) {
    return [{ text: '当前演示没有接入实时运行数据，无法确认设备状态。' }];
  }
  if (includesAny(text, ['这个设备', '这台', '当前设备', '刚才那个'])) {
    if (!selected) {
      return [{ text: '请先在三维场景中选择一台设备。' }];
    }
    return [
      {
        text: '正在定位当前设备。',
        tool: { name: 'focus_equipment', args: { selectionId: selected } },
      },
      {
        text: '已高亮设备，右侧信息卡中可以查看位号和流程关系。',
        tool: { name: 'highlight_equipment', args: { selectionIds: [selected] } },
      },
    ];
  }
  const catalog = catalogFrom(input);
  const overview = includesAny(prompt, ['整个污水', '全厂', '全景', '整个厂', '污水处理厂']);
  if (!overview && (catalog.length || /[a-z]-|定位|查找/iu.test(prompt))) {
    const match = resolveNavigation(prompt, catalog);
    if (match?.kind === 'message') return [{ text: match.text }];
    if (match?.kind === 'focus') {
      const { tag, name, selectionId } = match.equipment;
      return [{
        text: `正在定位 ${tag ?? ''} ${name}。`,
        tool: { name: 'focus_equipment', args: { selectionId } },
      }];
    }
    if (match?.kind === 'find') {
      const { query, area } = match;
      return [{
        text: '请选择要定位的设备。',
        tool: { name: 'find_equipment', args: { query, ...(area ? { area } : {}) } },
      }];
    }
  }
  const scenario = matchScenario(text);
  if (scenario) return scenario.steps;
  if (overview) {
    return [
      { text: '正在把视角切换为污水厂全景。' },
      {
        text: '可以继续选择池体或设备，或者询问当前设备的流程与连接。',
        tool: { name: 'set_camera_view', args: { view: 'overview' } },
      },
    ];
  }
  return [{
    text: '你可以查看工艺巡览、系统专题或全厂视角，也可以先选择一台设备再让我讲解。',
  }];
}

export function createScriptedAgent(
  options: { readonly delayMs?: number } = {},
): AgentRun {
  const delayMs = options.delayMs ?? 18;
  return {
    run(input, signal) {
      return emitAgentPlan({
        threadId: input.threadId,
        runId: input.runId,
        plan: scriptedPlan(input),
        delayMs,
        signal,
      });
    },
  };
}
