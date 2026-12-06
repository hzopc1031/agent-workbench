import assert from 'node:assert/strict';
import { test } from 'node:test';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = new Map();
    this.events = new Map();
    this.dataset = {};
    this.style = {};
    this.value = '';
    this.className = '';
    this.classList = { toggle: (name, on) => {
      const classes = new Set(this.className.split(' ').filter(Boolean));
      if (on) classes.add(name); else classes.delete(name);
      this.className = [...classes].join(' ');
    } };
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'value') this.value = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, fn) { this.events.set(name, fn); }
  emit(name, props = {}) { return this.events.get(name)?.({ target: this, preventDefault() {}, ...props }); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items.flat(Infinity); }
  get textContent() { return this.children.map(item => item instanceof Element ? item.textContent : String(item)).join(''); }
  set textContent(value) { this.replaceChildren(value); }
  get selectedOptions() { return this.children.filter(child => child instanceof Element && child.value === this.value); }
  focus() {}
  scrollIntoView() {}
  remove() { }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
  querySelector(selector) { return this.findAll(selector)[0]; }
  getContext() { return { beginPath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, fill() {}, stroke() {} }; }
  matches(selector) {
    if (selector.startsWith('#')) return this.attributes.get('id') === selector.slice(1);
    if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
    if (selector.startsWith('[')) {
      const [attribute, value] = selector.slice(1, -1).split('=');
      return value === undefined ? this.attributes.has(attribute) : this.attributes.get(attribute) === value.replaceAll('"', '');
    }
    return this.tag === selector;
  }
  findAll(selector) {
    return this.children.filter(item => item instanceof Element).flatMap(item =>
      [...(item.matches(selector) ? [item] : []), ...item.findAll(selector)]);
  }
}

async function mount(t, { hash, fetch: handle }) {
  const root = new Element('body');
  for (const id of ['view', 'dialog', 'dialog-title', 'dialog-content', 'dialog-error', 'message', 'source-brief', 'unread', 'sync', 'workflow-dialog', 'workflow-content']) {
    const child = new Element('div'); child.setAttribute('id', id); root.append(child);
  }
  const nav = new Element('a'); nav.dataset.nav = hash.slice(1); nav.setAttribute('data-nav', hash.slice(1)); root.append(nav);
  const copied = [];
  const replacements = {
    Node: Element, location: { hash },
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.findAll('[name="' + name + '"]')[0]?.value ?? null; } },
    window: { addEventListener() {} },
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    document: { createElement: tag => new Element(tag), querySelector: s => root.findAll(s)[0], querySelectorAll: s => root.findAll(s), body: root },
    setInterval: () => 0, setTimeout: () => 0,
    fetch: async (url, options = {}) => {
      url = url.replace(/^\./, '');
      const body = options.body ? JSON.parse(options.body) : null;
      return handle(url, body);
    }
  };
  const originals = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  await import('../public/app.js?' + hash.slice(1) + '-copy');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 6; i++) await tick();
  return { root, copied, tick };
}
const ok = data => ({ ok: true, status: 200, json: async () => data });
const emptyDesk = extra => ok({
  projects: [], sources: [], tasks: [], reports: [], queries: [], dispatches: [],
  studio: { canRunAgents: true, canChatBots: true, canEditWorkflowGraph: true, agents: [], workflows: [], ...extra.studio },
  egg: { cli: 'codex', choices: [{ id: 'codex', label: 'Codex CLI', available: true }] },
  ...extra
});

test('studio delete confirmation copies the Bot name and shows 已复制', async t => {
  const flow = { id: 'w-temp', name: '临时复制工作流', description: '只用于测试', agentNodes: [], updated_at: '2026-12-02T06:00:00Z' };
  const { root, copied, tick } = await mount(t, {
    hash: '#overview',
    fetch: (url, body) => {
      if (url === '/api/desk') return emptyDesk({ studio: { workflows: [flow], agents: [{ id: 'egg', name: 'Egg Bot', builtin: true, provider: 'codex', description: '', updated_at: '2026-11-30T00:00:00Z' }] } });
      if (url === '/api/studio/delete-preview' && body.kind === 'workflow' && body.id === flow.id)
        return ok({ kind: 'workflow', id: flow.id, name: flow.name, blockers: [], rules: [], workflows: [], references: [], history: { runs: 0, nodeRecords: 0, chatTurns: 0 } });
      throw new Error('unexpected request ' + url);
    }
  });
  const card = root.findAll('.studio-card').find(item => item.findAll('strong').some(s => s.textContent === flow.name));
  assert.ok(card, 'the workflow card is on the page');
  card.findAll('button').find(b => b.getAttribute('aria-label') === '更多操作').emit('click');
  const menu = root.findAll('.card-menu')[0];
  assert.ok(menu, 'the card menu is on the page');
  menu.findAll('button').find(b => b.textContent === '删除').emit('click');
  for (let i = 0; i < 5; i++) await tick();
  const dialog = root.findAll('#dialog-content')[0];
  assert.match(dialog.textContent, /再输入一遍名称「临时复制工作流」以确认/);
  const copy = dialog.findAll('button').find(b => b.textContent === '复制');
  assert.ok(copy, 'a 复制 button sits next to the name');
  await copy.emit('click');
  await tick();
  assert.deepEqual(copied, ['临时复制工作流']);
  assert.equal(copy.textContent, '已复制');
});

test('plugin delete confirmation copies the plugin id and shows 已复制', async t => {
  const plugin = { id: 'demo', name: '演示插件', version: '0.1.0', state: 'ok', enabled: true, manifest: 'D:/p/plugin.json',
    digest: 'a'.repeat(64), tools: ['demo.run'], usedBy: [], description: '' };
  const { root, copied, tick } = await mount(t, {
    hash: '#plugins',
    fetch: url => {
      if (url === '/api/desk') return emptyDesk({});
      if (url === '/api/plugins') return ok({ plugins: [plugin] });
      throw new Error('unexpected request ' + url);
    }
  });
  const card = root.findAll('.plugin-card')[0];
  assert.ok(card);
  card.findAll('button').find(b => b.textContent === '删除').emit('click');
  await tick();
  const dialog = root.findAll('#dialog-content')[0];
  assert.match(dialog.textContent, /输入插件 id「demo」/);
  const copy = dialog.findAll('button').find(b => b.textContent === '复制');
  assert.ok(copy, 'a 复制 button sits next to the plugin id');
  await copy.emit('click');
  await tick();
  assert.deepEqual(copied, ['demo']);
  assert.equal(copy.textContent, '已复制');
});
