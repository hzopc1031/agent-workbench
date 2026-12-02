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

test('studio separates created workflows from global Agents and opens each referenced node', async t => {
  const root = new Element('body');
  for (const id of ['view', 'dialog', 'dialog-title', 'dialog-content', 'dialog-error', 'message', 'source-brief', 'unread', 'sync', 'workflow-dialog', 'workflow-content']) {
    const child = new Element('div');
    child.setAttribute('id', id);
    root.append(child);
  }
  const main = new Element('main');
  main.className = 'main';
  root.append(main);
  const history = { id: 'prior', input: '隔离历史', created_at: '2026-11-30T12:00:00.000Z' };
  const latest = { id: 'fresh', input: '还有什么没做？', created_at: '2026-11-30T12:03:00.000Z' };
  const sources = [{ agent: 'dsh', state: 'partial', note: '示例来源' }];
  const projects = [
    { id: 'p1', name: '阿尔法', cwd: 'D:/Alpha', links: [{ agent: 'dsh' }] },
    { id: 'p2', name: '贝塔', cwd: 'D:/Beta', links: [{ agent: 'codex' }] }
  ];
  const result = { projects: [], counts: { matches: 0, unknown: 0 }, sources, mode: '查看未完成任务' };
  const globalNode = { id: 'a1', name: '进度巡查', provider: 'dsh', cli: 'codex', description: '可跨工作流', reference_count: 2 };
  const egg = { id: 'egg', name: 'Egg Bot', provider: 'codex', description: '', reference_count: 0, builtin: true };
  const workflow = { id: 'w1', name: '收尾', description: '', agentNodes: [globalNode], updated_at: '2026-11-30T12:00:00Z' };
  const recentWorkflow = { ...workflow, id: 'w2', name: '巡查', updated_at: '2026-11-30T12:02:00Z' };
  const cliChoices = [{ id: 'codex', label: 'Codex CLI', available: true, executable: 'D:/Tools/codex.exe' },
    { id: 'dsh', label: 'DSH CLI', available: true }];
  const desk = { projects, sources, tasks: [], reports: [], queries: [history], dispatches: [],
    studio: { canRunAgents: true, agents: [globalNode, egg], workflows: [workflow, recentWorkflow] },
    egg: { cli: 'codex', choices: cliChoices } };
  const requests = [];
  const receivedInChat = [{ id: 'autoloop/8', role: 'bot', label: '手动运行 · #8', state: 'done',
    text: '完整输出 [X 原帖](https://x.com/example/status/1)' }];
  const location = { hash: '' };
  const publicRoot = 'https://workbench.example/agents/';
  const listeners = new Map();
  const replacements = {
    Node: Element, location,
    FormData: class {
      constructor(form) { this.form = form; }
      get(name) { return this.form.findAll('[name="' + name + '"]')[0]?.value ?? null; }
    },
    window: { addEventListener: (name, handler) => listeners.set(name, handler) },
    document: {
      createElement: tag => new Element(tag),
      querySelector: selector => {
        const [first, child] = selector.split(' ');
        const parent = root.findAll(first)[0];
        return child ? parent?.findAll(child)[0] : parent;
      },
      querySelectorAll: selector => root.findAll(selector),
      getElementById: id => root.findAll('#' + id)[0]
    },
    setInterval: () => 0,
    setTimeout: () => 0,
    fetch: async (url, options) => {
      const resolved = new URL(url, publicRoot);
      assert.ok(resolved.href.startsWith(publicRoot), 'requests must stay under the gateway prefix');
      url = '/' + resolved.href.slice(publicRoot.length);
      const body = options.body ? JSON.parse(options.body) : null;
      requests.push({ url, body });
      if (url === '/api/studio/pin') return { ok: true, json: async () => ({
        ...body, pinned_at: body.pinned ? '2026-11-30T12:05:00.000Z' : null
      }) };
      if (url === '/api/studio/egg/settings') {
        desk.egg = { cli: body.cli, choices: cliChoices };
        return { ok: true, json: async () => desk.egg };
      }
      if (url === '/api/cli/directory') {
        desk.egg.choices = desk.egg.choices.map(cli => cli.id === body.cli
          ? { ...cli, directory: body.directory, executable: body.directory + '/codex.exe' } : cli);
        return { ok: true, json: async () => desk.egg };
      }
      if (url === '/api/desk') return { ok: true, json: async () => desk };
      if (url === '/api/studio/run?id=a1') return { ok: true, json: async () => ({ run: null }) };
      if (url === '/api/studio/run') return { ok: true, json: async () => ({ state: 'finished', output: '任务结果' }) };
      if (url === '/api/autoloop/action') {
        if (body.reason === '从 Bot 会话运行') receivedInChat.push({ id: 'autoloop/42', role: 'bot', label: '手动运行 · #42', state: 'queued' });
        return { ok: true, json: async () => ({ event: 7, run: 42 }) };
      }
      if (url === '/api/autoloop') return { ok: true, json: async () => ({ online: true, configuration: { rules: [] } }) };
      if (url === '/api/studio/conversation?kind=agent&id=a1') return { ok: true, json: async () => ({ active: false, messages: receivedInChat }) };
      if (url === '/api/studio/conversation?kind=workflow&id=w1') return { ok: true, json: async () => ({ active: false, messages: desk.studio.canEditWorkflowGraph
        ? [{ id: 'native/1', role: 'bot', state: 'done', label: '自动运行', text: '汇合结果', hasNodes: true }] : [] }) };
      if (url === '/api/studio/workflow-nodes?id=w1&run=native%2F1') return { ok: true, json: async () => ({ nodes: [
        { id: 'step-1', name: '起点', state: 'finished', output: '第一个输出' },
        { id: 'step-2', name: '第二步', state: 'finished', output: '第二个输出' }
      ] }) };
      if (url === '/api/studio/workflows') return { ok: true, json: async () => ({ ...workflow, ...body }) };
      if (url === '/api/query' && body) return { ok: true, json: async () => ({ ...latest, result }) };
      if (url === '/api/query?id=prior') return { ok: true, json: async () => ({ ...history, result }) };
      throw new Error('unexpected request ' + url);
    }
  };
  const originals = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  await import('../public/app.js');
  const by = selector => root.findAll(selector)[0];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(root.findAll('.studio-card').length, 2);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'a1');
  assert.match(by('[data-studio-id="egg"]').textContent, /Egg Bot/);
  assert.ok(by('.avatar-egg'));
  assert.ok(by('[aria-label="运行 进度巡查"]'));
  by('[aria-label="运行 进度巡查"]').emit('click');
  assert.equal(by('#dialog-title').textContent, '进度巡查');
  assert.match(by('#dialog-content').textContent, /Codex CLI.*D:\/Tools\/codex\.exe/);
  assert.equal(by('[name="name"]').value, '进度巡查');
  assert.doesNotMatch(by('#dialog-content').textContent, /编辑 Agent/);
  by('[name="prompt"]').value = '整理正文';
  await by('#dialog-content').findAll('form').find(form => form.findAll('[name="prompt"]').length).emit('submit');
  assert.match(by('#agent-run-result').textContent, /任务结果/);
  assert.equal(requests.find(request => request.url === '/api/studio/run').body.agentId, 'a1');
  by('#dialog').close();
  desk.studio.botRules = [{ botKind: 'agent', botId: 'a1', name: '整点巡查', when: { cron: '0 * * * *' } }];
  listeners.get('hashchange')();
  by('[aria-label="运行 进度巡查"]').emit('click');
  await tick();
  assert.equal(by('#dialog').open, false);
  assert.deepEqual(requests.find(request => request.url === '/api/autoloop/action').body,
    { target: 'rule', action: 'run', id: '整点巡查', confirmed: true, reason: '从工作室卡片运行' });
  assert.match(by('#message').textContent, /已入队 · 轮次 #42/);
  by('[data-studio-id="egg"]').emit('click');
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.match(by('#dialog-content').textContent, /描述要创建的 Agent 或工作流/);
  assert.ok(by('#dialog-content').findAll('.chip').length >= 3);
  const eggButton = label => by('#dialog-content').findAll('button').find(button => button.textContent === label);
  assert.ok(eggButton('生成并创建'));
  by('[name="prompt"]').value = '保留这一条草稿';
  eggButton('配置 CLI').emit('click');
  assert.equal(by('#dialog-title').textContent, '配置 Egg Bot 的 CLI');
  assert.equal(by('[name="cli"]').value, 'codex');
  by('[name="cli"]').value = 'dsh';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.equal(by('[name="prompt"]').value, '保留这一条草稿');
  assert.match(by('#dialog-content').textContent, /生成 CLI · DSH CLI/);
  assert.match(by('[data-studio-id="egg"]').textContent, /DSH CLI/);
  assert.deepEqual(requests.find(request => request.url === '/api/studio/egg/settings')?.body, { cli: 'dsh' });
  by('#dialog').close();
  const agentGallery = by('#studio-gallery');
  assert.equal(by('[aria-label="置顶 Egg Bot"]').getAttribute('aria-pressed'), 'false');
  await by('[aria-label="置顶 Egg Bot"]').emit('click');
  assert.equal(by('#studio-gallery'), agentGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'egg');
  assert.equal(by('.studio-pin-state').textContent, '已置顶');
  assert.equal(by('[aria-label="取消置顶 Egg Bot"]').getAttribute('aria-pressed'), 'true');
  await by('[aria-label="取消置顶 Egg Bot"]').emit('click');
  assert.equal(by('#studio-gallery'), agentGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'a1');
  assert.equal(by('.studio-pin-state'), undefined);
  by('#view').findAll('button').find(button => button.textContent === '新建 Bot').emit('click');
  assert.equal(by('#dialog-title').textContent, '新建 Bot');
  assert.equal(root.findAll('.project-type-choice').length, 2);
  by('.project-type-choice').emit('click');
  assert.equal(by('#dialog-title').textContent, '新建 Agent 项目');
  assert.equal(by('[name="cli"]').value, 'codex');
  by('#dialog').close();
  assert.equal(root.findAll('.flow-node').length, 0);
  assert.match(by('[data-studio-id="a1"]').textContent, /2 个工作流引用/);
  by('[data-studio-kind="workflow"]').emit('click');
  assert.ok(by('.workflow-icon'));
  const workflowGallery = by('#studio-gallery');
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w2');
  await by('[aria-label="置顶 收尾"]').emit('click');
  assert.equal(by('#studio-gallery'), workflowGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w1');
  assert.equal(by('.studio-pin-state').textContent, '已置顶');
  await by('[aria-label="取消置顶 收尾"]').emit('click');
  assert.equal(by('#studio-gallery'), workflowGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w2');
  by('[data-studio-id="w1"]').emit('click');
  assert.equal(by('#workflow-title').textContent, '收尾');
  root.findAll('.flow-node')[1].emit('click');
  assert.equal(by('#inspector-heading').textContent, '进度巡查');
  assert.match(by('.inspector-body').textContent, /可跨工作流/);
  by('#workflow-dialog').close();

  by('#builtin-query').emit('click');
  assert.equal(by('#workflow-dialog').open, true);
  assert.equal(root.findAll('.flow-node').length, 3);
  assert.equal(root.findAll('.edge').length, 2);
  assert.ok(by('.inspector-idle'));
  by('[aria-label="放大画布"]').emit('click');
  assert.equal(by('#canvas-zoom').textContent, '115%');
  root.findAll('.flow-node')[0].emit('click');
  assert.equal(by('#inspector-heading').textContent, '问题与范围');

  const scope = by('[aria-label="查询工作目录"]');
  scope.value = 'p1';
  scope.emit('change');
  assert.equal(by('#flow-project-scope').textContent, '阿尔法');

  const agent = by('[aria-label="查询 Agent"]');
  agent.value = 'dsh';
  agent.emit('change');
  assert.equal(by('#flow-agent-scope').textContent, 'DSH');
  by('.chip').emit('click');
  by('#inquiry-form').emit('submit');
  assert.equal(by('#inspector-heading').textContent, 'Agent 来源');
  await tick();
  assert.equal(by('#inspector-heading').textContent, '运行结果');
  assert.deepEqual(requests.find(request => request.url === '/api/query' && request.body)?.body,
    { question: latest.input, projectId: 'p1', agent: 'dsh' });
  assert.equal(by('.result-question').textContent, latest.input);

  by('#workflow-dialog').close();
  assert.equal(by('#workflow-dialog').open, false);
  location.hash = '#runs';
  listeners.get('hashchange')();
  by('.link-button').emit('click');
  await tick();
  assert.equal(by('#workflow-dialog').open, true);
  assert.equal(by('.result-question').textContent, history.input);

  location.hash = '#projects';
  listeners.get('hashchange')();
  assert.equal(root.findAll('.studio-card').length, 2);
  assert.equal(root.findAll('.project-card').length, 0);
  location.hash = '#directories';
  listeners.get('hashchange')();
  assert.equal(root.findAll('.project-card').length, 2);
  const search = by('[aria-label="搜索目录"]');
  search.value = 'Beta';
  search.emit('input');
  assert.equal(root.findAll('.project-card').length, 1);
  assert.equal(by('.project-card').attributes.get('href'), '#directories/p2');
  location.hash = '#projects/p2';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, '贝塔');

  location.hash = '#cli';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, 'CLI 设置');
  by('.cli-settings').findAll('button')[0].emit('click');
  assert.equal(by('#dialog-title').textContent, 'Codex CLI 安装目录');
  by('[name="directory"]').value = 'D:/Codex Tools';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(by('#dialog').open, false);
  assert.match(by('.cli-settings').textContent, /D:\/Codex Tools\/codex.exe/);
  assert.deepEqual(requests.find(request => request.url === '/api/cli/directory')?.body,
    { cli: 'codex', directory: 'D:/Codex Tools' });

  desk.studio.canChatBots = true;
  desk.autoloop = { online: true };
  location.hash = '#overview';
  listeners.get('hashchange')();
  by('[data-studio-kind="agent"]').emit('click');
  assert.equal(by('[aria-label="运行 进度巡查"]'), undefined);
  by('[aria-label="编辑 进度巡查"]').emit('click');
  assert.equal(by('[name="name"]').value, '进度巡查');
  assert.equal(by('[name="cli"]').value, 'codex');
  assert.ok(by('#bot-schedule-preview').findAll('button').some(item => item.textContent === '定时规则'));
  assert.ok(by('#dialog-content').findAll('button').some(item => item.textContent === '删除 Bot'));
  assert.equal(by('#bot-conversation-thread'), undefined);
  by('#dialog').close();
  by('[aria-label="编辑 Egg Bot"]').emit('click');
  assert.equal(by('#dialog-title').textContent, '配置 Egg Bot 的 CLI');
  by('#dialog').close();
  by('[data-studio-id="a1"]').emit('click');
  await tick();
  assert.equal(location.hash, '#overview');
  assert.equal(by('#bot-conversation-thread').textContent.includes('完整输出'), true);
  assert.ok(by('.bot-chat-toolbar'));
  assert.ok(by('.chat-search-input'));
  assert.ok(by('.chat-export-btn'));
  assert.equal(root.findAll('.chat-filter-pill').length, 4);
  assert.ok(by('.chat-copy-btn'));
  assert.ok(by('[href="https://x.com/example/status/1"]'));
  assert.ok(!by('#dialog-content').findAll('button').some(item => item.textContent === '设置'));
  const startRule = by('#dialog-content').findAll('button').find(item => item.textContent === '运行预设任务');
  await startRule.emit('click');
  assert.match(by('#bot-conversation-thread').textContent, /手动运行 · #42.*排队/);
  by('#dialog').close();

  desk.conversations = [{
    bot_kind: 'agent', bot_id: 'a1', bot_name: '进度巡查', cli: 'codex', model: 'gpt-6.2-sol',
    turns: 3, last_at: '2026-12-02T10:00:00Z', last_prompt: '汇总最近阻塞项', last_output: '已汇总', last_state: 'finished', last_source: 'chat'
  }];
  location.hash = '#runs';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, '历史中心');
  assert.equal(root.findAll('.conv-history-card').length, 1);
  assert.match(by('.conv-history-card').textContent, /进度巡查.*汇总最近阻塞项/);
  location.hash = '#reports';
  listeners.get('hashchange')();
  assert.equal(root.findAll('.kpi-card').length, 5);
  location.hash = '#overview';
  listeners.get('hashchange')();

  by('[data-studio-kind="workflow"]').emit('click');
  by('[aria-label="编辑 收尾"]').emit('click');
  assert.equal(by('#dialog-title').textContent, '配置工作流');
  assert.equal(by('[name="name"]').value, '收尾');
  assert.ok(by('#dialog-content').findAll('button').some(item => item.textContent === '定时规则'));
  by('#dialog-content').findAll('button').find(item => item.textContent === '打开画布').emit('click');
  assert.equal(by('#workflow-title').textContent, '收尾');
  by('#workflow-dialog').close();
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  assert.equal(by('#dialog-title').textContent, '收尾');
  assert.ok(by('#bot-conversation-thread'));
  by('#dialog').close();

  desk.studio.canEditWorkflowGraph = true;
  workflow.graph = { nodes: [{ id: 'step-1', agentId: globalNode.id, name: '起点', x: 24, y: 24 }], edges: [] };
  by('[data-studio-kind="workflow"]').emit('click');
  by('[aria-label="编辑 收尾"]').emit('click');
  assert.equal(by('#workflow-dialog').open, true);
  assert.ok(by('[aria-label="工作流编排画布"]'));
  by('[aria-label="移动 起点"]').emit('keydown', { key: 'ArrowDown' });
  assert.equal(by('.graph-node').style.top, '44px');
  by('[aria-label="要添加的 Agent"]').value = globalNode.id;
  by('.graph-workspace').findAll('button').find(item => item.textContent === '添加节点').emit('click');
  by('[aria-label="上游节点"]').value = 'step-1';
  by('.graph-inspector').findAll('button').find(item => item.textContent === '连接').emit('click');
  assert.doesNotMatch(by('.graph-inspector').textContent, /false/);
  by('[name="node-instructions"]').value = '汇总前一步';
  by('[name="node-instructions"]').emit('input');
  await by('.graph-form').emit('submit');
  const savedGraph = requests.find(request => request.url === '/api/studio/workflows').body.graph;
  assert.equal(savedGraph.nodes[0].y, 44);
  assert.equal(savedGraph.nodes[1].instructions, '汇总前一步');
  assert.deepEqual(savedGraph.edges, [{ from: 'step-1', to: savedGraph.nodes[1].id }]);
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  by('.workflow-node-outputs').open = true;
  by('.workflow-node-outputs').emit('toggle');
  await tick();
  assert.match(by('.workflow-node-outputs').textContent, /第一个输出.*第二个输出/);
  assert.ok(by('.graph-workspace').findAll('button').some(item => item.textContent === '自动排版'));
  assert.ok(by('.wf-palette-item'));
  assert.ok(by('.wf-dock'));
  assert.ok(by('.wf-minimap'));
  assert.ok(by('.wf-port-out'));
  assert.ok(by('.wf-quick-add'));
  assert.ok(by('.wf-run-btn'));
  assert.equal(by('.tab-count')?.textContent !== undefined, true);
  by('#dialog').close();
  location.hash = '#guide';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, '使用指南');
  assert.match(by('#view').textContent, /Antigravity \(AGY\)/);
});
