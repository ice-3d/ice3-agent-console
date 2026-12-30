import type { RunAgentInput } from '@ag-ui/core';
import { EventType } from '@ag-ui/core';
import { expect } from '#test-expect';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { SCRIPTED_SCENARIOS } from '../shared/scenarios.js';
import { emitAgentPlan } from '../server/agents/events.js';
import { createScriptedAgent, scriptedPlan } from '../server/agents/scripted.js';

const input = (text: string): RunAgentInput => ({
  threadId: 'thread-1',
  runId: 'run-1',
  state: {},
  messages: [{ id: 'user-1', role: 'user', content: text }],
  context: [],
  tools: [],
  forwardedProps: {},
});

test('returns a deterministic overview tool sequence', async () => {
  const events = [];
  for await (const event of createScriptedAgent({ delayMs: 0 }).run(
    input('带我看一下整个污水处理厂'),
  )) {
    events.push(event);
  }
  expect(events[0]?.type).toBe(EventType.RUN_STARTED);
  expect(events.some((event) => (
    event.type === EventType.TOOL_CALL_START
    && event.toolCallName === 'set_camera_view'
  ))).toBe(true);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test('plays a multi-stop guided tour for opening autoplay', async () => {
  const request = input('带我看一下整个污水处理厂');
  request.context = [{
    description: 'presentation mode',
    value: 'guided-tour',
  }];
  const toolCalls: { name: string; args: unknown }[] = [];
  let activeName: string | undefined;
  for await (const event of createScriptedAgent({ delayMs: 0 }).run(request)) {
    if (event.type === EventType.TOOL_CALL_START) {
      activeName = String(event.toolCallName);
    } else if (event.type === EventType.TOOL_CALL_ARGS) {
      toolCalls.push({
        name: activeName!,
        args: JSON.parse(String(event.delta)),
      });
    }
  }

  expect(toolCalls).toEqual([
    { name: 'set_camera_view', args: { view: 'overview' } },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/PS-101-P' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/AE-101' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/AE-103' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/SC-101' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/CHEM-101-D' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/FL-101' },
    },
    {
      name: 'focus_equipment',
      args: { selectionId: 'ice3-virtual-wwtp/equipment/DW-101' },
    },
    { name: 'clear_scene_focus', args: {} },
  ]);
});

test('uses current equipment context for a follow-up explanation', async () => {
  const request = input('讲讲这个设备');
  request.context = [{
    description: 'selected equipment',
    value: 'ice3-virtual-wwtp/equipment/AE-101',
  }];
  const names: string[] = [];
  for await (const event of createScriptedAgent({ delayMs: 0 }).run(request)) {
    if (event.type === EventType.TOOL_CALL_START) {
      names.push(String(event.toolCallName));
    }
  }
  expect(names).toContain('focus_equipment');
  expect(names).toContain('highlight_equipment');
});

test('locates known equipment groups and clears focus', async () => {
  const toolNames = async (text: string): Promise<string[]> => {
    const names: string[] = [];
    for await (const event of createScriptedAgent({ delayMs: 0 }).run(input(text))) {
      if (event.type === EventType.TOOL_CALL_START) {
        names.push(String(event.toolCallName));
      }
    }
    return names;
  };
  expect(await toolNames('二沉池在哪里')).toContain('focus_equipment');
  expect(await toolNames('介绍一下好氧池')).toContain('focus_equipment');
  expect(await toolNames('回到全厂')).toContain('clear_scene_focus');
});

const sample = JSON.parse(readFileSync(
  'public/assets/wastewater-plant/equipment.json', 'utf8',
)).bindings as Array<{ tag: string; name: string; area: string; selectionId: string }>;

function plan(text: string, rows = sample) {
  const request = input(text);
  request.context = [{ description: 'equipment catalog', value: JSON.stringify(rows) }];
  return scriptedPlan(request);
}

