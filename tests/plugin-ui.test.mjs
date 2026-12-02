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

test('plugin page lists plugins, shows detail and warns before disabling a plugin in use', async t => {
  const root = new Element('body');
  for (const id of ['view', 'dialog', 'dialog-title', 'dialog-content', 'dialog-error', 'message', 'source-brief', 'unread', 'sync', 'workflow-dialog', 'workflow-content']) {
    const child = new Element('div'); child.setAttribute('id', id); root.append(child);
  }
  const nav = new Element('a'); nav.dataset.nav = 'plugins'; nav.setAttribute('data-nav', 'plugins'); root.append(nav);
  const usedBy = [{ kind: 'workflow', id: 'w', name: '选题写稿', node: '采集', toolId: 'demo.run' }];
  const plugin = { id: 'demo', name: '演示插件', version: '0.1.0', state: 'ok', enabled: true, manifest: 'D:/p/plugin.json',
    digest: 'a'.repeat(64), tools: ['demo.run'], usedBy, description: '' };
  const tool = { id: 'demo.run', name: '采集', description: '', sideEffect: 'local-write', timeoutMs: 60000,
    inputs: [{ name: 'topic_id', type: 'string', required: true, maxChars: 50, source: 'tool' }],
    outputs: [{ name: 'status', type: 'string', required: true }],
    permissions: { read: ['D:/p'], write: ['D:/p/out'], network: ['*'], networkNote: '', spawn: [] } };
  const requests = [];
  const replacements = {
    Node: Element, location: { hash: '#plugins' },
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.findAll('[name="' + name + '"]')[0]?.value ?? null; } },
    window: { addEventListener() {} },
    document: { createElement: tag => new Element(tag), querySelector: s => root.findAll(s)[0], querySelectorAll: s => root.findAll(s) },
    setInterval: () => 0, setTimeout: () => 0,
    fetch: async (url, options = {}) => {
      url = url.replace(/^\./, '');
      const body = options.body ? JSON.parse(options.body) : null;
      requests.push({ url, body });
      const ok = data => ({ ok: true, status: 200, json: async () => data });
      if (url === '/api/desk') return ok({ projects: [], sources: [], tasks: [], reports: [], queries: [], dispatches: [], studio: { agents: [], workflows: [] } });
      if (url === '/api/plugins') return ok({ plugins: [plugin] });
      if (url === '/api/plugins/detail?id=demo') return ok({ ...plugin, registeredAt: '2026-12-02T02:00:00Z', currentDigest: plugin.digest,
        package: { command: 'node x', packageRoot: 'D:/p', digest: plugin.digest, files: ['plugin.json'], env: [], tools: [tool] },
        logs: [{ at: '2026-12-02T02:23:30Z', tool: 'demo.run', runId: 'r1', version: '0.1.0', durationMs: 2500, exitCode: 0, timedOut: false, result: '已完成', stderrTail: '' }] });
      if (url === '/api/plugins/state') return ok({ plugin: { ...plugin, enabled: false } });
      throw new Error('unexpected request ' + url);
    }
  };
  const originals = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  await import('../public/app.js?plugins');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 5; i++) await tick();
  const view = root.findAll('#view')[0], dialogContent = root.findAll('#dialog-content')[0];
  assert.match(view.textContent, /演示插件 · demo/);
  assert.match(view.textContent, /来源：D:\/p\/plugin\.json/);
  assert.match(view.textContent, /包摘要：aaaaaaaaaaaa…/);
  assert.match(view.textContent, /使用中：选题写稿/);
  assert.doesNotMatch(view.textContent, /false/);
  assert.equal(nav.getAttribute('aria-current'), 'page');
  const card = view.findAll('.plugin-card')[0];
  assert.ok(card, 'each plugin is a card');
  assert.deepEqual(card.findAll('button').map(b => b.textContent), ['详情', '停用', '删除']);
  assert.ok(card.textContent.indexOf('停用') < card.textContent.indexOf('来源：'), '停用/删除 sit in the card header, above the path');
  const buttons = () => view.findAll('button');
  buttons().find(b => b.textContent === '详情').emit('click');
  for (let i = 0; i < 3; i++) await tick();
  assert.ok(dialogContent.findAll('button').some(b => b.textContent === '停用'));
  assert.ok(dialogContent.findAll('button').some(b => b.textContent === '删除'));
  assert.ok(dialogContent.textContent.indexOf('删除') < dialogContent.textContent.indexOf('最近调用'), 'detail actions stay at the top');
  assert.match(dialogContent.textContent, /入 topic_id · string · 必填 · ≤50 字 · 来源 tool/);
  assert.match(dialogContent.textContent, /写：D:\/p\/out/);
  assert.match(dialogContent.textContent, /联网：\*/);
  assert.match(dialogContent.textContent, /最近调用[\s\S]*demo\.run[\s\S]*成功/);
  buttons().find(b => b.textContent === '停用').emit('click');
  assert.match(dialogContent.textContent, /下面这些正在使用这个插件：[\s\S]*选题写稿/);
  assert.equal(requests.some(r => r.url === '/api/plugins/state'), false, 'nothing is written before confirming');
  const form = dialogContent.findAll('form')[0];
  form.findAll('[name="ack"]')[0].value = 'on';
  await form.emit('submit');
  const sent = requests.find(r => r.url === '/api/plugins/state').body;
  assert.deepEqual(sent, { id: 'demo', enabled: false, confirmed: true, acknowledgeUsage: true });
});
