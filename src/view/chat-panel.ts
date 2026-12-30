import type { EquipmentSummary, SceneCommandResult } from '../../shared/scene.js';
import type {
  ThreadItem,
  ThreadState,
} from '../protocol/reducer.js';
import { renderMarkdown } from './markdown.js';

const PROJECT_LINKS = [
  {
    label: 'Console',
    url: 'https://github.com/ice-3d/ice3-agent-console',
  },
  {
    label: 'Engine',
    url: 'https://github.com/ice-3d/ice3-engine',
  },
  {
    label: 'Industrial',
    url: 'https://github.com/ice-3d/ice3-industrial',
  },
  {
    label: 'Toolchain',
    url: 'https://github.com/ice-3d/ice3-toolchain',
  },
  {
    label: 'Docs',
    url: 'https://github.com/ice-3d/ice3-doc',
  },
  {
    label: 'Water',
    url: 'https://github.com/ice-3d/ice3-water-demo',
  },
  {
    label: 'Studio',
    url: 'https://github.com/ice-3d/ice3-studio',
  },
] as const;

export class ChatPanel {
  readonly element: HTMLElement;
  readonly form: HTMLFormElement;
  readonly input: HTMLTextAreaElement;
  readonly submit: HTMLButtonElement;
  readonly stateLabel: HTMLElement;
  readonly composerArea: HTMLElement;
  private readonly scroller: HTMLElement;
  readonly stop: HTMLButtonElement;
  private previous: readonly ThreadItem[] = [];
  private latestPrompt = '';
  private listener: ((text: string) => void) | null = null;