test('all sample tags resolve to exactly one catalog ID without a tour', () => {
  expect(sample).toHaveLength(53);
  for (const { tag, selectionId } of sample) {
    for (const text of [tag, '定位 ' + tag.toLowerCase()]) {
      expect(plan(text).map(step => step.tool)).toEqual([
        { name: 'focus_equipment', args: { selectionId } },
      ]);
    }
  }
  expect(plan('定位 ＳＣ – ２０１')).toEqual(plan('SC-201'));
  expect(plan('找二线的好氧池')).toEqual(plan('AE-203'));
  expect(plan('定位 BLW-101', [{ ...sample[0], tag: 'BLW-101', selectionId: 'custom' }])[0].tool?.args)
    .toEqual({ selectionId: 'custom' });
});

test('area filters, ambiguous names and invalid requests do not hijack a tour', () => {
  for (const prefix of ['二线', '第二条线', 'Train2']) {
    expect(plan('找' + prefix + '的二沉池')[0].tool).toEqual({
      name: 'find_equipment', args: { query: '二沉池', area: 'Train2' },
    });
  }
  expect(plan('找二沉池')[0].tool?.name).toBe('find_equipment');
  for (const text of ['找 SC-999', '定位一线的 SC-201', 'SC-201 现在是否有故障',
    '定位 SC-101 和 SC-201', '定位二沉池 SC-999', '二沉池有异常吗', '定位 DW-101-C9']) {
    expect(plan(text).some(step => step.tool)).toBe(false);
  }
  expect(plan('定位 SC-999')[0].text).toContain('未找到');
  expect(plan('定位 AE-101', [...sample, { ...sample[0], selectionId: 'other' }])[0].tool)
    .toBeUndefined();
  for (const scenario of SCRIPTED_SCENARIOS) {
    expect(plan(scenario.prompt)).toEqual(scenario.steps);
  }
});

test('all ambiguous sample names require confirmation and explicit lines are respected', () => {
  const names = [...new Set(sample.map(row => row.name))];
  const duplicates = names.filter(name => sample.filter(r => r.name === name).length > 1);
  expect(duplicates).toHaveLength(8);
  for (const name of duplicates) {
    expect(plan('找' + name)[0].tool).toEqual({ name: 'find_equipment', args: { query: name } });
  }
  expect(plan('帮我找一下二号生产线的好氧池')).toEqual(plan('AE-203'));
  expect(plan('定位一号线的初沉池')).toEqual(plan('PC-101'));
  expect(plan('找二线的二沉分流井').some(step => step.tool)).toBe(false);
  for (const text of ['SC-201 的运行状态', '二沉池有故障吗', '二沉池的水位是多少']) {
    expect(plan(text).some(step => step.tool)).toBe(false);
  }
});

test('late text chunks catch up within a stop and preserve each tour hold', async (context) => {
  let now = 0;
  const waits: number[] = [];
  context.mock.method(performance, 'now', () => now);
  context.mock.method(globalThis, 'setTimeout', (callback: () => void, delay: number) => {
    waits.push(delay);
    now += waits.length === 1 ? 500 : delay;
    callback();
  });
  const events = [];
  const tool = { name: 'focus_equipment', args: { selectionId: 'SC-101' } } as const;
  for await (const event of emitAgentPlan({
    threadId: 'thread', runId: 'tour', delayMs: 16,
    plan: [
      { text: '第一站的讲解需要分段显示', tool, holdMs: 1_500 },
      { text: '返回总览', tool: { name: 'clear_scene_focus', args: {} }, holdMs: 600 },
    ],
  })) events.push(event);

  expect(waits).toEqual([16, 1_500, 16, 16, 16, 16, 600]);
  expect(events.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map(event => event.delta).join('')).toBe('第一站的讲解需要分段显示返回总览');
  expect(events.filter(event => event.type === EventType.TOOL_CALL_START)
    .map(event => event.toolCallName)).toEqual(['focus_equipment', 'clear_scene_focus']);
});
