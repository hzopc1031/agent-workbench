import assert from 'node:assert/strict';
import { test } from 'node:test';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.tagName = tag;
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
    if (name === 'class') this.className = String(value);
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
  const workflow = { id: 'w1', name: '收尾', description: '归档尾项', agentNodes: [globalNode], updated_at: '2026-11-30T12:00:00Z' };
  const recentWorkflow = { ...workflow, id: 'w2', name: '巡查', updated_at: '2026-11-30T12:02:00Z' };
  const cliChoices = [{ id: 'codex', label: 'Codex CLI', available: true, executable: 'D:/Tools/codex.exe' },
    { id: 'dsh', label: 'DSH CLI', available: true }];
  const scheduled = { botKind: 'workflow', botId: 'w1', name: '白天巡查', when: { cron: '0 8-20/2 * * *' } };
  const desk = { projects, sources, tasks: [], reports: [], queries: [history], dispatches: [],
    studio: { canRunAgents: true, canViewEggHistory: true, agents: [globalNode, egg], workflows: [workflow, recentWorkflow],
      scheduleTimezone: 'Asia/Shanghai', botRules: [scheduled] },
    egg: { cli: 'codex', choices: cliChoices } };
  const requests = [];
  const eggTurns = [];
  let workflowRun, nodeTestRun, nodeTestRequest, receiptRequest, pinError, workflowSaveError, deskUnavailable;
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
      *[Symbol.iterator]() {
        for (const field of this.form.findAll('[name]')) yield [field.getAttribute('name'),field.value];
      }
    },
    window: { addEventListener: (name, handler) => listeners.set(name, handler) },
    document: {
      createElement: tag => new Element(tag),
      createElementNS: (_namespace, tag) => new Element(tag),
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
      if (url === '/api/studio/pin') return pinError ? { ok: false, json: async () => ({ error: pinError }) }
        : { ok: true, json: async () => ({ ...body, pinned_at: body.pinned ? '2026-11-30T12:05:00.000Z' : null }) };
      if (url === '/api/studio/egg/history') return { ok: true, json: async () => ({ entries: [...eggTurns].reverse(), next: null }) };
      if (url === '/api/studio/egg') {
        const consulted = desk.studio.canConsultEgg;
        const clarify = !consulted && !body.replyTo;
        const reply = consulted ? '可以按进度和阻塞分组。' : clarify ? '请补充输出格式。' : '已创建「进度巡查」。';
        const result = consulted ? {kind:'answer',message:reply,reviewedSkills:['weekly-review']} : clarify ? null : { kind: 'agent', cli: 'dsh', project: globalNode };
        eggTurns.push({ id: body.id, reply_to: body.replyTo, seq: eggTurns.length + 1, cli: body.cli, prompt: body.prompt,
          state: consulted ? 'answered' : clarify ? 'clarify' : 'created', reply, result });
        return { ok: !clarify, json: async () => result ?? { error: reply } };
      }
      if (url === '/api/studio/egg/settings') {
        desk.egg = { cli: body.cli, choices: cliChoices };
        return { ok: true, json: async () => desk.egg };
      }
      if (url === '/api/cli/directory') {
        desk.egg.choices = desk.egg.choices.map(cli => cli.id === body.cli
          ? { ...cli, directory: body.directory, executable: body.directory + '/codex.exe' } : cli);
        return { ok: true, json: async () => desk.egg };
      }
      if (url === '/api/desk') {
        if (deskUnavailable) throw new TypeError('工作室列表暂不可用');
        return { ok: true, json: async () => desk };
      }
      if (url === '/api/cli/default') {
        desk.studio.defaultCli = body.cli;
        return { ok: true, json: async () => body };
      }
      if (url === '/api/studio/skills') return { ok: true, json: async () => ({ skills: [
        { name: 'weekly-review' }, { name: 'format-note' }
      ] }) };
      if (url === '/api/studio/agents') return { ok:true, json:async () => ({...globalNode,...body}) };
      if (url === '/api/studio/run?id=a1') return { ok: true, json: async () => ({ run: null }) };
      if (url === '/api/studio/run') return { ok: true, json: async () => ({ state: 'finished', output: '任务结果' }) };
      if (url === '/api/autoloop/action') {
        if (body.reason === '从 Bot 会话运行') receivedInChat.push({ id: 'autoloop/42', role: 'bot', label: '手动运行 · #42', state: 'queued' });
        return { ok: true, json: async () => ({ event: 7, run: 42 }) };
      }
      if (url === '/api/autoloop') return { ok: true, json: async () => ({ online: true, configuration: { rules: [] } }) };
      if (url === '/api/studio/conversation?kind=agent&id=a1') return { ok: true, json: async () => ({ active: false, messages: receivedInChat }) };
      if (url === '/api/studio/conversation' && body.preset) {
        receivedInChat.push({ id: body.id + '/bot', role: 'bot', label: '对话回复', state: 'finished', text: '预设采集结果' });
        return { ok: true, json: async () => ({ id: body.id, state: 'finished' }) };
      }
      if (url === '/api/studio/workflow-run') {
        workflowRun = { id: body.id + '/bot', label: '手动运行', state: 'running', at: '2026-11-30T12:05:00Z' };
        return { ok: true, json: async () => ({ id: body.id, state: 'running' }) };
      }
      if (url === '/api/studio/workflow-node-run') {
        nodeTestRequest = body;
        return { ok: true, json: async () => ({ id: body.id, state: 'running' }) };
      }
      if (url === '/api/studio/workflow-node-receipt') {
        receiptRequest = body;
        return {ok:true,json:async () => ({node:{id:body.nodeId, name:'第二步',state:'finished',
          input:'手动输入',output:'历史输出 · 原草稿全文已核实',priorOutput:'原回执待核验'}})};
      }
      if (url.startsWith('/api/studio/workflow-node-history?id=w1&node=')) {
        const params = new URLSearchParams(url.split('?')[1]);
        const second = params.get('node') !== 'step-1', earlier = params.has('cursor');
        const entry = (id, label, at, input, output) => ({ id, label, at, node: { id: params.get('node'),
          name: second ? '第二步' : '起点', state: 'finished', input, output,
          ...(second && id === 'manual/2' && (receiptRequest
            ? {output:output + ' · 原草稿全文已核实',priorOutput:'原回执待核验'} : {canVerifyReceipt:true,state:'failed'})) } });
        return { ok: true, json: async () => earlier
          ? { entries: [entry('manual/3', '手动消息', '2026-11-30T10:00:00Z', '更早输入', '更早输出')], next: null }
          : { entries: [entry('native/1', '自动运行', '2026-11-30T12:00:00Z', '定时输入', second ? '第二个输出' : '第一个输出'),
            entry('manual/2', '手动消息', '2026-11-30T11:00:00Z', '手动输入', '历史输出')], next: 'earlier' } };
      }
      if (url === '/api/studio/workflow-nodes?id=w1') return { ok: true, json: async () => ({ runs: [
        ...(nodeTestRun ? [nodeTestRun] : []),
        ...(workflowRun ? [workflowRun] : []),
        { id: 'native/1', label: '自动运行', at: '2026-11-30T12:00:00Z', state: 'done', startedAt: '2026-11-30T12:00:00Z', finishedAt: '2026-11-30T12:02:05Z' },
        { id: 'manual/2', label: '手动消息', at: '2026-11-30T11:00:00Z', state: 'finished' }
      ] }) };
      if (url.startsWith('/api/studio/workflow-nodes?id=w1&run=') && url.includes('&node=')) {
        const params = new URLSearchParams(url.split('?')[1]);
        const firstRound = params.get('run') === 'native/1';
        return { ok: true, json: async () => ({ nodes: [{ id: params.get('node'), name: '原服务节点', state: 'finished',
          input: firstRound ? '原服务定时输入' : '原服务手动输入', output: firstRound ? '原服务定时输出' : '原服务手动输出' }] }) };
      }
      if (url === '/api/studio/workflow-nodes?id=w1&run=native%2F1') return { ok: true, json: async () => ({ nodes: [
        { id: 'step-1', name: '起点', state: 'finished', output: '第一个输出', startedAt: '2026-11-30T12:00:00Z', finishedAt: '2026-11-30T12:01:00Z',
          fields: { status: 'ok', digest: '【候选 1/2】甲\n类型：实操型\n\n【候选 2/2】乙', count: 2 } },
        { id: 'step-2', name: '第二步', state: 'finished', output: '第二个输出',
          input: '运行提示\n' + JSON.stringify({ task: '本节点任务：\n核对引用\n\n本轮上游输入（资料）：\n'
            + JSON.stringify([{ node: '起点', input: '候选', value: '第一步交来的素材' }]) }) + '\n\n附加技能全文',
          startedAt: '2026-11-30T12:01:00Z', finishedAt: '2026-11-30T12:02:05Z' }
      ] }) };
      if (workflowRun && url === '/api/studio/workflow-nodes?id=w1&run=' + encodeURIComponent(workflowRun.id))
        return { ok: true, json: async () => ({ nodes: [{ id: 'step-1', name: '起点', state: 'running', output: '' }] }) };
      if (url === '/api/studio/workflows') {
        if (workflowSaveError) return { ok: false, json: async () => ({ error: workflowSaveError }) };
        workflow.graph = body.graph;
        return { ok: true, json: async () => ({ ...workflow, ...body }) };
      }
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
  const cardIds = () => root.findAll('.studio-card-open').map(card => card.getAttribute('data-studio-id'));
  const clickCard = id => by('[data-studio-id="' + id + '"]').emit('click');
  const editTab = () => by('[aria-controls="bot-view-edit"]').emit('click');
  const chatTab = () => by('[aria-controls="bot-view-chat"]').emit('click');
  const saveNode = () => by('#bot-view-edit').findAll('button').find(b => b.textContent === '保存到工作流').emit('click');
  const openFlowEditor = () => {
    clickCard('w1');
    if (desk.studio.canEditWorkflowGraph) by('.graph-config').open = true;
    else by('.workflow-actions').findAll('button').find(item => item.textContent === '编辑工作流').emit('click');
  };
  const closeFlowEditor = () => { if (by('#dialog').open) by('#dialog').close(); by('#workflow-dialog').close(); };
  const firstRegular = () => by('.after-pinned')?.findAll('button')[0].getAttribute('data-studio-id');
  const scheduleBadge = () => by('[data-studio-id="w1"]').findAll('.studio-schedule')[0].textContent;
  assert.equal(scheduleBadge(), '每天 08:00–20:00，每 2 小时一次（北京时间）');
  for (const [cron, expected] of [
    ['30 8-19/3 * * 1-5', '周一至周五 08:30–17:30，每 3 小时一次'],
    ['0 8-10 * * *', '每天 08:00–10:00，每小时一次'],
    ['5 9,17 * * 0,7', '每周日 09:05、17:05'],
    ['@daily 08:30,11:30,15:00,17:30', '每天 08:30、11:30、15:00、17:30'],
    ['*/30 * * * *', '每 30 分钟一次'],
    ['*/25 * * * *', '每小时的 0、25、50 分'],
    ['5 7 1 * *', '每月 1 日 07:05'],
    ['0 0 1 * 1', '自定义定时（0 0 1 * 1）']
  ]) {
    scheduled.when = { cron };
    listeners.get('hashchange')();
    assert.equal(scheduleBadge(), expected + '（北京时间）');
  }
  scheduled.when = { source: 'local', types: ['topic.new'] };
  listeners.get('hashchange')();
  assert.equal(scheduleBadge(), '事件触发 · topic.new');
  const practiceRules = [
    { name: '上午和傍晚', when: { cron: '30 8,11,17 * * *' }, paused: true },
    { name: '下午', when: { cron: '0 15 * * *' } },
    { name: '收到事件', when: { source: 'local', types: ['topic.new'] } }
  ].map(rule => ({ ...rule, botKind: 'agent', botId: 'a1' }));
  desk.studio.botRules.push(...practiceRules);
  listeners.get('hashchange')();
  assert.deepEqual(by('[data-studio-id="a1"]').findAll('.studio-schedule').map(tag => tag.textContent), [
    '工作台规则已暂停 · 每天 08:30、11:30、17:30（北京时间）', '每天 15:00（北京时间）', '事件触发 · topic.new'
  ]);
  practiceRules[0].pauseReason = '迁移验收中，原三个任务保持运行';
  listeners.get('hashchange')();
  assert.match(by('[data-studio-id="a1"]').findAll('.studio-schedule')[0].textContent, /待切换到工作台/);
  desk.studio.botRules = [scheduled];
  scheduled.when = { cron: '0 8-20/2 * * *' };
  listeners.get('hashchange')();
  const allGallery = by('#studio-gallery');
  // One open button per card, plus 删除 on every card except the built-in Egg Bot.
  assert.ok(allGallery.findAll('.studio-card').every(card => card.findAll('.studio-card-open').length === 1));
  for (const card of allGallery.findAll('.studio-card')) {
    const id = card.findAll('.studio-card-open')[0].getAttribute('data-studio-id');
    assert.deepEqual(card.findAll('button').map(b => b.textContent === '删除'), id === 'egg' ? [false] : [false, true], id);
  }
  assert.equal(allGallery.findAll('.studio-pin').length, 0);
  assert.equal(by('[data-studio-kind="all"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(cardIds(), ['w2', 'w1', 'a1', 'egg']);
  assert.equal(by('[data-studio-id="a1"]').findAll('.studio-type-agent')[0].textContent, 'Agent');
  assert.equal(by('[data-studio-id="egg"]').findAll('.studio-type-agent')[0].textContent, 'Agent');
  assert.equal(by('[data-studio-id="w1"]').findAll('.studio-type-workflow')[0].textContent, '工作流');
  const studioSearch = by('[aria-label="搜索工作室"]');
  studioSearch.value = '巡查';
  studioSearch.emit('input');
  assert.deepEqual(cardIds(), ['w2', 'a1']);
  by('[data-studio-kind="agent"]').emit('click');
  assert.deepEqual(cardIds(), ['a1']);
  by('[data-studio-kind="workflow"]').emit('click');
  assert.deepEqual(cardIds(), ['w2']);
  by('[data-studio-kind="all"]').emit('click');
  assert.deepEqual(cardIds(), ['w2', 'a1']);
  assert.equal(by('#studio-gallery'), allGallery);
  assert.equal(by('[aria-label="搜索工作室"]'), studioSearch);
  studioSearch.value = '';
  studioSearch.emit('input');
  openFlowEditor();
  await by('[aria-label="置顶 收尾"]').emit('click');
  assert.deepEqual(cardIds(), ['w1', 'w2', 'a1', 'egg']);
  assert.deepEqual(requests.at(-1).body, { kind: 'workflow', id: 'w1', pinned: true });
  assert.equal(firstRegular(), 'w2');
  closeFlowEditor();
  clickCard('egg'); editTab();
  await by('[aria-label="置顶 Egg Bot"]').emit('click');
  assert.deepEqual(new Set(cardIds().slice(0, 2)), new Set(['egg', 'w1']));
  assert.equal(firstRegular(), 'w2');
  assert.deepEqual(requests.at(-1).body, { kind: 'agent', id: 'egg', pinned: true });
  await by('[aria-label="取消置顶 Egg Bot"]').emit('click');
  by('#dialog').close();
  openFlowEditor();
  await by('[aria-label="取消置顶 收尾"]').emit('click');
  assert.equal(firstRegular(), undefined);
  closeFlowEditor();
  by('[data-studio-kind="agent"]').emit('click');
  assert.equal(root.findAll('.studio-card').length, 2);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'a1');
  assert.match(by('[data-studio-id="egg"]').textContent, /Egg Bot/);
  assert.ok(by('.avatar-egg'));
  assert.equal(by('[aria-label="运行 进度巡查"]'), undefined);
  clickCard('a1');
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
  clickCard('a1');
  await tick();
  assert.equal(by('#dialog').open, true);
  assert.ok(!requests.some(request => request.url === '/api/autoloop/action'));
  by('#dialog').close();
  by('[data-studio-id="egg"]').emit('click');
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.match(by('#dialog-content').textContent, /描述要创建的 Agent 或工作流/);
  const eggButton = label => by('#dialog-content').findAll('button').find(button => button.textContent === label);
  assert.ok(eggButton('生成并创建'));
  by('[name="prompt"]').value = '保留这一条草稿';
  editTab();
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.equal(by('[name="cli"]').value, 'codex');
  by('[name="cli"]').value = 'dsh';
  await by('#egg-settings-form').emit('submit');
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.equal(by('[name="prompt"]').value, '保留这一条草稿');
  assert.match(by('#dialog-content').textContent, /生成 CLI · DSH CLI/);
  assert.match(by('[data-studio-id="egg"]').textContent, /DSH CLI/);
  assert.deepEqual(requests.find(request => request.url === '/api/studio/egg/settings')?.body, { cli: 'dsh' });
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.match(by('#egg-history').textContent, /保留这一条草稿.*请补充输出格式/s);
  by('#dialog').close();
  by('[data-studio-id="egg"]').emit('click');
  await tick();
  eggButton('回复这条提问').emit('click');
  by('[name="prompt"]').value = '按周汇总';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(by('#dialog-title').textContent, 'Egg Bot');
  assert.equal(by('[name="prompt"]').value, '');
  assert.equal(eggTurns[1].reply_to, eggTurns[0].id);
  assert.match(by('#egg-history').textContent, /按周汇总.*已创建「进度巡查」.*查看配置/s);
  assert.ok(by('#egg-history').findAll('.egg-result').length >= 1);
  assert.ok(by('#dialog-content').findAll('.egg-context').length === 1);
  by('#dialog').close();
  const agentGallery = by('#studio-gallery');
  clickCard('egg'); editTab();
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
  by('#dialog').close();
  by('#view').findAll('button').find(button => button.textContent === '新建 Bot').emit('click');
  assert.equal(by('#dialog-title').textContent, '新建 Bot');
  assert.equal(root.findAll('.project-type-choice').length, 2);
  by('.project-type-choice').emit('click');
  assert.equal(by('#dialog-title').textContent, '新建 Agent 项目');
  assert.equal(by('[name="cli"]').value, 'codex');
  by('#dialog').close();
  assert.equal(by('#view').findAll('.flow-node').length, 0);
  assert.equal(by('#workflow-dialog').open, false);
  assert.match(by('[data-studio-id="a1"]').textContent, /2 个工作流引用/);
  by('[data-studio-kind="workflow"]').emit('click');
  assert.ok(by('.workflow-icon'));
  const workflowGallery = by('#studio-gallery');
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w2');
  openFlowEditor();
  await by('[aria-label="置顶 收尾"]').emit('click');
  assert.equal(by('#studio-gallery'), workflowGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w1');
  assert.equal(by('.studio-pin-state').textContent, '已置顶');
  await by('[aria-label="取消置顶 收尾"]').emit('click');
  assert.equal(by('#studio-gallery'), workflowGallery);
  assert.equal(by('.studio-card-open').getAttribute('data-studio-id'), 'w2');
  closeFlowEditor();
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

  desk.studio.defaultCli = 'codex';
  desk.studio.canConfigureSkills = true;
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
  by('#view').findAll('button').find(item => item.textContent === '设置默认 CLI').emit('click');
  by('[name="default-cli"]').value = 'dsh';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.deepEqual(requests.find(request => request.url === '/api/cli/default').body, { cli: 'dsh' });
  assert.match(by('.cli-kpi').textContent, /默认执行 CLIDSH CLI/);

  desk.studio.canChatBots = true;
  desk.autoloop = { online: true };
  location.hash = '#overview';
  listeners.get('hashchange')();
  desk.studio.agentNodeExecution = true;
  by('#view').findAll('button').find(item => item.textContent === '新建 Bot').emit('click');
  by('.project-type-choice').emit('click');
  assert.equal(by('[name="cli"]').value, 'dsh');
  await tick();
  const skillList = by('.agent-skill-list');
  assert.match(skillList.textContent, /尚未配置技能/);
  assert.doesNotMatch(skillList.textContent, /weekly-review|format-note/);
  assert.ok(!requests.some(request => request.url === '/api/studio/skills'));
  const skillAddress = by('[aria-label="技能名称或路径"]');
  const addSkill = by('.agent-skill-address').findAll('button')[0];
  skillAddress.value = 'weekly-review';
  addSkill.emit('click');
  skillAddress.value = 'D:/我的技能/格式/SKILL.md';
  addSkill.emit('click');
  assert.match(skillList.textContent, /weekly-review.*D:\/我的技能\/格式\/SKILL\.md/);
  by('[name="name"]').value = '多技能 Agent';
  await by('#agent-settings-form').emit('submit');
  const agentSave = requests.findLast(request => request.url === '/api/studio/agents').body;
  assert.equal(agentSave.cli, 'dsh');
  assert.deepEqual(agentSave.execution.skills, ['weekly-review', 'D:/我的技能/格式/SKILL.md']);
  delete desk.studio.agentNodeExecution;
  delete desk.studio.canConfigureSkills;
  by('[data-studio-kind="agent"]').emit('click');
  assert.equal(by('[aria-label="运行 进度巡查"]'), undefined);
  clickCard('a1');
  const chatDraft = by('[aria-label="消息"]');
  chatDraft.value = '切换编辑后继续写';
  editTab();
  assert.equal(by('[name="name"]').value, '进度巡查');
  assert.equal(by('[name="cli"]').value, 'codex');
  assert.ok(by('#bot-schedule-preview').findAll('button').some(item => item.textContent === '定时规则'));
  assert.equal(by('#bot-view-chat').hidden, true);
  assert.equal(by('#bot-view-edit').hidden, false);
  const regularPin = by('#bot-view-edit').findAll('.studio-pin')[0];
  pinError = '保存置顶失败';
  await regularPin.emit('click');
  assert.equal(regularPin.disabled, false);
  assert.equal(regularPin.getAttribute('aria-pressed'), 'false');
  assert.match(by('#bot-view-edit').textContent, /保存置顶失败/);
  assert.equal(firstRegular(), undefined);
  pinError = '';
  await regularPin.emit('click');
  assert.equal(regularPin.getAttribute('aria-pressed'), 'true');
  assert.equal(firstRegular(), 'egg');
  await regularPin.emit('click');
  chatTab();
  assert.equal(by('#bot-view-edit').hidden, true);
  assert.equal(by('[aria-label="消息"]').value, '切换编辑后继续写');
  by('#dialog').close();
  clickCard('egg'); editTab();
  assert.ok(by('#egg-settings-form'));
  by('#dialog').close();
  by('[data-studio-id="a1"]').emit('click');
  await tick();
  assert.equal(location.hash, '#overview');
  assert.match(by('#bot-conversation-thread').textContent, /手动运行 · #8.*完整输出/);
  assert.ok(by('#bot-conversation-thread').findAll('.badge').some(item => item.textContent === '已完成'));
  assert.ok(by('[href="https://x.com/example/status/1"]'));
  assert.ok(!by('#dialog-content').findAll('button').some(item => item.textContent === '设置'));
  const startRule = by('#dialog-content').findAll('button').find(item => item.textContent === '运行预设任务');
  await startRule.emit('click');
  assert.match(by('#bot-conversation-thread').textContent, /手动运行 · #42.*排队/);
  by('#dialog').close();
  desk.studio.agentNodeExecution = true;
  globalNode.execution = {task:'自主采集',inputs:[],outputs:['候选']};
  by('[data-studio-id="a1"]').emit('click');
  await tick();
  await by('#dialog-content').findAll('button').find(item => item.textContent === '运行预设任务').emit('click');
  const preset = requests.find(request => request.url === '/api/studio/conversation' && request.body.preset);
  assert.deepEqual(preset.body.inputs, {});
  assert.match(by('#bot-conversation-thread').textContent, /预设采集结果/);
  by('#dialog').close();

  by('[data-studio-kind="workflow"]').emit('click');
  openFlowEditor();
  assert.equal(by('#dialog-title').textContent, '编辑工作流');
  assert.equal(by('[name="name"]').value, '收尾');
  assert.ok(by('.workflow-actions').findAll('button').some(item => item.textContent === '定时规则'));
  by('#dialog').close();
  assert.equal(by('#workflow-title').textContent, '收尾');
  by('#workflow-dialog').close();
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  assert.equal(by('#workflow-title').textContent, '收尾');
  assert.equal(by('#workflow-dialog').open, true);
  by('#workflow-dialog').close();

  desk.studio.canEditWorkflowGraph = true;
  desk.studio.canViewWorkflowNodeHistory = true;
  desk.studio.canRunWorkflows = true;
  workflow.graph = { nodes: [{ id: 'step-1', agentId: globalNode.id, name: '起点', x: 24, y: 24 }], edges: [] };
  by('[data-studio-kind="all"]').emit('click');
  openFlowEditor();
  assert.equal(by('#workflow-dialog').open, true);
  assert.ok(by('[aria-label="工作流编排画布"]'));
  by('[aria-label="移动 起点"]').emit('keydown', { key: 'ArrowDown' });
  assert.equal(by('.graph-node').style.top, '44px');
  assert.equal(by('.graph-workspace').findAll('select').length, 0);
  by('.graph-workspace').findAll('button').find(item => item.textContent === '添加节点').emit('click');
  assert.equal(by('#dialog-title').textContent, '添加节点');
  by('#dialog-content').findAll('button').find(item => item.textContent === 'Agent').emit('click');
  assert.equal(by('[aria-controls="bot-view-edit"]').getAttribute('aria-pressed'), 'true');
  assert.equal(by('.graph-config').findAll('.graph-inspector').length, 0);
  const historyCount = () => requests.filter(r => r.url.startsWith('/api/studio/workflow-node-history?')).length;
  const beforeNew = historyCount();
  chatTab();
  assert.match(by('#workflow-node-thread').textContent, /保存并运行/);
  assert.equal(historyCount(), beforeNew);
  editTab();
  const ref = by('[aria-label="节点引用的 Agent"]');
  assert.equal(ref.value, '');
  ref.value = globalNode.id;
  ref.emit('change');
  by('#dialog').close();
  const target = by('.graph-nodes').findAll('.graph-node-name')[1];
  const targetId = target.getAttribute('data-graph-id');
  by('[data-graph-from="step-1"]').emit('click');
  by('[data-graph-id="' + targetId + '"]').emit('click');
  assert.equal(by('#dialog').open, false);
  by('[data-graph-id="' + targetId + '"]').emit('click');
  editTab();
  const binding = by('.graph-binding-fields');
  assert.ok(binding);
  const source = binding.findAll('select')[0];
  assert.equal(source.value,'output');
  source.value = '候选'; source.emit('change');
  const targetInput = binding.findAll('input')[0];
  targetInput.value = '材料'; targetInput.emit('input');
  assert.doesNotMatch(by('.graph-inspector').textContent, /false/);
  by('[name="node-instructions"]').value = '汇总前一步';
  by('[name="node-instructions"]').emit('input');
  chatTab(); editTab();
  assert.equal(by('[name="node-instructions"]').value, '汇总前一步');
  assert.ok(by('#dialog-content').findAll('.field-fold').length >= 1, 'long editable text is a fold');
  by('#dialog').close();
  await by('.graph-form').emit('submit');
  const savedGraph = requests.find(request => request.url === '/api/studio/workflows').body.graph;
  assert.equal(savedGraph.nodes[0].y, 44);
  assert.equal(savedGraph.nodes[1].instructions, '汇总前一步');
  assert.deepEqual(savedGraph.edges, [{ from: 'step-1', to: savedGraph.nodes[1].id,
    bindings:[{output:'候选',input:'材料'}] }]);
  assert.equal(by('[data-studio-kind="all"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(cardIds(), ['w2', 'w1', 'a1', 'egg']);

  // Canvas: tool nodes from the add dialog, node delete by × button and by the Delete key.
  Object.assign(desk.studio, { canUseLocalAgents: true, tools: [{ id: 'demo.tool', name: '演示工具', description: '只用于测试', inputs: ['text'], outputs: ['out'],
    inputSpecs: [{ name: 'text', type: 'string', required: true }] }] });
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  const nodeTiles = () => by('.graph-nodes').findAll('.graph-node');
  assert.equal(nodeTiles().length, 2);
  by('.graph-workspace').findAll('button').find(item => item.textContent === '添加节点').emit('click');
  by('#dialog-content').findAll('button').find(item => item.textContent === '演示工具').emit('click');
  assert.equal(nodeTiles().length, 3);
  assert.equal(by('#dialog').open, false);
  assert.match(nodeTiles()[2].textContent, /工具 · 演示工具/);
  by('[aria-label="删除节点 演示工具"]').emit('click');
  assert.equal(nodeTiles().length, 2);
  assert.match(by('#message').textContent, /保存工作流/);
  nodeTiles()[1].emit('keydown', { key: 'Delete' });
  assert.equal(nodeTiles().length, 1);
  by('#workflow-dialog').close();
  delete desk.studio.canUseLocalAgents; delete desk.studio.tools;
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  assert.equal(by('#workflow-dialog').open, true);
  assert.equal(by('#dialog').open, false);
  await by('#graph-run').emit('click');
  assert.equal(by('#dialog').open, false);
  const direct = requests.find(request => request.url === '/api/studio/workflow-run')?.body;
  assert.deepEqual(direct, { id: direct.id, botId: 'w1', revision: workflow.updated_at });
  assert.match(by('#graph-run-status').textContent, /手动运行.*执行中/);
  assert.doesNotMatch(by('#graph-run-status').textContent, /总耗时/);
  assert.equal(by('#graph-run').disabled, true);
  assert.ok(by('.graph-node-status').textContent.includes('执行中'));
  assert.match(by('.graph-node-duration').textContent, /运行中/);
  by('[data-graph-id="step-1"]').emit('click');
  await tick();
  assert.equal(by('[aria-controls="bot-view-chat"]').getAttribute('aria-pressed'), 'true');
  assert.equal(by('#bot-view-chat').findAll('[name="prompt"]').length, 0);
  editTab();
  assert.equal(by('[name="node-name"]').value, '起点');
  chatTab();
  assert.match(by('#workflow-node-thread').textContent, /第一个输出[\s\S]*定时输入[\s\S]*历史输出[\s\S]*手动输入/);
  assert.ok(by('#workflow-node-thread').findAll('.fold').length >= 2);
  assert.equal(by('#workflow-dialog').open, true);
  by('#dialog').close();
  by('[data-graph-id="' + savedGraph.nodes[1].id + '"]').emit('click');
  await tick();
  assert.match(by('#workflow-node-thread').textContent, /第二个输出[\s\S]*定时输入[\s\S]*历史输出[\s\S]*手动输入/);
  assert.doesNotMatch(by('#workflow-node-thread').textContent, /第一个输出/);
  await by('#dialog-content').findAll('button').find(item => item.textContent === '加载更早的记录').emit('click');
  assert.match(by('#workflow-node-thread').textContent, /第二个输出[\s\S]*历史输出[\s\S]*更早输出[\s\S]*更早输入/);
  await by('#dialog-content').findAll('button').find(item => item.textContent === '核对原草稿').emit('click');
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(receiptRequest)),{botId:'w1',runId:'manual/2',nodeId:savedGraph.nodes[1].id});
  assert.match(by('#workflow-node-thread').textContent,/原草稿全文已核实.*初次运行回执/);
  assert.match(by('#workflow-node-thread').textContent,/更早输出/);
  by('#dialog-content').findAll('button').find(item => item.textContent === '打开 Agent 会话').emit('click');
  await tick();
  assert.equal(by('#dialog-title').textContent, globalNode.name);
  assert.ok(by('#bot-conversation-thread'));
  assert.ok(by('[name="prompt"]'));
  by('#dialog-content').findAll('button').find(item => item.textContent === '返回节点历史').emit('click');
  await tick();
  assert.match(by('#workflow-node-thread').textContent, /第二个输出/);
  assert.ok(by('#workflow-node-thread').findAll('.fold').every(item => item.getAttribute('open') === null), 'node history starts folded');
  by('#dialog').close();
  by('.workflow-actions').findAll('button').find(item => item.textContent === '运行记录').emit('click');
  await tick();
  assert.equal(by('#dialog-content').findAll('[name="prompt"]').length, 0);
  assert.match(by('#workflow-run-log').textContent, /总耗时 2 分 5 秒/);
  assert.match(by('#workflow-run-log').textContent, /总耗时 —/);
  by('#workflow-run-log').findAll('button')[1].emit('click');
  await tick();
  assert.match(by('#workflow-run-log').textContent, /完成 2 \/ 2 步/);
  assert.match(by('.run-record-reader').textContent, /第一个输出/);
  assert.doesNotMatch(by('.run-record-reader').textContent, /第二个输出/);
  assert.match(by('#dialog-content').textContent, /总耗时 2 分 5 秒/);
  assert.match(by('#workflow-run-log').textContent, /耗时 1 分 0 秒[\s\S]*耗时 1 分 5 秒/);
  const runSteps = by('#workflow-run-log').findAll('.run-record-step');
  assert.equal(runSteps[0].getAttribute('aria-current'), 'step');
  const outputFields = by('#workflow-run-log').findAll('.output-fields')[0];
  assert.deepEqual(outputFields.findAll('.field-line').map(line => line.textContent), ['status：ok', 'count：2']);
  const digestBlock = outputFields.findAll('.field-block')[0];
  assert.equal(digestBlock.findAll('summary')[0].textContent, 'digest（4 行）');
  assert.equal(digestBlock.getAttribute('open'), '');
  assert.equal(digestBlock.findAll('pre')[0].textContent, '【候选 1/2】甲\n类型：实操型\n\n【候选 2/2】乙');
  assert.doesNotMatch(outputFields.textContent, /\\n|"digest"/);
  runSteps[1].emit('click');
  assert.equal(runSteps[1].getAttribute('aria-current'), 'step');
  assert.match(by('.run-record-reader').textContent, /第二个输出/);
  assert.doesNotMatch(by('.run-record-reader').textContent, /第一个输出/);
  by('.run-record-tabs').findAll('button').find(item => item.textContent === '输入').emit('click');
  assert.deepEqual(by('.run-record-reader').findAll('.run-record-input').map(item => item.textContent),
    ['本步任务核对引用', '起点 → 候选第一步交来的素材']);
  assert.ok(by('.run-record-reader').textContent.includes('原始输入'));
  assert.ok(by('#dialog-content').findAll('button').some(item => item.textContent === '返回运行记录'));
  by('#dialog').close();
  desk.studio.canViewWorkflowNodeHistory = false;
  by('[data-graph-id="step-1"]').emit('click');
  await tick();
  assert.match(by('#workflow-node-thread').textContent, /原服务手动输出[\s\S]*原服务手动输入[\s\S]*原服务定时输出[\s\S]*原服务定时输入/);
  by('#dialog').close(); by('#workflow-dialog').close();
  // Node test: the button reuses the inputs of the node's last round. The canvas keeps the last full round.
  const nodeTestButton = () => by('#dialog-content').findAll('button').find(item => item.textContent === '用上一轮输入测试');
  const manualRound = workflowRun;
  workflowRun = undefined;
  nodeTestRun = { id: 'test/1', label: '单节点测试', at: '2026-11-30T12:30:00Z', state: 'finished' };
  clickCard('w1'); await tick();
  assert.match(by('#graph-run-status').textContent, /自动运行/, 'the canvas keeps the last full round, not the node test');
  by('[data-graph-id="step-1"]').emit('click'); await tick();
  await nodeTestButton().emit('click'); await tick();
  assert.deepEqual(nodeTestRequest, { id: nodeTestRequest.id, botId: 'w1', nodeId: 'step-1', revision: workflow.updated_at });
  closeFlowEditor();
  workflowRun = manualRound; nodeTestRun = undefined;
  desk.studio.tools = [{id:'maitian.x-draft',name:'麦田 · 保存 X 草稿',inputs:['manuscript'],outputs:['postId','preparationId','state']}];
  globalNode.execution = {task:'交稿',toolId:'maitian.x-draft',inputs:['manuscript'],outputs:['postId','preparationId','state']};
  by('[data-studio-id="egg"]').emit('click');
  assert.ok(eggButton('提交需求'));
  by('#dialog').close();
  desk.studio.canConsultEgg = true;
  by('[data-studio-id="egg"]').emit('click'); await tick();
  assert.ok(eggButton('发送'));
  const parent = eggTurns.at(-1).id;
  by('[name="prompt"]').value = '刚才那个可以怎么分组？';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(eggTurns.at(-1).reply_to,parent);
  assert.match(by('#egg-history').textContent,/可以按进度和阻塞分组。.*已查阅的技能.*weekly-review/s);
  assert.equal(by('[name="prompt"]').value,'');
  eggButton('新话题').emit('click');
  by('[name="prompt"]').value = '另一个问题';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(eggTurns.at(-1).reply_to,'');
  eggButton('从这里继续').emit('click');
  by('[name="prompt"]').value = '接回之前那条工作流';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  assert.equal(eggTurns.at(-1).reply_to,parent);
  by('#dialog').close();
  clickCard('a1'); editTab();
  const selector = by('#dialog-content').findAll('select').find(el => el.value === 'maitian.x-draft');
  assert.ok(selector);
  assert.equal(by('#dialog-content').findAll('input').find(el => el.value === 'manuscript').readOnly,true);
  by('[name="prompt"]').value = '尚未发送';
  by('#bot-view-chat').findAll('textarea')[0].value = '未提交的材料';
  await by('#agent-settings-form').emit('submit');
  const updated = requests.findLast(req => req.url === '/api/studio/agents').body;
  assert.deepEqual(updated.execution,globalNode.execution);
  assert.equal(by('[name="prompt"]').value, '尚未发送');
  assert.equal(by('#bot-view-chat').findAll('textarea')[0].value, '未提交的材料');
  by('#dialog').close();
  desk.studio.canUseLocalAgents = true;
  desk.studio.canViewWorkflowNodeHistory = true;
  openFlowEditor();
  const add = () => by('.graph-workspace').findAll('button').find(item => item.textContent === '添加节点').emit('click');
  add();
  const choices = by('#dialog-content').findAll('button');
  assert.ok(choices.some(b=>b.textContent==='引用全局 Agent'));
  choices.find(b=>b.textContent==='自定义局部 Agent').emit('click');
  assert.equal(by('[name="share-agent"]').checked,false);
  assert.equal(by('.graph-inspector').findAll('[aria-label="节点引用的 Agent"]').length,0);
  const localName=by('[name="local-agent-name"]');
  localName.value='画布写稿';localName.emit('input');
  const localCli=by('[name="local-agent-cli"]');
  localCli.value='dsh';localCli.emit('change');
  workflowSaveError = '工作流已被修改，请重新打开';
  await saveNode();
  assert.equal(by('#dialog-error').textContent, workflowSaveError);
  assert.equal(by('[name="local-agent-name"]').value,'画布写稿');
  workflowSaveError = null;
  deskUnavailable = true;
  await saveNode();
  deskUnavailable = false;
  await tick();
  assert.equal(by('#dialog').open, true);
  assert.equal(by('#workflow-dialog').open, true);
  assert.equal(by('[aria-controls="bot-view-chat"]').getAttribute('aria-pressed'), 'true');
  assert.equal(by('#dialog-title').textContent, '画布写稿');
  assert.match(by('#message').textContent, /工作流已保存，工作室列表待刷新/);
  const scoped=requests.findLast(req=>req.url==='/api/studio/workflows').body;
  const last=scoped.graph.nodes.at(-1);
  assert.equal(last.scope,'local');
  assert.equal(last.localAgent.name,'画布写稿');
  assert.equal(last.localAgent.cli,'dsh');
  assert.equal(scoped.shareNodes,undefined);
  assert.equal(scoped.revision,workflow.updated_at);
  by('#dialog').close(); by('#workflow-dialog').close();
  by('[data-studio-id="w1"]').emit('click');
  by('[data-graph-id="'+last.id+'"]').emit('click');
  await tick();
  assert.ok(by('#workflow-node-thread'));
  assert.ok(!by('#dialog-content').findAll('button').some(b=>b.textContent==='打开 Agent 会话'));
  by('#dialog').close(); by('#workflow-dialog').close();

  location.hash = '#guide';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, '使用指南');
  assert.match(by('#view').textContent, /Antigravity \(AGY\)/);
  assert.match(by('#view').textContent, /插件管理/);
  assert.match(by('#view').textContent, /质量门/);

  // Phase 2-4 UI upgrades: tab counts, workflow dock, History Center cards, Inbox KPI strip
  desk.conversations = [{
    bot_kind: 'agent', bot_id: 'a1', bot_name: '进度巡查', cli: 'codex', model: 'gpt-6.2-sol',
    turns: 4, last_at: '2026-12-02T16:00:00Z', last_prompt: '总结今天阻塞项', last_output: '已整理', last_state: 'finished', last_source: 'chat'
  }];
  location.hash = '#overview';
  listeners.get('hashchange')();
  assert.equal(root.findAll('.tab-count').length, 3);
  by('[data-studio-id="a1"]').emit('click');
  await tick();
  assert.ok(by('.bot-chat-toolbar'));
  assert.ok(by('.chat-search-input'));
  assert.ok(by('.chat-export-btn'));
  assert.equal(root.findAll('.chat-filter-pill').length, 4);
  by('#dialog').close();
  by('[data-studio-id="w1"]').emit('click');
  await tick();
  assert.ok(by('.wf-palette'));
  assert.ok(by('.wf-edges'));
  assert.ok(by('.wf-minimap'));
  assert.ok(by('.wf-outline'));
  assert.ok(by('.wf-dock'));
  assert.ok(by('.wf-dock').findAll('button').some(b => ['顺序视图','自由布局'].includes(b.textContent)));
  assert.ok(by('.wf-dock').findAll('button').some(b => b.textContent === '撤销'));
  const modeButton = by('.wf-dock').findAll('button').find(b => b.textContent === '自由布局');
  modeButton.emit('click');
  assert.equal(modeButton.textContent, '顺序视图');
  // Whole-card pointer dragging anywhere on .wf-node moves the node without needing the handle
  const firstNode = by('.graph-nodes').findAll('.graph-node')[0];
  const beforeLeft = firstNode.style.left;
  firstNode.emit('pointerdown', { button: 0, pointerId: 7, clientX: 100, clientY: 100, target: firstNode });
  by('.wf-stage').emit('pointermove', { button: 0, pointerId: 7, clientX: 148, clientY: 132 });
  by('.wf-stage').emit('pointerup', { button: 0, pointerId: 7, clientX: 148, clientY: 132 });
  assert.notEqual(firstNode.style.left, beforeLeft);
  assert.ok(by('.wf-node-dup'));
  by('#workflow-dialog').close();
  location.hash = '#cli';
  listeners.get('hashchange')();
  assert.ok(by('.cli-grid'));
  assert.ok(root.findAll('.cli-card').length >= 2);
  location.hash = '#runs';
  listeners.get('hashchange')();
  assert.equal(by('#view').findAll('h1')[0].textContent, '历史中心');
  assert.equal(root.findAll('.conv-history-card').length, 1);
  location.hash = '#reports';
  listeners.get('hashchange')();
  assert.equal(root.findAll('.kpi-card').length, 5);

  const layout = { ...recentWorkflow, id: 'layout-test', name: '连线测试', graph: {
    nodes: ['a','b','c','d'].map((id, index) => ({ id, agentId: globalNode.id, x: 36 + index * 290, y: 160 })),
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'b', to: 'd' },
      { from: 'a', to: 'c', bindings: [{ output: 'raw', input: 'material' }] },
      { from: 'a', to: 'd', require: [{ field: 'state', equals: 'ready' }] }]
  } };
  desk.studio.workflows.push(layout);
  location.hash = '#overview';
  listeners.get('hashchange')();
  by('[data-studio-id="layout-test"]').emit('click');
  const canvas = by('#workflow-content');
  const toggle = by('.wf-dock').findAll('button').find(btn => btn.textContent === '补充连线');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  const tileFor = id => canvas.findAll('.graph-node').find(tile => tile.querySelector('[data-graph-id="' + id + '"]'));
  assert.equal(tileFor('a').style.top, tileFor('b').style.top);
  assert.equal(tileFor('b').style.top, tileFor('c').style.top);
  assert.equal(tileFor('c').style.left, tileFor('d').style.left);
  assert.notEqual(tileFor('c').style.top, tileFor('d').style.top);
  assert.deepEqual(layout.graph.nodes.map(n => n.y), [160,160,160,160]);
  by('[data-graph-id="d"]').emit('click');
  assert.match(by('.wf-dependencies').textContent, /要求 state = ready/);
  by('#dialog').close();
  assert.equal(canvas.findAll('.wf-edge-path').length, 3);
  assert.equal(canvas.findAll('.wf-edge-mid').length, 0);
  toggle.emit('click');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(canvas.findAll('.wf-edge-path').length, 5);
  const cross = canvas.findAll('.wf-edge-hit').find(edge => edge.getAttribute('data-edge-from') === 'a'
    && edge.getAttribute('data-edge-to') === 'c');
  cross.emit('keydown', { key: 'Enter' });
  assert.equal(canvas.findAll('.wf-edge-mid').length, 1);
  assert.equal(by('.wf-edge-pill').getAttribute('title'), 'raw→material');
  const wire = (from,to) => canvas.findAll('.wf-edge-hit').find(e => e.getAttribute('data-edge-from') === from && e.getAttribute('data-edge-to') === to);
  const pickEnd = label => by('.wf-link-banner').findAll('button').find(b=>b.textContent===label).emit('click');
  pickEnd('改上游');
  by('[data-graph-from="b"]').emit('click'); // duplicate b -> c
  assert.ok(wire('a','c'));
  by('[data-graph-id="d"]').emit('click');
  assert.ok(!wire('a','c')); assert.ok(wire('d','c'));
  wire('d','c').emit('click');
  assert.equal(by('.wf-edge-pill').getAttribute('title'),'raw→material');
  pickEnd('改下游');
  by('[data-graph-to="a"]').emit('click'); // a -> d already exists
  assert.ok(wire('d','c'));
  by('.wf-dock').findAll('button').find(b=>b.textContent==='撤销').emit('click');
  assert.ok(wire('a','c')); assert.ok(!wire('d','c'));
  wire('a','d').emit('click'); pickEnd('改下游');
  by('[data-graph-id="a"]').emit('click'); // self loop
  assert.ok(wire('a','d'));
  toggle.emit('click');
  assert.equal(canvas.findAll('.wf-edge-path').length, 3);
  assert.equal(canvas.findAll('.wf-edge-mid').length, 0);
  by('#workflow-dialog').close();
  // Unequal length branches retain their own rows regardless of the stored node order.
  const split = {...layout, id:'two-lanes', graph:{
    nodes:['left2','right1','join','start','left1','right2','left3'].map(id=>({id,name:id,agentId:globalNode.id,x:88,y:88})),
    edges:[['start','left1'],['start','right1'],['right1','right2'],['left1','left2'],['left2','left3'],['left3','join'],['right2','join'],['start','join']]
      .map(([from,to])=>({from,to}))
  }};
  desk.studio.workflows.push(split);
  listeners.get('hashchange')(); by('[data-studio-id="two-lanes"]').emit('click');
  const left=['left1','left2','left3'].map(id=>tileFor(id).style);
  const right=['right1','right2'].map(id=>tileFor(id).style);
  assert.equal(new Set(left.map(n=>n.top)).size,1); assert.equal(right[0].top,right[1].top);
  assert.notEqual(left[0].top,right[0].top);
  assert.ok(parseInt(tileFor('join').style.left)>parseInt(left[2].left));
  assert.equal(canvas.findAll('.wf-edge-path').length,7);
  const coords = id => [tileFor(id).style.left, tileFor(id).style.top];
  const dockAction = label => by('.wf-dock').findAll('button').find(b => b.textContent === label).emit('click');
  const start = coords('start'), join = coords('join');
  const card = tileFor('start');
  card.emit('pointerdown',{button:0,pointerId:5,clientX:100,clientY:100,target:card});
  by('.wf-stage').emit('pointermove',{pointerId:5,clientX:41,clientY:57});
  by('.wf-stage').emit('pointerup',{pointerId:5});
  assert.deepEqual(coords('start'),[parseInt(start[0])-59+'px',parseInt(start[1])-43+'px']);
  assert.deepEqual(coords('join'),join);
  dockAction('撤销'); assert.deepEqual(coords('start'),start);
  by('[aria-label="删除节点 left2"]').emit('click');
  assert.deepEqual(coords('join'),join);
  assert.ok(!wire('left1','left3')); assert.ok(wire('right2','join'));
  dockAction('补充连线');
  assert.ok(wire('start','join'), 'the right branch still supports the reference');
  by('[aria-label="删除节点 right2"]').emit('click');
  assert.ok(!wire('start','join'), 'a former reference cannot become an execution shortcut');
  dockAction('撤销'); assert.ok(wire('start','join'));
  dockAction('重做'); assert.ok(!wire('start','join'));
  by('#workflow-dialog').close();
  split.graph.stages=[{name:'准备',nodes:['start']},{name:'处理',nodes:split.graph.nodes.map(n=>n.id).filter(id=>id!=='start')}];
  listeners.get('hashchange')(); by('[data-studio-id="two-lanes"]').emit('click');
  assert.equal(canvas.findAll('.wf-stage-card').length,0);
  assert.ok(!canvas.findAll('button').some(b=>['阶段总览','编辑节点与连线'].includes(b.textContent)));
  assert.ok(tileFor('join')); assert.equal(canvas.findAll('.wf-edge-path').length,7);

  // 应用名称：改名对话框直接走画布保存，名字真正落库，而不是只留在未保存草稿里。
  const workflowSaves = () => requests.filter(request => request.url === '/api/studio/workflows');
  const savesBefore = workflowSaves().length;
  by('.graph-config').open = true;
  root.findAll('button').find(item => item.textContent === '改名').emit('click');
  assert.equal(by('#dialog-title').textContent, '修改工作流名称');
  by('[aria-label="新的工作流名称"]').value = '双泳道流程';
  await by('#dialog-content').findAll('form')[0].emit('submit');
  const renamed = workflowSaves().pop().body;
  assert.equal(workflowSaves().length, savesBefore + 1);
  assert.equal(renamed.name, '双泳道流程');
  assert.ok(renamed.graph, '应用名称要连画布一起保存');
  assert.equal(by('#dialog').open, false);
});