  constructor(host: HTMLElement) {
    const document = host.ownerDocument;
    this.element = document.createElement('aside');
    this.element.className = 'conversation-panel';
    this.element.setAttribute('aria-label', '设备助手');
    this.element.innerHTML = `
      <header class="conversation-header">
        <div>
          <span class="eyebrow">ICE3 FIELD AGENT</span>
          <h1>工业现场助手</h1>
        </div>
        <div class="conversation-header__actions">
          <span class="agent-state" data-role="agent-state">就绪</span>
          <button class="conversation-toggle" type="button"
            data-role="conversation-toggle" aria-expanded="true"
            aria-label="收起对话面板">›</button>
        </div>
      </header>
      <div class="conversation-context">
        <span data-role="agent-mode">剧本模式</span>
        <span data-role="agent-transport">服务端</span>
      </div>
      <section class="conversation-scroll" data-role="conversation-scroll"
        aria-live="polite"></section>
      <div class="conversation-composer" data-role="composer-area">
        <form class="composer" data-role="composer">
          <label class="sr-only" for="agent-command">向现场助手提问</label>
          <textarea id="agent-command" data-role="composer-input"
            rows="1" placeholder="例如：定位 SC-201"></textarea>
          <button type="submit" data-role="composer-submit" disabled>发送</button>
          <button type="button" data-role="composer-stop" hidden>停止</button>
        </form>
        <nav class="project-links" data-role="project-links"
          aria-label="ICE3 开源工程">
          <span class="project-links__label">开源工程</span>
          ${PROJECT_LINKS.map((project) => (
            `<a href="${project.url}" target="_blank"
              rel="noopener noreferrer">${project.label}</a>`
          )).join('')}
        </nav>
      </div>
    `;
    host.append(this.element);
    this.scroller = this.element.querySelector(
      '[data-role="conversation-scroll"]',
    )!;
    this.form = this.element.querySelector('[data-role="composer"]')!;
    this.input = this.element.querySelector('[data-role="composer-input"]')!;
    this.submit = this.element.querySelector(
      '[data-role="composer-submit"]',
    )!;
    this.stop = this.element.querySelector('[data-role="composer-stop"]')!;
    this.stateLabel = this.element.querySelector(
      '[data-role="agent-state"]',
    )!;
    this.composerArea = this.element.querySelector(
      '[data-role="composer-area"]',
    )!;
    const toggle = this.element.querySelector<HTMLButtonElement>(
      '[data-role="conversation-toggle"]',
    )!;
    toggle.addEventListener('click', () => {
      const collapsed = this.element.dataset.collapsed !== 'true';
      this.element.dataset.collapsed = String(collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute(
        'aria-label',
        collapsed ? '展开对话面板' : '收起对话面板',
      );
      toggle.textContent = collapsed ? '‹' : '›';
    });
    this.input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!event.repeat && !this.submit.disabled) this.form.requestSubmit();
    });
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      const value = this.input.value.trim();
      if (!value || this.submit.disabled || !this.listener) return;
      this.listener(value);
      this.input.value = '';
      this.input.focus();
    });
  }

  onSubmit(listener: (text: string) => void): void {
    this.listener = listener;
    this.submit.disabled = false;
  }

  render(state: ThreadState): void {
    // Items are immutable across reducer calls. Only streaming or new items need DOM work.
    if (!this.previous.length || state.items.length < this.previous.length) {
      this.scroller.replaceChildren();
      this.previous = [];
    }
    state.items.forEach((item, index) => {
      if (item === this.previous[index]) return;
      if (item.kind === 'text' && item.role === 'user') this.latestPrompt = item.text;
      const element = this.renderItem(item);
      if (index < this.previous.length) this.scroller.children[index].replaceWith(element);
      else this.scroller.append(element);
    });
    this.previous = state.items;
    if (state.items.length === 0) {
      const intro = this.element.ownerDocument.createElement('article');
      intro.className = 'message message--assistant message--intro';
      intro.innerHTML = '<p>选择设备，或者直接问我：</p><p><strong>定位 SC-201 · 找二线的二沉池 · 查看全厂</strong></p>';
      this.scroller.append(intro);
    }
    this.scrollToEnd();
  }

  renderCandidates(rows: readonly EquipmentSummary[], choose: (id: string) => void): void {
    this.scroller.querySelector('.equipment-options')?.remove();
    if (!rows.length) return;
    const doc = this.element.ownerDocument;
    const list = doc.createElement('section');
    list.className = 'equipment-options';
    list.setAttribute('aria-label', '设备候选');
    const groups = new Map<string, HTMLElement>();
    for (const { tag, name, area, selectionId } of rows) {
      const label = area === 'Train1' ? '一线' : area === 'Train2' ? '二线' : area || '厂区';
      let group = groups.get(label);
      if (!group) {
        group = doc.createElement('div');
        const heading = doc.createElement('strong');
        heading.textContent = label;
        group.append(heading);
        list.append(group);
        groups.set(label, group);
      }
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.role = 'equipment-option';
      button.textContent = [tag, name].filter(Boolean).join(' · ');
      button.addEventListener('click', () => choose(selectionId));
      group.append(button);
    }
    this.scroller.append(list);
    this.scrollToEnd();
  }

  setBusy(busy: boolean): void {
    this.submit.disabled = busy || !this.listener;
    this.submit.hidden = busy;
    this.stop.hidden = !busy;
    this.stateLabel.textContent = busy ? '思考中' : '就绪';
    this.stateLabel.dataset.active = String(busy);
  }

  setMode(mode: 'scripted' | 'model', transport: 'server' | 'local'): void {
    this.element.querySelector<HTMLElement>('[data-role="agent-mode"]')!
      .textContent = mode === 'scripted' ? '剧本模式' : '模型模式';
    this.element.querySelector<HTMLElement>('[data-role="agent-transport"]')!
      .textContent = transport === 'server' ? '服务端' : '纯前端';
  }

  setError(message: string | null): void {
    this.element.dataset.error = String(Boolean(message));
    let error = this.element.querySelector<HTMLElement>('.conversation-error');
    if (!message) {
      error?.remove();
      return;
    }
    if (!error) {
      error = this.element.ownerDocument.createElement('p');
      error.className = 'conversation-error';
      this.element.querySelector('[data-role="conversation-scroll"]')!
        .append(error);
    }
    error.setAttribute('role', 'alert');
    error.textContent = message;
    if (this.listener && this.latestPrompt) {
      const retry = this.element.ownerDocument.createElement('button');
      retry.type = 'button';
      retry.textContent = '重试';
      retry.addEventListener('click', () => this.listener?.(this.latestPrompt));
      error.append(retry);
    }
    this.scrollToEnd();
  }

  private renderItem(item: ThreadItem): HTMLElement {
    if (item.kind === 'text') {
      const element = messageElement(
        this.element.ownerDocument,
        item.role,
        item.text,
        !item.done,
      );
      if (item.role !== 'user') {
        element.innerHTML = renderMarkdown(item.text);
      }
      return element;
    }
    const element = this.element.ownerDocument.createElement('article');
    element.className = 'tool-status';
    const label = item.name.replaceAll('_', ' ');
    const result = item.result as SceneCommandResult | undefined;
    if (item.parseError) element.textContent = item.parseError;
    else if (item.status === 'cancelled') element.textContent = '操作已停止';
    else if (item.status === 'result') element.textContent = result?.message ?? `${label} 已完成`;
    else element.textContent = item.name === 'focus_equipment' ? '正在定位…' : `${label} 执行中`;
    return element;
  }

  private scrollToEnd(): void {
    queueMicrotask(() => {
      this.scroller.scrollTop = this.scroller.scrollHeight;
    });
  }
}

function messageElement(
  document: Document,
  role: string,
  text: string,
  streaming: boolean,
): HTMLElement {
  const element = document.createElement('article');
  element.className = `message message--${role}`;
  element.dataset.role = 'message';
  element.dataset.streaming = String(streaming);
  element.textContent = text;
  return element;
}
