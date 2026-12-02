import { openWorkflowStudio } from './workflow-studio.js';

const $ = selector => document.querySelector(selector);
const view = $('#view'), dialog = $('#dialog'), message = $('#message');
const workflowDialog = $('#workflow-dialog'), workflowContent = $('#workflow-content');
const cmdkDialog = $('#cmdk-dialog');
const pages = new Set(['overview', 'reports', 'directories', 'runs', 'dispatch', 'cli', 'autoloop', 'guide']);
const agentName = { codex: 'Codex', dsh: 'DSH', grok: 'Grok' };
const statuses = { pending: '待处理', running: '进行中', blocked: '阻塞', review: '待确认', done: '已完成' };
const kinds = { stage: '阶段进展', blocked: '阻塞', decision: '待决定', finished: '结束汇报' };
const targetStates = { planned: '已加入规划', waiting: '等待提交', sending: '正在提交', queued: '已入队 · 待处理', unknown: '结果未知', failed: '未发送' };
const targetTones = { planned: 'dim', waiting: 'warning', sending: 'warning', queued: 'success', unknown: 'fail', failed: 'fail' };
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const shortDayFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' });
const date = value => value ? timeFormat.format(new Date(value)) + ' 北京时间' : '时间未核实';
function dayBucket(iso) {
  if (!iso) return { key: 'unknown', label: '更早' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { key: 'unknown', label: '更早' };
  const key = dayKeyFormat.format(d);
  const now = new Date();
  const today = dayKeyFormat.format(now);
  const yesterday = dayKeyFormat.format(new Date(now.getTime() - 86400000));
  if (key === today) return { key, label: '今天' };
  if (key === yesterday) return { key, label: '昨天' };
  return { key, label: shortDayFormat.format(d) };
}
function formatRelative(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? '后' : '前';
  if (abs < 60000) return diff >= 0 ? '即将执行' : '刚刚';
  const mins = Math.round(abs / 60000);
  if (mins < 60) return mins + ' 分钟' + suffix;
  const hours = Math.round(abs / 3600000);
  if (hours < 24) return hours + ' 小时' + suffix;
  const days = Math.round(abs / 86400000);
  if (days < 30) return days + ' 天' + suffix;
  return date(iso);
}
function downloadMarkdown(filename, content, trigger) {
  if (typeof Blob === 'function' && typeof URL?.createObjectURL === 'function' && document.body) {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const a = node('a', { href, download: filename });
    document.body.append(a);
    a.click?.();
    a.remove?.();
    setTimeout(() => URL.revokeObjectURL?.(href), 2000);
    notify('已导出会话：' + filename);
    return;
  }
  if (trigger) copyText(content, trigger);
}
function newId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const model = {
  desk: { projects: [], reports: [], tasks: [], sources: [], queries: [], dispatches: [], conversations: [] },
  question: '', projectId: '', agent: '', result: null, querying: false, syncing: false, reportKind: '',
  reportSearch: '', unreadOnly: false, loaded: false, loadError: '', step: null, projectSearch: '', projectSource: '',
  runsSearch: '', dirTaskFilter: '', autoRunFilter: '',
  studioKind: 'agent', studioSort: 'recent', studioSearch: '', zoom: 100, workflowError: '', workflowId: '', editingGraph: false,
  automation: null, resumedRules: new Map()
};
const steps = {
  input: { title: '输入问题', description: '选择工作目录和 Agent', icon: 'in', label: '问题与范围', type: '触发' },
  sources: { title: '核对来源', description: '采集近期记录', icon: 'read', label: 'Agent 来源', type: '采集' },
  output: { title: '输出汇总', description: '查看结果与覆盖范围', icon: 'out', label: '运行结果', type: '输出' }
};
const zoomLevels = [70, 85, 100, 115, 130];
function node(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') n.className = value;
    else if (key.startsWith('on')) n.addEventListener(key.slice(2), value);
    else if (value === true) n.setAttribute(key, '');
    else if (value !== undefined && value !== false) n.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) n.append(child instanceof Node ? child : String(child));
  }
  return n;
}
const text = (value, className = 'muted') => node('p', { class: className }, value);
const empty = value => text(value, 'empty');
const badge = (name, tone = '') => node('span', { class: 'badge ' + tone }, name);
const button = (label, onclick, kind = 'secondary') => node('button', { type: 'button', class: 'button ' + kind, onclick }, label);
const linkButton = (label, onclick) => node('button', { type: 'button', class: 'link-button', onclick }, label);
const directoryHref = id => '#directories/' + id;
const directoryOptions = () => model.desk.projects.map(directory => [directory.id, directory.name]);
const formatAgent = agent => agentName[agent] ?? (agent === 'agy' ? 'Antigravity (AGY)' : agent === 'autoloop' ? 'Autoloop' : '未指定');
const studioData = () => model.desk.studio ?? { agents: [], workflows: [] };
const eggData = () => model.desk.egg ?? { cli: 'codex', choices: [] };
const eggCliLabel = cli => eggData().choices.find(choice => choice.id === cli)?.label ?? 'CLI';
const currentWorkflow = () => studioData().workflows.find(flow => flow.id === model.workflowId);
const currentResult = () => (model.result?.result.workflow?.id ?? '') === model.workflowId ? model.result : null;
const workflowHistory = () => model.desk.queries.filter(run => (run.workflow_id ?? '') === model.workflowId);
function select(options, value, props = {}) {
  const n = node('select', props, options.map(([id, label]) => node('option', { value: id }, label)));
  n.value = value;
  return n;
}
const field = (label, element) => node('label', {}, label, element);
const input = (name, options = {}) => node('input', { name, ...options });
const row = (...children) => node('div', { class: 'row' }, ...children);
const flex = (...children) => node('div', { class: 'row-label' }, ...children);
const panel = (label, ...children) => node('section', { class: 'panel' },
  node('div', { class: 'panel-heading' }, node('h2', {}, label)), ...children);
const heading = (title, subtitle, ...actions) => node('div', { class: 'heading' },
  node('div', {}, node('h1', {}, title), text(subtitle)), node('div', { class: 'actions' }, actions));
let notifyTimer;
function notify(value, error = false) {
  if (typeof clearTimeout === 'function') clearTimeout(notifyTimer);
  message.textContent = value;
  message.hidden = !value;
  message.classList.toggle('error', error);
  if (value && !error) notifyTimer = setTimeout(() => { if (message.textContent === value) message.hidden = true; }, 4500);
}
message.addEventListener?.('click', () => { message.hidden = true; });
function copyText(value, trigger) {
  const done = () => {
    const prev = trigger.textContent;
    trigger.textContent = '已复制';
    setTimeout(() => { trigger.textContent = prev; }, 1400);
  };
  if (globalThis.navigator?.clipboard?.writeText) {
    globalThis.navigator.clipboard.writeText(value).then(done).catch(() => {});
    return;
  }
  const box = document.createElement('textarea');
  box.value = value;
  box.style.position = 'fixed';
  box.style.opacity = '0';
  document.body?.append(box);
  box.select?.();
  try { document.execCommand?.('copy'); done(); } catch { /* ignore */ }
  box.remove?.();
}
async function api(path, payload) {
  const options = payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  };
  const response = await fetch('.' + path, options);
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? '请求失败');
  return json;
}
async function load() {
  model.desk = await api('/api/desk');
  model.loaded = true;
}
function route() {
  const [page, id] = location.hash.slice(1).split('/');
  if (page === 'projects') return { page: id ? 'directories' : 'overview', id };
  return { page: pages.has(page) ? page : 'overview', id };
}

function sourceStatus(source) {
  if (source?.old || (source?.observedAt && Date.now() - Date.parse(source.observedAt) > 86400000))
    return { title: '旧记录', tone: 'stale' };
  if (source && source.state !== 'unavailable') return { title: '部分可读', tone: 'available' };
  return { title: '未核实', tone: 'unavailable' };
}

function sourceList(sources) {
  return node('div', { class: 'list' }, sources.map(s => {
    const status = sourceStatus(s);
    return row(flex(node('h3', {}, formatAgent(s.agent)), badge(status.title, status.tone === 'available' ? 'dim' : 'warning')),
      text(s.note), s.observedAt ? text('来源时间 ' + date(s.observedAt)) : s.checkedAt && text('采集于 ' + date(s.checkedAt)));
  }));
}
function reportRow(report) {
  return row(
    flex(node('h3', {}, linkButton(report.title, () => reportDetails(report))),
      badge(report.answered_at ? '已答复' : kinds[report.kind],
        !report.answered_at && (report.kind === 'decision' || report.kind === 'blocked') ? 'warning' : '')),
    text(formatAgent(report.agent) + ' · ' + report.project + ' · ' + date(report.source_at)
      + (report.count > 1 ? ' · ' + report.count + ' 次更新' : '') + (!report.read_at ? ' · 未读' : '')),
    text(report.body));
}
async function reportDetails(report) {
  openDialog(report.title, text('正在读取时间线…'));
  const content = $('#dialog-content');
  try {
    const history = await api('/api/timeline?id=' + encodeURIComponent(report.id));
    if (!dialog.open || $('#dialog-title').textContent !== report.title) return;
    const toneForKind = k => k === 'finished' ? 'success' : k === 'blocked' ? 'fail' : k === 'decision' ? 'warning' : 'dim';
    content.replaceChildren(
      node('div', { class: 'report-meta-strip' },
        badge(report.project, 'dim'),
        report.task && badge(report.task, 'dim'),
        badge(formatAgent(report.agent), 'dim'),
        badge(history.length + ' 条进展', 'dim')),
      node('div', { class: 'timeline-list detail' }, history.map(item => node('article', { class: 'timeline-item', 'data-kind': item.kind },
        node('span', { class: 'timeline-dot', 'aria-hidden': 'true' }),
        node('div', { class: 'timeline-card' },
          flex(node('h3', {}, item.title), badge(kinds[item.kind] ?? item.kind, toneForKind(item.kind))),
          text(date(item.source_at) + (formatRelative(item.source_at) ? ' · ' + formatRelative(item.source_at) : '')),
          text(item.body, 'preline'),
          item.answered_at && node('div', { class: 'timeline-answer' },
            node('strong', {}, '已记录答复'),
            text(item.answer, 'preline')))))),
      report.kind === 'decision' && !report.answered_at && dialogForm('保存答复', [
        field('答复', node('textarea', { name: 'body', maxlength: 2000, required: true }))
      ], async form => {
        await api('/api/reports/answer', { id: report.id, body: form.get('body') });
        await saved('答复已记录，等待 Agent 取回。');
      }),
      node('div', { class: 'actions detail' }, node('a', { href: directoryHref(report.project_id) }, '查看工作目录'),
        !report.read_at && button('标为已读', async () => {
          try {
            await api('/api/reports/read', { id: report.id });
            await saved('已标为已读');
          } catch (error) { showDialogError(error.message); }
        })));
  } catch (error) { if (dialog.open) showDialogError(error.message); }
}
function queryPanel() {
  const workflow = currentWorkflow();
  const question = node('textarea', { name: 'question', rows: 3, 'aria-label': '给所有 Agent 的问题', maxlength: 300, required: true, placeholder: '例如：还有什么没做？' });
  question.value = model.question;
  question.addEventListener('input', () => { model.question = question.value; });
  const project = select([['', '全部目录'], ...directoryOptions()], model.projectId, { 'aria-label': '查询工作目录' });
  project.addEventListener('change', () => {
    model.projectId = project.value;
    for (const id of ['flow-project-scope', 'toolbar-project-scope']) {
      const scope = document.getElementById(id);
      if (scope) scope.textContent = project.selectedOptions[0].textContent;
    }
  });
  const agent = select([['', '全部 Agent'], ...Object.entries(agentName)], model.agent, { 'aria-label': '查询 Agent' });
  agent.addEventListener('change', () => {
    model.agent = agent.value;
    document.getElementById('flow-agent-scope')?.replaceChildren(...agentTokens());
  });
  const submit = node('button', { class: 'button primary', type: 'submit', disabled: model.querying }, model.querying ? '正在核对…' : '运行询问');
  return node('form', { id: 'inquiry-form', class: 'stack query-form', onsubmit: e => { e.preventDefault(); submitQuery(); } },
    field('问题', question),
    node('div', { class: 'query-examples', 'aria-label': '常用问题' },
      ['还有什么没做？', '整体进度如何？', '哪些事项卡住了？'].map(choice =>
        node('button', { type: 'button', class: 'chip', onclick: () => {
          question.value = choice;
          model.question = choice;
          question.focus();
        } }, choice))),
    field('工作目录', project),
    workflow ? text(workflow.agentNodes.length ? '使用工作流已引用的全局 Agent。' : '先配置工作流并引用全局 Agent。')
      : field('Agent 来源', agent),
    submit);
}
async function submitQuery() {
  if (model.querying || !model.question.trim()) return;
  const workflow = currentWorkflow();
  if (workflow && !workflow.agentNodes.length) {
    model.step = 'input';
    model.workflowError = '先为工作流引用至少一个全局 Agent。';
    renderWorkflow();
    return;
  }
  model.querying = true;
  model.step = 'sources';
  model.workflowError = '';
  notify('');
  render();
  try {
    model.result = await api('/api/query', { question: model.question, projectId: model.projectId,
      ...(workflow ? { workflowId: workflow.id } : { agent: model.agent }) });
    model.step = 'output';
    await load();
  } catch (error) {
    model.step = 'input';
    model.workflowError = error.message;
    if (!workflowDialog.open) notify(error.message, true);
  }
  finally { model.querying = false; render(); }
}
function queryResult() {
  const query = currentResult();
  if (!query) return null;
  const data = query.result;
  const hasResult = item => item.matches || item.evidence.length || item.sourceUpdates?.length;
  const matched = data.projects.filter(hasResult);
  const other = data.projects.filter(item => !hasResult(item));
  const resultRow = item => row(
    flex(node('h3', {}, node('a', { href: directoryHref(item.id) }, item.name)),
      badge(item.verified ? item.matches + ' 项台账匹配' : '台账未核实', item.verified ? 'dim' : 'warning')),
    item.tasks.length ? node('ul', {}, item.tasks.map(task => node('li', {}, statuses[task.state] + ' · ' + task.title
      + ' · 本地台账 · ' + date(task.updated_at)))) : text(item.verified ? '现有台账无匹配项。' : '本地台账缺少该目录的任务状态。'),
    item.evidence.map(report => text(formatAgent(report.agent) + ' · ' + kinds[report.kind] + ' · ' + report.title + ' · ' + date(report.source_at))),
    (item.sourceUpdates ?? []).map(update => text(formatAgent(update.agent) + ' 自报 · ' + update.label
      + ' · ' + update.text + ' · ' + update.title + ' · ' + date(update.at))),
    item.activity.map(link => text(formatAgent(link.agent) + ' 会话更新时间 · ' + link.title + ' · ' + date(link.observed_at))));
  return node('section', { class: 'query-result', 'aria-label': '查询结果' },
    text(query.input, 'result-question wrap'),
    data.workflow && text('本轮引用：' + data.workflow.nodes.map(item => item.name).join('、')),
    node('div', { class: 'result-counts' },
      node('div', {}, node('strong', {}, data.projects.length), text('核对目录')),
      node('div', {}, node('strong', {}, data.counts.matches), text('台账匹配')),
      node('div', {}, node('strong', {}, data.counts.unknown), text('缺台账'))),
    text(data.mode + ' · ' + date(query.created_at)),
    node('div', { class: 'list detail' }, matched.length ? matched.map(resultRow) : empty('当前范围没有匹配的台账、汇报或明确状态摘录。')),
    other.length > 0 && node('details', { class: 'detail' }, node('summary', {}, '查看其他 ' + other.length + ' 个目录'),
      node('div', { class: 'list detail' }, other.map(resultRow))),
    node('details', { class: 'detail' }, node('summary', {}, '本次来源与覆盖范围'), sourceList(data.sources)));
}
async function restoreQuery(id) {
  try {
    model.result = await api('/api/query?id=' + encodeURIComponent(id));
    openWorkflow({ id: model.result.result.workflow?.id ?? '', step: 'output' });
  }
  catch (error) {
    if (workflowDialog.open) { model.workflowError = error.message; renderWorkflow(); }
    else notify(error.message, true);
  }
}

function showStep(id) {
  model.step = id;
  renderWorkflow();
  document.getElementById('inspector-heading')?.focus();
}

const stepIcon = id => node('span', { class: 'step-icon icon-' + (steps[id]?.icon ?? 'read'), 'aria-hidden': 'true' });
const botAvatar = (variant, size) => node('span', { class: `bot-avatar avatar-${variant} ${size}`, 'aria-hidden': 'true' });

function stepNode(id, contents, step = steps[id]) {
  return node('button', { type: 'button', class: 'flow-node ' + (model.step === id ? 'is-selected' : ''),
    'aria-pressed': String(model.step === id), onclick: () => showStep(id) },
    node('span', { class: 'flow-node-head' }, step.avatar ? botAvatar(step.avatar, 'step-avatar') : stepIcon(id),
      node('strong', {}, step.title)),
    node('span', { class: 'flow-node-body' }, node('span', { class: 'flow-node-description' }, step.description),
      node('span', { class: 'flow-node-info' }, contents)),
    node('span', { class: 'flow-node-type' }, step.type));
}

function agentTokens() {
  const names = model.agent ? [formatAgent(model.agent)] : Object.values(agentName);
  return names.map(name => node('span', {}, name));
}

function zoomBy(offset) {
  const index = zoomLevels.indexOf(model.zoom);
  const next = offset ? zoomLevels[Math.max(0, Math.min(index + offset, zoomLevels.length - 1))] : 100;
  const viewport = document.getElementById('workflow-viewport');
  if (viewport) viewport.className = 'canvas-viewport zoom-' + next;
  model.zoom = next;
  const label = document.getElementById('canvas-zoom');
  if (label) label.textContent = next + '%';
}

function canvas() {
  const workflow = currentWorkflow();
  const directoryName = model.desk.projects.find(directory => directory.id === model.projectId)?.name ?? '全部目录';
  const outcome = model.querying ? '正在核对来源' : currentResult() ? '有可查看的运行结果' : '等待首次运行';
  const sourceNode = workflow ? (workflow.agentNodes.length
    ? node('div', { class: 'flow-agent-stack' }, workflow.agentNodes.map(agent => stepNode('global:' + agent.id,
      formatAgent(agent.provider), { title: agent.name, description: '引用全局定义', type: '全局 Agent',
        avatar: agent.builtin ? 'egg' : agent.provider })))
    : button('引用全局 Agent', () => editStudioWorkflow(workflow)))
    : stepNode('sources', node('span', { class: 'source-tokens', id: 'flow-agent-scope' }, agentTokens()));
  return node('section', { class: 'flow-stage', 'aria-label': '统一询问流程画布' },
    node('div', { id: 'workflow-viewport', class: 'canvas-viewport zoom-' + model.zoom },
      node('div', { class: 'flow-sequence' },
        stepNode('input', node('span', { id: 'flow-project-scope' }, directoryName)),
        node('span', { class: 'edge', 'aria-hidden': 'true' }),
        sourceNode,
        node('span', { class: 'edge', 'aria-hidden': 'true' }),
        stepNode('output', outcome))),
    node('div', { class: 'zoom-panel', 'aria-label': '画布缩放' },
      node('button', { type: 'button', 'aria-label': '缩小画布', onclick: () => zoomBy(-1) }, '−'),
      node('span', { id: 'canvas-zoom', role: 'status' }, model.zoom + '%'),
      node('button', { type: 'button', 'aria-label': '放大画布', onclick: () => zoomBy(1) }, '+'),
      node('button', { type: 'button', class: 'zoom-reset', onclick: () => zoomBy(0) }, '还原')));
}

function inspector() {
  const id = model.step;
  if (!id) return node('section', { class: 'inspector inspector-idle', 'aria-label': '节点配置' },
    node('span', { class: 'idle-icon', 'aria-hidden': 'true' }),
    text('点击画布上的节点查看配置。'),
    linkButton('填写询问内容', () => showStep('input')));
  const workflow = currentWorkflow();
  const agent = workflow?.agentNodes.find(item => 'global:' + item.id === id);
  if (agent) {
    const source = model.desk.sources.find(item => item.agent === agent.provider);
    return node('section', { class: 'inspector', 'aria-labelledby': 'inspector-heading' },
      node('div', { class: 'inspector-head' }, stepIcon(id),
        node('div', {}, node('h2', { id: 'inspector-heading', tabindex: '-1' }, agent.name), text('引用全局 Agent'))),
      node('div', { class: 'inspector-body stack' }, agent.description && text(agent.description, 'preline'),
        source ? sourceList([source]) : text(formatAgent(agent.provider)),
        button('编辑全局 Agent', () => editStudioAgent(agent))));
  }
  const step = steps[id] ?? steps.sources;
  let body;
  if (id === 'input') body = queryPanel();
  if (id === 'sources') body = [
    model.querying && text('正在读取所选目录和 Agent 的近期记录…', 'running-note'),
    sourceList(model.desk.sources.filter(source =>
      workflow ? workflow.agentNodes.some(agent => agent.provider === source.agent) : !model.agent || model.agent === source.agent))
  ];
  if (id === 'output') body = model.querying ? empty('本次查询仍在运行。')
    : [queryResult() ?? empty('运行后在这里查看结果和来源。'),
      workflowHistory().length > 0 && node('details', { class: 'inspector-history' }, node('summary', {}, '运行历史'),
        workflowHistory().slice(0, 8).map(run => row(linkButton(run.input, () => restoreQuery(run.id)), text(date(run.created_at)))))];
  return node('section', { class: 'inspector', 'aria-labelledby': 'inspector-heading' },
    node('div', { class: 'inspector-head' }, stepIcon(id),
      node('div', {}, node('h2', { id: 'inspector-heading', tabindex: '-1' }, step.label),
        text(step.description))),
    node('div', { class: 'inspector-body' },
      model.workflowError && node('p', { class: 'form-error inspector-error', role: 'alert' }, model.workflowError), body));
}

function renderWorkflow() {
  const project = model.desk.projects.find(item => item.id === model.projectId);
  const workflow = currentWorkflow();
  workflowContent.replaceChildren(
    node('div', { class: 'workflow-top' },
      node('div', { class: 'workflow-name' },
        node('h2', { id: 'workflow-title' }, workflow?.name ?? '统一询问'),
        node('span', { class: 'workflow-meta' }, workflow ? workflow.agentNodes.length + ' 个全局 Agent 引用' : '3 个节点 · 2 条连线')),
      node('div', { class: 'workflow-project' }, node('span', {}, '工作目录'),
        node('button', { id: 'toolbar-project-scope', type: 'button', onclick: () => showStep('input') }, project?.name ?? '全部目录')),
      node('div', { class: 'workflow-actions' },
        workflow && model.desk.autoloop && button('定时规则', () => botRulesDialog('workflow', workflow)),
        workflow && button('配置工作流', () => editStudioWorkflow(workflow)),
        node('button', { type: 'button', class: 'button primary', disabled: model.querying, onclick: () => {
          if (model.question.trim()) { submitQuery(); return; }
          showStep('input');
          document.querySelector('#inquiry-form textarea')?.focus();
        } }, model.querying ? '正在核对…' : '运行询问'),
        button('关闭', () => workflowDialog.close()))),
    node('div', { class: 'workflow-body' }, canvas(), inspector()));
}

function openWorkflow({ id = '', step = null, agent } = {}) {
  model.editingGraph = false;
  if (id !== model.workflowId && !model.querying) {
    model.question = '';
    model.projectId = '';
    model.agent = '';
  }
  if (!model.querying) model.workflowId = id;
  if (agent !== undefined && !model.querying) model.agent = agent;
  model.step = model.querying ? 'sources' : step;
  model.workflowError = '';
  model.zoom = 100;
  renderWorkflow();
  if (!workflowDialog.open) workflowDialog.showModal();
}

function sourceDetails(agent) {
  const source = model.desk.sources.find(item => item.agent === agent);
  openDialog(formatAgent(agent) + ' 来源', source ? sourceList([source]) : empty('还没有采集记录。'),
    node('div', { class: 'actions detail' }, button('询问此 Agent', () => {
      dialog.close();
      openWorkflow({ step: 'input', agent });
    }, 'primary')));
}

function modelSelect(choices, cliId, currentModel = '') {
  const control = node('select', { name: 'model' });
  function sync(nextCli, keepValue = '') {
    const models = [...(choices.find(option => option.id === nextCli)?.models ?? [])];
    if (keepValue && !models.includes(keepValue)) models.unshift(keepValue);
    const items = [['', '默认模型'], ...models.map(item => [item, item])];
    control.replaceChildren(...items.map(([id, label]) => node('option', { value: id }, label)));
    control.value = keepValue && models.includes(keepValue) ? keepValue : '';
  }
  sync(cliId, currentModel);
  return { control, sync };
}

function agentSettingsForm(agent, editInPlace = false) {
  const name = input('name', { required: true, maxlength: 100, placeholder: '例如：项目进度巡查' });
  name.value = agent?.name ?? '';
  const provider = select(Object.entries(agentName), agent?.provider ?? 'codex', { name: 'provider' });
  const choices = eggData().choices;
  const defaultCli = agent?.cli ?? (choices.find(option => option.id === 'codex' && option.available)?.id
    ?? choices.find(option => option.available)?.id ?? 'codex');
  const cli = select(choices.map(option => [option.id, option.label + (option.available ? '' : '（未找到）')]),
    defaultCli, { name: 'cli', required: true });
  const modelPicker = modelSelect(choices, cli.value, agent?.model ?? '');
  const pathText = text('', 'muted wrap');
  const updatePath = () => { pathText.textContent = choices.find(option => option.id === cli.value)?.executable ?? '请在「CLI 设置」中确认启动文件。'; };
  let customHistory = Boolean(agent);
  provider.addEventListener('change', () => { customHistory = true; });
  cli.addEventListener('change', () => {
    if (!customHistory && Object.hasOwn(agentName, cli.value)) provider.value = cli.value;
    modelPicker.sync(cli.value, '');
    updatePath();
  });
  updatePath();
  const description = node('textarea', { name: 'description', maxlength: 600 });
  description.value = agent?.description ?? '';
  return dialogForm(editInPlace ? '保存设置' : '保存 Agent', [
    node('div', { class: 'bot-fields' }, field('名称', name), studioData().canRunAgents && field('执行 CLI', cli)),
    studioData().canRunAgents && field('模型', modelPicker.control),
    field('职责说明', description),
    node('details', { class: 'bot-advanced' }, node('summary', {}, '高级设置'),
      field('历史记录来源', provider), text('用于统一询问读取历史。'), studioData().canRunAgents && pathText)
  ], async form => {
    const payload = { ...Object.fromEntries(form), ...(agent ? { id: agent.id } : {}) };
    if (!payload.model && !agent?.model) delete payload.model;
    await api('/api/studio/agents', payload);
    if (editInPlace) {
      await load(); render();
      if (dialog.open) openStudioAgent(studioData().agents.find(item => item.id === agent.id) ?? agent);
      notify('Bot 设置已保存');
      return;
    }
    if (!agent) { model.studioKind = 'agent'; model.studioSearch = ''; }
    await saved(agent ? '全局 Agent 已更新' : '全局 Agent 已创建');
  });
}

function editStudioAgent(agent) {
  openDialog(agent ? 'Bot 设置' : '新建 Agent 项目', agentSettingsForm(agent));
}

function confirmDeleteBot(kind, bot, boundCount) {
  const hint = boundCount !== undefined
    ? '删除「' + bot.name + '」及绑定的 ' + boundCount + ' 条规则。运行记录保留。'
    : '删除「' + bot.name + '」及其绑定的所有自动化规则。历史运行记录将保留。';
  openDialog('删除 Bot', dialogForm('确认删除', [text(hint)], async () => {
    const result = await api('/api/studio/delete', { kind, id: bot.id, confirmed: true });
    if (kind === 'workflow') workflowDialog.close();
    await saved('已删除 Bot 和 ' + result.removedRules.length + ' 条绑定规则');
  }));
}

function openStudioAgent(agent, openRun = false) {
  const cli = eggData().choices.find(option => option.id === (agent.cli ?? agent.provider));
  const status = node('div', { class: 'stack agent-run-result', role: 'status', id: 'agent-run-result' });
  const ruleStatus = node('section', { class: 'stack bot-schedule', id: 'bot-schedule-preview', 'aria-label': '定时与自动化' });
  const prompt = node('textarea', { name: 'prompt', required: true, rows: 5, maxlength: 2000,
    placeholder: '写下临时任务，可以粘贴相关资料。' });
  const latest = '/api/studio/run?id=' + encodeURIComponent(agent.id);
  let requestId, submittedPrompt;
  const visible = () => dialog.open && $('#agent-run-result') === status;
  function show(run) {
    if (!visible() || !run) return;
    if (run.state === 'running') {
      status.replaceChildren(text(eggCliLabel(run.cli) + ' 正在执行…'));
      return;
    }
    status.replaceChildren(node('div', { class: 'row-label' },
      badge(run.state === 'finished' ? '已完成' : '中断', run.state === 'finished' ? 'success' : 'warning'), text(date(run.updated_at))),
    text(run.output, 'preline'));
  }
  const runForm = dialogForm('运行任务', [
    field('临时任务', prompt), status
  ], async form => {
    const task = form.get('prompt').trim();
    if (!requestId || submittedPrompt !== task) {
      requestId = newId();
      submittedPrompt = task;
    }
    status.replaceChildren(text((cli?.label ?? 'CLI') + ' 正在执行…'));
    const run = await api('/api/studio/run', { id: requestId, agentId: agent.id, prompt: task });
    show(run);
    if (run.state !== 'running') requestId = null;
    await load(); render();
  });
  const hasConversation = studioData().canChatBots;
  const deleteAction = !agent.builtin && node('div', { class: 'bot-danger-zone' },
    node('button', { type: 'button', class: 'button danger-outline', onclick: () => confirmDeleteBot('agent', agent) }, '删除 Bot'));
  openDialog(agent.name, agentSettingsForm(agent, true), model.desk.autoloop && ruleStatus,
    !hasConversation && node('details', { class: 'bot-manual', open: openRun }, node('summary', {}, '手动运行临时任务'), runForm),
    deleteAction);
  if (openRun && !hasConversation) prompt.focus();
  async function refresh() {
    try {
      const { run } = await api(latest);
      if (!visible() || (requestId && requestId !== run?.id)) return;
      show(run);
      if (run?.state === 'running') setTimeout(refresh, 1800);
    } catch (error) {
      if (visible() && !requestId) status.replaceChildren(text(error.message));
    }
  }
  if (model.desk.autoloop) {
    const ruleVisible = () => dialog.open && $('#bot-schedule-preview') === ruleStatus;
    const showRules = button('定时规则', () => botRulesDialog('agent', agent));
    ruleStatus.append(showRules, text('正在读取自动化状态…'));
    void api('/api/autoloop').then(snapshot => {
      if (!ruleVisible()) return;
      const rules = (snapshot.configuration?.rules ?? []).filter(rule => rule.botKind === 'agent' && rule.botId === agent.id);
      const lines = (snapshot.state?.lines ?? []).filter(line => rules.some(rule => rule.name === line.name));
      const recent = snapshot.state?.runs?.find(run => rules.some(rule => rule.name === run.rule));
      ruleStatus.replaceChildren(node('div', { class: 'actions' }, showRules,
        !rules.length && badge('未绑定定时'), rules.length && badge(rules.length + ' 条规则')),
      ...lines.map(line => text(line.name + (line.paused ? ' · 已暂停' : line.next ? ' · 下次运行 ' + date(line.next) : ' · 事件触发'))),
      recent ? row(flex(text('最近一次自动化'), badge(autoRunState[recent.state] ?? recent.state)),
        text(recent.summary || recent.error || date(recent.createdAt)),
        !hasConversation && linkButton('查看轮次', () => autoloopWhy(recent.id)))
        : text(snapshot.online ? '尚未有自动化运行记录。' : snapshot.note));
    }).catch(error => { if (ruleVisible()) ruleStatus.replaceChildren(showRules, text(error.message)); });
  }
  if (!hasConversation) void refresh();
}

function openEggCliSettings(draft) {
  const { cli, choices, model: currentModel = '' } = eggData();
  const options = node('select', { name: 'cli', required: true },
    choices.map(choice => node('option', { value: choice.id, disabled: !choice.available },
      choice.label + (choice.available ? '' : '（本机未找到）'))));
  options.value = cli;
  const modelPicker = modelSelect(choices, cli, currentModel);
  options.addEventListener('change', () => modelPicker.sync(options.value, ''));
  openDialog('配置 Egg Bot 的 CLI', dialogForm('保存 CLI', [
    field('生成 CLI', options),
    field('生成模型', modelPicker.control),
    node('div', { class: 'actions' }, linkButton('返回 Egg Bot', () => openEggBot(draft)))
  ], async form => {
    const selectedModel = form.get('model') ?? '';
    const payload = { cli: form.get('cli'), ...(selectedModel || currentModel ? { model: selectedModel } : {}) };
    model.desk.egg = await api('/api/studio/egg/settings', payload);
    render();
    openEggBot(draft);
    notify('已保存 ' + eggCliLabel(eggData().cli) + (eggData().model ? ' · ' + eggData().model : ''));
  }));
}

function openEggBot(draft = '') {
  const { cli, model: eggModel = '' } = eggData();
  const label = eggCliLabel(cli);
  const prompt = node('textarea', { name: 'prompt', required: true, maxlength: 2000, rows: 5,
    placeholder: '描述想要创建的 Agent 或工作流，支持同时写明定时周期（Ctrl/Cmd + Enter 快捷创建）' });
  prompt.value = draft;
  const examples = [
    ['每日 AI 简报（定时）', '创建一个每天早上 9 点整理 AI 行业关键动态并给出行动建议的助手，使用 Antigravity (AGY) 执行。'],
    ['代码评审专家', '创建一个严谨的代码审查助手，负责找出潜在 Bug、性能隐患和可维护性改进点。'],
    ['双节点研究工作流', '建一个资料分析工作流：先由研究助手梳理背景与关键事实，再由总结助手提炼可执行结论。']
  ];
  const status = node('p', { id: 'egg-status', role: 'status', class: 'muted', hidden: true });
  const form = dialogForm('生成并创建', [
    node('div', { class: 'row-label' }, text('生成 CLI · ' + label + (eggModel ? ' · ' + eggModel : '')), linkButton('配置 CLI', () => openEggCliSettings(prompt.value))),
    field('描述要创建的 Agent 或工作流', prompt),
    node('div', { class: 'query-examples', 'aria-label': '创建示例' },
      examples.map(([title, sample]) => node('button', { type: 'button', class: 'chip', onclick: () => {
        prompt.value = sample;
        prompt.focus();
      } }, title))),
    status
  ], async form => {
    status.hidden = false;
    status.textContent = label + ' 正在生成项目…';
    const visible = () => dialog.open && $('#egg-status') === status;
    try {
      const { kind, project, automation, automationError } = await api('/api/studio/egg', { cli, prompt: form.get('prompt') });
      const message = '已创建「' + project.name + '」' + (automation ? '，已保存定时规则' : '')
        + (automationError ? '，定时尚未保存：' + automationError : '');
      if (visible()) {
        model.studioKind = kind;
        model.studioSearch = '';
        await saved(message);
      } else {
        await load(); render(); notify(message);
      }
    } catch (error) {
      if (visible()) throw error;
      notify(error.message, true);
    } finally {
      status.hidden = true;
    }
  });
  prompt.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit?.();
    }
  });
  openDialog('Egg Bot', form);
}

function editCliDirectory(cli) {
  const directory = input('directory', { maxlength: 1000, placeholder: '留空使用 PATH 自动查找' });
  directory.value = cli.directory ?? '';
  openDialog(cli.label + ' 安装目录', dialogForm('保存目录', [
    field('启动文件所在目录', directory),
    text('填包含启动文件的绝对目录。留空恢复自动查找。')
  ], async form => {
    model.desk.egg = await api('/api/cli/directory', { cli: cli.id, directory: form.get('directory') });
    dialog.close();
    render();
    notify('已保存 ' + cli.label + ' 安装目录');
  }));
}

function cliSettingsPage() {
  const cards = eggData().choices.map(cli => {
    const location = cli.executable ?? (cli.directory || 'PATH 中未找到启动文件');
    return panel(cli.label, row(
      node('div', { class: 'stack' },
        flex(badge(cli.directory ? '手动指定' : '自动查找'), badge(cli.available ? '已找到' : '未找到', cli.available ? 'success' : 'warning')),
        text(location, 'muted wrap')),
      button('设置目录', () => editCliDirectory(cli))));
  });
  return [heading('CLI 设置', '为工作台配置各 CLI 的安装目录。'),
    !studioData().canRunAgents && text('普通 Agent 的执行入口将在工作台服务更新后显示。'),
    node('div', { class: 'stack cli-settings' }, cards)];
}

function editStudioWorkflow(workflow, fromCard = false) {
  if (studioData().canEditWorkflowGraph) { openWorkflowGraph(workflow); return; }
  const name = input('name', { required: true, maxlength: 100, placeholder: '例如：每周项目跟进' });
  name.value = workflow?.name ?? '';
  const description = node('textarea', { name: 'description', maxlength: 600 });
  description.value = workflow?.description ?? '';
  const selected = new Set(workflow?.agentNodes.map(agent => agent.id));
  const options = studioData().agents.filter(agent => !agent.builtin || selected.has(agent.id));
  const refs = node('fieldset', { class: 'agent-reference-list' }, node('legend', {}, '引用全局 Agent'),
    options.length ? options.map(agent => node('label', { class: 'checkline' },
      input('agentId', { type: 'checkbox', value: agent.id, checked: selected.has(agent.id) }),
      agent.name + ' · ' + formatAgent(agent.provider)))
      : text('还没有全局 Agent。可以先保存工作流，再到 Agent 分类创建。'));
  openDialog(workflow ? '配置工作流' : '新建工作流项目', fromCard && node('div', { class: 'actions' },
    button('打开画布', () => { dialog.close(); openWorkflow({ id: workflow.id }); }),
    model.desk.autoloop && button('定时规则', () => botRulesDialog('workflow', workflow))), dialogForm('保存工作流', [
    field('名称', name), field('说明', description), refs
  ], async form => {
    await api('/api/studio/workflows', {
      name: form.get('name'), description: form.get('description'), agentIds: form.getAll('agentId'),
      ...(workflow ? { id: workflow.id } : {})
    });
    if (!workflow) { model.studioKind = 'workflow'; model.studioSearch = ''; }
    if (workflowDialog.open) model.step = 'input';
    await saved(workflow ? '工作流已更新' : '工作流已创建');
  }));
}

function openWorkflowGraph(workflow) {
  openWorkflowStudio(workflow, {
    api, node, select, field, input, button, linkButton, text, badge,
    eggCliLabel, chatRichBody, newId, notify, load, render,
    botRulesDialog, confirmDeleteBot, openEggBot, editStudioAgent,
    studioData, model, workflowDialog, workflowContent, dialog
  });
}

function newStudioProject() {
  const option = (label, hint, action) => node('button', { class: 'project-type-choice', type: 'button', onclick: action },
    node('strong', {}, label), node('span', {}, hint));
  openDialog('新建 Bot', node('div', { class: 'project-type-options' },
    option('Agent', '创建可以被多个工作流引用的全局 Agent。', () => editStudioAgent()),
    option('工作流', '选择要引用的 Agent，组成一个可以运行的工作流。', () => editStudioWorkflow())));
}

function chatText(body) {
  const spans = body.split(/(\[[^\]\r\n]{1,160}\]\(https?:\/\/[^\s<>()]+\)|\*\*[^*\r\n]{1,320}\*\*|`[^`\r\n]{1,160}`|https?:\/\/[^\s<>()\[\]{}"，。、！？；]+[^\s<>()\[\]{}"，。、！？；.,])/g);
  return spans.map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith('**')) return node('strong', {}, part.slice(2, -2));
    if (part.startsWith('`')) return node('code', { class: 'inline-code' }, part.slice(1, -1));
    const link = /^\[([^\]]+)\]\((https?:\/\/.+)\)$/.exec(part);
    return node('a', { href: link?.[2] ?? part, target: '_blank', rel: 'noopener noreferrer' }, link?.[1] ?? part);
  });
}

function renderMarkdownSegment(segment) {
  const lines = segment.replace(/\r\n/g, '\n').split('\n');
  const nodes = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) { i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push(node('hr', { class: 'chat-md-hr' }));
      i++; continue;
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      nodes.push(node('h4', { class: 'chat-md-h level-' + headingMatch[1].length }, chatText(headingMatch[2])));
      i++; continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      nodes.push(node('blockquote', { class: 'chat-md-quote' }, node('p', { class: 'preline' }, chatText(quoteLines.join('\n')))));
      continue;
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(node('li', {}, chatText(lines[i].trim().replace(/^[-*•]\s+/, ''))));
        i++;
      }
      nodes.push(node('ul', { class: 'chat-md-list' }, items));
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(node('li', {}, chatText(lines[i].trim().replace(/^\d+\.\s+/, ''))));
        i++;
      }
      nodes.push(node('ol', { class: 'chat-md-list' }, items));
      continue;
    }
    const para = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur || /^(#{1,3})\s+/.test(cur) || /^>\s?/.test(cur) || /^[-*•]\s+/.test(cur) || /^\d+\.\s+/.test(cur) || /^(-{3,}|\*{3,}|_{3,})$/.test(cur)) break;
      para.push(lines[i]);
      i++;
    }
    if (para.length) nodes.push(node('p', { class: 'preline' }, chatText(para.join('\n'))));
  }
  return nodes;
}

function chatRichBody(body) {
  const blocks = String(body ?? '').split(/(```[A-Za-z0-9_-]*\r?\n[\s\S]*?```)/g);
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const chunk = blocks[i];
    if (!chunk) continue;
    if (i % 2 === 1) {
      const match = /^```([A-Za-z0-9_-]*)\r?\n([\s\S]*?)```$/.exec(chunk);
      const lang = match?.[1] || 'code';
      const code = (match?.[2] ?? '').replace(/\n$/, '');
      const copyBtn = node('button', { type: 'button', class: 'code-copy', onclick: event => copyText(code, event.target) }, '复制');
      out.push(node('div', { class: 'chat-code-block' },
        node('div', { class: 'chat-code-head' }, node('span', {}, lang), copyBtn),
        node('pre', {}, node('code', {}, code))));
      continue;
    }
    const textChunk = chunk.replace(/^\n+|\n+$/g, '');
    if (!textChunk) continue;
    out.push(...renderMarkdownSegment(textChunk));
  }
  return out.length ? out : [node('p', { class: 'preline' }, '')];
}

function chatMessage(message, nodeOutputs, onRetry) {
  const pretty = { finished: '已完成', running: '正在回复…', interrupted: '原回复未确认', ...autoRunState };
  const body = message.text || message.error || (message.state && pretty[message.state]) || '';
  const stateTone = ['running', 'queued', 'claimed'].includes(message.state) ? ' is-running'
    : ['failed', 'interrupted'].includes(message.state) ? ' is-failed' : '';
  const canCopy = message.role !== 'user' && Boolean(message.text?.trim());
  const copyBtn = canCopy && node('button', { type: 'button', class: 'chat-copy-btn',
    onclick: event => copyText(message.text, event.target) }, '复制');
  const retryBtn = onRetry && ['failed', 'interrupted'].includes(message.state) && node('button', {
    type: 'button', class: 'chat-retry-btn', onclick: onRetry
  }, '重试');
  return node('article', { class: 'bot-chat-message ' + (message.role === 'user' ? 'is-user' : 'is-bot') + stateTone },
    node('header', {}, node('strong', {}, message.role === 'user' ? '你' : message.label),
      message.at && node('time', { datetime: message.at }, date(message.at)),
      (retryBtn || copyBtn) && node('span', { class: 'chat-msg-actions' }, retryBtn, copyBtn)),
    ...chatRichBody(body), Boolean(message.summaryOnly) && text('执行方只留有摘要。'),
    message.hasNodes && nodeOutputs(message));
}

function openBotConversation(kind, bot, selectedRule) {
  const apiPath = '/api/studio/conversation';
  const endpoint = apiPath + '?' + new URLSearchParams({ kind, id: bot.id });
  const messages = node('div', { id: 'bot-conversation-thread', class: 'bot-chat-thread', role: 'log', 'aria-label': 'Bot 会话' }, text('正在读取会话…'));
  const jumpBottomBtn = node('button', { type: 'button', class: 'chat-jump-bottom', hidden: true, onclick: () => {
    messages.scrollTop = messages.scrollHeight;
    jumpBottomBtn.hidden = true;
  } }, '↓ 回到底部');
  const stage = node('div', { class: 'bot-chat-stage' }, messages, jumpBottomBtn);
  const feedback = node('p', { class: 'muted chat-feedback', role: 'status', hidden: true });
  const prompt = node('textarea', { name: 'prompt', rows: 2, maxlength: 2000, required: true, 'aria-label': '消息', placeholder: '发消息或接着提问（Ctrl/Cmd + Enter 快捷发送）' });
  const rules = (studioData().botRules ?? []).filter(rule => rule.botKind === kind && rule.botId === bot.id);
  const ruleSelect = select(rules.map(rule => [rule.name, rule.name]), selectedRule ?? rules[0]?.name, { 'aria-label': '预设任务' });
  const visible = () => dialog.open && $('#bot-conversation-thread') === messages;
  function update(note, busy = false) {
    feedback.textContent = note;
    feedback.hidden = !note;
    feedback.classList.toggle('is-busy', busy);
  }
  let timer, pendingRead = 0, lastView, lastData = [], requestId, requestPrompt, awaitingAck;
  let filterMode = 'all', searchTerm = '';
  const openRuns = new Set();

  const searchBox = input('chatSearch', { type: 'search', class: 'chat-search-input', 'aria-label': '搜索会话消息', placeholder: '搜索本会话消息…' });
  const countBadge = node('span', { class: 'chat-count-note' }, '');
  const filterDefs = [['all', '全部'], ['chat', '对话'], ['auto', '自动运行'], ['error', '异常']];
  const filterButtons = filterDefs.map(([id, label]) => {
    const btn = node('button', { type: 'button', class: 'chat-filter-pill', 'aria-pressed': String(id === 'all'), onclick: () => {
      filterMode = id;
      for (const item of filterButtons) item.el.setAttribute('aria-pressed', String(item.id === filterMode));
      renderThread(false);
    } }, label);
    return { id, el: btn };
  });
  const exportBtn = node('button', { type: 'button', class: 'chat-export-btn', onclick: event => {
    if (!lastData.length) { notify('当前会话还没有可导出的消息'); return; }
    const header = ['# ' + bot.name + ' · 会话记录', '',
      '- 类型：' + (kind === 'agent' ? 'Agent (' + eggCliLabel(bot.cli) + (bot.model ? ' / ' + bot.model : '') + ')' : '工作流'),
      '- 导出时间：' + date(new Date().toISOString()),
      '- 消息数：' + lastData.length, '', '---', ''];
    const body = lastData.map(item => {
      const who = item.role === 'user' ? '你' : (item.label || bot.name);
      const stamp = item.at ? ' (' + date(item.at) + ')' : '';
      const content = item.text || item.error || item.state || '';
      return '### ' + who + stamp + '\n\n' + content + '\n';
    });
    const safeName = (bot.name || 'bot').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 40) + '-chat.md';
    downloadMarkdown(safeName, [...header, ...body].join('\n'), event.target);
  } }, '导出 .md');
  const chatToolbar = node('div', { class: 'bot-chat-toolbar' },
    searchBox,
    node('div', { class: 'chat-filter-group', role: 'group', 'aria-label': '筛选消息来源' }, filterButtons.map(item => item.el)),
    countBadge,
    exportBtn);

  searchBox.addEventListener('input', () => {
    searchTerm = searchBox.value.trim().toLocaleLowerCase();
    renderThread(false);
  });
  messages.addEventListener?.('scroll', () => {
    const distance = (messages.scrollHeight ?? 0) - (messages.scrollTop ?? 0) - (messages.clientHeight ?? 0);
    jumpBottomBtn.hidden = distance < 64;
  });

  function matchesFilter(item) {
    if (filterMode === 'chat' && (item.source === 'autoloop' || String(item.id ?? '').startsWith('autoloop/'))) return false;
    if (filterMode === 'auto' && !(item.source === 'autoloop' || String(item.id ?? '').startsWith('autoloop/'))) return false;
    if (filterMode === 'error' && !(['failed', 'interrupted', 'unknown'].includes(item.state) || item.error)) return false;
    if (searchTerm) {
      const hay = [item.label, item.text, item.error, item.state].filter(Boolean).join(' ').toLocaleLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  }

  function renderThread(follow) {
    const filtered = lastData.filter(matchesFilter);
    countBadge.textContent = lastData.length
      ? (filtered.length === lastData.length ? '共 ' + lastData.length + ' 条' : '匹配 ' + filtered.length + ' / ' + lastData.length)
      : '';
    if (!lastData.length) {
      messages.replaceChildren(text('发一条消息开始会话。'));
      jumpBottomBtn.hidden = true;
      return;
    }
    if (!filtered.length) {
      messages.replaceChildren(empty('没有匹配当前筛选条件的消息。'));
      jumpBottomBtn.hidden = true;
      return;
    }
    const items = [];
    let prevDay = '';
    const userPromptByTurn = new Map();
    for (const entry of lastData) {
      if (entry.role === 'user' && typeof entry.id === 'string' && entry.id.endsWith('/user')) {
        userPromptByTurn.set(entry.id.slice(0, -5), entry.text);
      }
    }
    for (const item of filtered) {
      if (item.at) {
        const bucket = dayBucket(item.at);
        if (bucket.key !== prevDay) {
          prevDay = bucket.key;
          items.push(node('div', { class: 'chat-date-divider', role: 'separator' }, node('span', {}, bucket.label)));
        }
      }
      const turnId = typeof item.id === 'string' && item.id.endsWith('/bot') ? item.id.slice(0, -4) : '';
      const retryPrompt = turnId ? userPromptByTurn.get(turnId) : '';
      const onRetry = retryPrompt ? () => {
        prompt.value = retryPrompt;
        prompt.focus?.();
        form.requestSubmit?.();
      } : null;
      items.push(chatMessage(item, nodeOutputs, onRetry));
    }
    messages.replaceChildren(...items);
    if (follow) {
      messages.scrollTop = messages.scrollHeight;
      jumpBottomBtn.hidden = true;
    }
  }

  function nodeOutputs(message) {
    const box = node('div', { class: 'workflow-node-output-list stack' }, text('正在读取节点…'));
    const states = { waiting: '等待上游', running: '执行中', finished: '已完成', failed: '失败', skipped: '已跳过' };
    const details = node('details', { class: 'workflow-node-outputs', open: openRuns.has(message.id) }, node('summary', {}, '节点输出'), box);
    let poll, last, loading = false;
    async function read() {
      if (!details.open || !visible() || loading) return;
      loading = true;
      try {
        const query = new URLSearchParams({ id: bot.id, run: message.id });
        const { nodes } = await api('/api/studio/workflow-nodes?' + query);
        if (!visible() || !details.open) return;
        const next = JSON.stringify(nodes);
        if (next !== last) {
          last = next;
          box.replaceChildren(...(nodes.length ? nodes.map(item => node('section', { class: 'workflow-node-output' },
            flex(node('strong', {}, item.name), badge(states[item.state] ?? item.state,
              item.state === 'finished' ? 'success' : item.state === 'failed' ? 'fail' : item.state === 'running' ? '' : 'dim')),
            item.output && node('p', { class: 'preline' }, chatText(item.output)))) : [text('尚无可读节点输出。')]));
        }
      } catch (failure) { if (visible() && details.open && last === undefined) box.replaceChildren(text(failure.message)); }
      finally {
        loading = false;
        if (visible() && details.open && details.isConnected && ['running', 'claimed', 'queued'].includes(message.state)) poll = setTimeout(read, 1800);
      }
    }
    details.addEventListener('toggle', () => {
      clearTimeout(poll);
      if (details.open) { openRuns.add(message.id); void read(); }
      else openRuns.delete(message.id);
    });
    return details;
  }

  async function refresh() {
    clearTimeout(timer);
    if (!visible()) return;
    const serial = ++pendingRead;
    let refreshIn = 9000;
    try {
      const current = await api(endpoint);
      if (!visible() || pendingRead !== serial) return;
      const data = current.messages;
      const nextView = JSON.stringify(data);
      refreshIn = current.active || awaitingAck ? 2000 : 9000;
      if (awaitingAck && data.some(message => message.id === awaitingAck)) { awaitingAck = null; update(''); }
      if (nextView !== lastView) {
        const follow = lastView === undefined || ((messages.scrollHeight ?? 0) - (messages.scrollTop ?? 0) - (messages.clientHeight ?? 0) < 48);
        lastView = nextView;
        lastData = data;
        renderThread(follow);
      }
    } catch (error) {
      if (visible() && lastView === undefined) messages.replaceChildren(text(error.message));
    } finally {
      if (visible() && pendingRead === serial) timer = setTimeout(refresh, refreshIn);
    }
  }

  const startRule = node('button', { type: 'button', class: 'button secondary', onclick: async () => {
    if (startRule.disabled || !ruleSelect.value) return;
    startRule.disabled = true;
    try {
      const receipt = await api('/api/autoloop/action', { target: 'rule', action: 'run', id: ruleSelect.value, confirmed: true, reason: '从 Bot 会话运行' });
      awaitingAck = receipt.run ? 'autoloop/' + receipt.run : null;
      update(receipt.run ? '已入队 · #' + receipt.run : '已提交');
      await refresh();
    } catch (error) {
      if (error instanceof TypeError || error.message.includes('未返回回执')) { update('未确认是否已入队，正在读取会话。'); void refresh(); return; }
      update(error.message);
    }
    startRule.disabled = false;
  } }, '运行预设任务');

  let sentInSession = false;
  const form = dialogForm('发送', [prompt], async fields => {
    const value = fields.get('prompt').trim();
    if (!requestId || requestPrompt !== value) { requestPrompt = value; requestId = newId(); }
    awaitingAck = requestId + '/user';
    sentInSession = true;
    update('正在思考并生成回复…', true); void refresh();
    try {
      await api(apiPath, { kind, botId: bot.id, id: requestId, prompt: value, ...(kind === 'workflow' && { background: true }) });
      if (!visible()) return;
      requestId = null; prompt.value = ''; awaitingAck = null; update('');
    } catch (error) {
      if (visible()) update(error instanceof TypeError ? '连接中断，正在读回发送状态。' : error.message);
    } finally { if (visible()) await refresh(); }
  });

  prompt.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit?.();
    }
  });
  const onChatClose = () => {
    clearTimeout(timer);
    dialog.removeEventListener?.('close', onChatClose);
    if (sentInSession) void load().then(() => { if (!dialog.open) render(); }).catch(() => {});
  };
  dialog.addEventListener?.('close', onChatClose);
  const quickEdit = kind === 'agent'
    ? node('button', { type: 'button', class: 'chat-meta-action', onclick: () => openStudioAgent(bot) }, '配置 Agent')
    : node('button', { type: 'button', class: 'chat-meta-action', onclick: () => { dialog.close(); editStudioWorkflow(bot, true); } }, '编辑画布');
  const chatMeta = kind === 'agent'
    ? node('div', { class: 'bot-chat-meta' }, badge(eggCliLabel(bot.cli), 'dim'), bot.model && badge(bot.model),
      bot.description && node('span', { class: 'bot-chat-desc', title: bot.description }, bot.description), quickEdit)
    : node('div', { class: 'bot-chat-meta' }, badge('工作流', 'dim'), badge((bot.agentNodes?.length ?? 0) + ' 个 Agent', 'dim'),
      bot.description && node('span', { class: 'bot-chat-desc', title: bot.description }, bot.description), quickEdit);
  openDialog(bot.name, node('section', { class: 'bot-chat' },
    chatMeta,
    chatToolbar,
    rules.length > 0 && node('div', { class: 'bot-chat-tools actions' }, rules.length > 1 && ruleSelect, startRule),
    stage, feedback, form));
  void refresh();
}

function studioCards() {
  const { agents, workflows, canChatBots, canRunAgents, botRules = [] } = studioData();
  const bound = (kind, id) => botRules.filter(rule => rule.botKind === kind && rule.botId === id);
  const convByKey = new Map((model.desk.conversations ?? []).map(item => [item.bot_kind + '/' + item.bot_id, item]));
  const convHint = (kind, id) => {
    const conv = convByKey.get(kind + '/' + id);
    return conv ? conv.turns + ' 轮对话' : '';
  };
  if (model.studioKind === 'agent') return agents.map(agent => ({
    id: agent.id, title: agent.name, kind: agent.builtin ? '创建助手' : '全局 Agent',
    type: agent.builtin ? eggCliLabel(eggData().cli) : canRunAgents ? eggCliLabel(agent.cli) : formatAgent(agent.provider),
    model: agent.builtin ? eggData().model : agent.model,
    icon: agent.builtin ? 'egg' : agent.cli === 'agy' ? 'agy' : agent.provider,
    pinnedAt: agent.pinned_at, body: agent.description, at: agent.updated_at,
    rules: bound('agent', agent.id),
    run: !canChatBots && !agent.builtin && canRunAgents && (() => bound('agent', agent.id).length > 1
      ? botRulesDialog('agent', agent) : openStudioAgent(agent, true)),
    note: agent.builtin ? '' : [convHint('agent', agent.id), agent.reference_count + ' 个工作流引用'].filter(Boolean).join(' · '),
    edit: canChatBots && (agent.builtin ? () => openEggCliSettings() : () => openStudioAgent(agent)),
    action: () => agent.builtin ? openEggBot() : canChatBots ? openBotConversation('agent', agent)
      : canRunAgents ? openStudioAgent(agent) : editStudioAgent(agent)
  }));
  return workflows.map(flow => ({
    id: flow.id, title: flow.name, kind: '工作流', pinnedAt: flow.pinned_at,
    rules: bound('workflow', flow.id),
    run: !canChatBots && model.desk.autoloop && (() => botRulesDialog('workflow', flow)),
    type: flow.agentNodes.length ? flow.agentNodes.length + ' 个 Agent 引用' : '未配置 Agent',
    body: flow.description || flow.agentNodes.map(agent => agent.name).join('、'),
    note: convHint('workflow', flow.id),
    at: flow.updated_at, edit: canChatBots && (() => editStudioWorkflow(flow, true)),
    action: () => canChatBots ? openBotConversation('workflow', flow) : openWorkflow({ id: flow.id })
  }));
}

async function runStudioCard(card, control) {
  if (card.rules.length !== 1) { card.run(); return; }
  const rule = card.rules[0];
  control.disabled = true;
  try {
    const receipt = await api('/api/autoloop/action', { target: 'rule', action: 'run', id: rule.name, confirmed: true,
      reason: '从工作室卡片运行' });
    notify(card.title + (receipt.run ? ' 已入队 · 轮次 #' + receipt.run : ' 已提交'));
  } catch (error) {
    if (error instanceof TypeError || error.message.includes('未返回回执')) {
      notify('无法确认是否已提交，请先查看原轮次。', true);
      return;
    }
    notify(error.message, true);
  }
  control.disabled = false;
}

function renderStudioCard(card, kind, refreshCards) {
  const pinned = Boolean(card.pinnedAt);
  const label = (pinned ? '取消置顶 ' : '置顶 ') + card.title;
  const pin = node('button', { id: 'studio-pin-' + card.id, class: 'studio-pin', type: 'button',
    'aria-label': label, 'aria-pressed': String(pinned), title: label, onclick: async () => {
      if (pin.disabled) return;
      pin.disabled = true;
      try {
        const receipt = await api('/api/studio/pin', { id: card.id, kind, pinned: !pinned });
        const studio = studioData();
        const item = (kind === 'agent' ? studio.agents : studio.workflows).find(entry => entry.id === card.id);
        if (item) item.pinned_at = receipt.pinned_at;
        notify(receipt.pinned_at ? '已置顶' : '已取消置顶');
        refreshCards(card.id);
      } catch (error) { notify(error.message, true); }
      finally { pin.disabled = false; }
    } }, node('span', { 'aria-hidden': 'true' }, pinned ? '★' : '☆'), pinned ? '取消置顶' : '置顶');
  const run = card.run && node('button', { type: 'button', class: 'button primary studio-run', 'aria-label': '运行 ' + card.title,
    onclick: event => { if (!event.target.disabled) void runStudioCard(card, event.target); } }, '运行');
  const edit = card.edit && node('button', { type: 'button', class: 'button secondary studio-edit', 'aria-label': '编辑 ' + card.title,
    onclick: card.edit }, '编辑');
  return node('article', { class: pinned ? 'studio-card is-pinned' : 'studio-card' },
    node('button', { class: 'studio-card-open', type: 'button', 'data-studio-id': card.id, onclick: card.action },
      node('span', { class: 'studio-card-head' }, kind === 'agent' ? botAvatar(card.icon, 'studio-card-icon')
        : node('span', { class: 'studio-card-icon workflow-icon', 'aria-hidden': 'true' }),
        node('strong', {}, card.title)),
      node('span', { class: 'studio-card-body' }, card.body),
      node('span', { class: 'studio-card-tags' }, badge(card.kind, 'dim'), badge(card.type, 'dim'),
        card.model && badge(card.model),
        card.rules?.length > 0 && badge(card.rules.length === 1 ? card.rules[0].when.cron ?? '事件触发' : card.rules.length + ' 条规则'),
        pinned && node('span', { class: 'badge studio-pin-state' }, '已置顶')),
      node('span', { class: 'studio-card-foot' }, card.at && date(card.at), card.note)),
    node('div', { class: 'studio-card-actions' }, run, edit, pin));
}

function overview() {
  const gallery = node('div', { id: 'studio-gallery', class: 'studio-gallery', 'aria-label': '工作室卡片' });
  const kind = model.studioKind;
  const sort = select([['recent', '最近更新'], ['name', '名称']], model.studioSort, { 'aria-label': '卡片排序' });
  const isAgent = model.studioKind === 'agent';
  const search = input('studio-search', { type: 'search', class: 'studio-search', 'aria-label': '搜索工作室',
    placeholder: isAgent ? '搜索全局 Agent' : '搜索自建工作流' });
  search.value = model.studioSearch;
  function refreshCards(id) {
    if (document.getElementById('studio-gallery') === gallery) {
      drawCards();
      document.getElementById('studio-pin-' + id)?.focus();
    } else if (route().page === 'overview' && model.studioKind === kind) {
      render();
    }
  }
  function drawCards() {
    const term = model.studioSearch.trim().toLocaleLowerCase();
    const all = studioCards();
    const cards = all.filter(card => !term || (card.title + ' ' + card.body).toLocaleLowerCase().includes(term));
    cards.sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '')
      || (model.studioSort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : (b.at ?? '').localeCompare(a.at ?? '')));
    if (!cards.length) {
      gallery.replaceChildren(node('div', { class: 'studio-empty' },
        node('h2', {}, all.length ? '没有匹配的记录' : isAgent ? '还没有全局 Agent' : '还没有自建工作流'),
        !all.length && text(isAgent ? '创建后可在多个工作流里引用。' : '创建工作流后可从全局 Agent 库选择节点。')));
      return;
    }
    gallery.replaceChildren(...cards.map(card => renderStudioCard(card, kind, refreshCards)));
  }
  for (const [control, state] of [[sort, 'studioSort'], [search, 'studioSearch']])
    control.addEventListener(control === search ? 'input' : 'change', () => { model[state] = control.value; drawCards(); });
  drawCards();
  const counts = { agent: studioData().agents.length, workflow: studioData().workflows.length };
  const tab = (id, title) => node('button', { type: 'button', class: 'studio-tab', 'data-studio-kind': id,
    'aria-pressed': String(model.studioKind === id), onclick: () => {
      if (model.studioKind === id) return;
      model.studioKind = id;
      model.studioSearch = '';
      render();
    } }, title, node('span', { class: 'tab-count' }, counts[id]));
  return [
    heading('工作室', '', button('新建 Bot', newStudioProject, 'primary')),
    node('div', { class: 'studio-navigation' }, node('div', { class: 'studio-tabs', 'aria-label': '工作室分类' },
      tab('workflow', '工作流'), tab('agent', 'Agent')),
      node('div', { class: 'studio-utilities' }, text('内置工具'),
        node('button', { type: 'button', class: 'button secondary', id: 'builtin-query', onclick: () => openWorkflow() }, '统一询问'),
        button('目录规划下发', dispatchDialog), node('a', { href: '#directories' }, '管理工作目录'))),
    node('div', { class: 'studio-toolbar' }, node('label', { class: 'filter-control' }, '排序', sort), search),
    gallery
  ];
}
function inbox() {
  const all = model.desk.reports;
  const unreadReports = all.filter(r => !r.read_at);
  const decisionCount = all.filter(r => r.kind === 'decision' && !r.answered_at).length;
  const blockedCount = all.filter(r => r.kind === 'blocked').length;
  const finishedCount = all.filter(r => r.kind === 'finished').length;
  const listBox = node('div', { class: 'list detail' });
  const kind = select([['', '全部类型'], ...Object.entries(kinds)], model.reportKind, { 'aria-label': '筛选汇报类型' });
  const search = input('reportSearch', { type: 'search', class: 'filter-search', 'aria-label': '搜索汇报', placeholder: '搜索标题、项目或内容…' });
  search.value = model.reportSearch;
  const unread = input('unread', { type: 'checkbox', checked: model.unreadOnly, onchange: e => {
    model.unreadOnly = e.target.checked; render();
  } });
  function refreshList() {
    const term = model.reportSearch.trim().toLocaleLowerCase();
    const visible = all.filter(r => (!model.reportKind || r.kind === model.reportKind)
      && (!model.unreadOnly || !r.read_at)
      && (!term || [r.title, r.body, r.project, r.task, formatAgent(r.agent)].filter(Boolean).join(' ').toLocaleLowerCase().includes(term)));
    listBox.replaceChildren(...(visible.length ? visible.map(reportRow) : [empty('没有符合条件的汇报。')]));
  }
  kind.addEventListener('change', () => { model.reportKind = kind.value; render(); });
  search.addEventListener('input', () => { model.reportSearch = search.value; refreshList(); });
  refreshList();

  const kpiTile = (label, value, active, tone, onclick) => node('button', {
    type: 'button',
    class: 'kpi-card' + (active ? ' is-active' : '') + (tone ? ' is-' + tone : ''),
    'aria-pressed': String(active),
    onclick
  }, node('span', { class: 'kpi-label' }, label), node('strong', { class: 'kpi-value' }, value));

  const triage = node('div', { class: 'kpi-strip', 'aria-label': '汇报快速筛选' },
    kpiTile('全部汇报', all.length, !model.reportKind && !model.unreadOnly, '', () => { model.reportKind = ''; model.unreadOnly = false; render(); }),
    kpiTile('未读', unreadReports.length, model.unreadOnly && !model.reportKind, unreadReports.length ? 'accent' : '', () => { model.reportKind = ''; model.unreadOnly = !model.unreadOnly; render(); }),
    kpiTile('待决定', decisionCount, model.reportKind === 'decision', decisionCount ? 'warning' : '', () => { model.reportKind = model.reportKind === 'decision' ? '' : 'decision'; model.unreadOnly = false; render(); }),
    kpiTile('阻塞', blockedCount, model.reportKind === 'blocked', blockedCount ? 'danger' : '', () => { model.reportKind = model.reportKind === 'blocked' ? '' : 'blocked'; model.unreadOnly = false; render(); }),
    kpiTile('结束汇报', finishedCount, model.reportKind === 'finished', 'success', () => { model.reportKind = model.reportKind === 'finished' ? '' : 'finished'; model.unreadOnly = false; render(); }));

  const markAllBtn = unreadReports.length > 0 && button('全部标为已读', async event => {
    const btn = event.target;
    btn.disabled = true;
    try {
      await Promise.all(unreadReports.map(r => api('/api/reports/read', { id: r.id })));
      await load(); render(); notify('已将 ' + unreadReports.length + ' 条汇报标为已读');
    } catch (error) { notify(error.message, true); btn.disabled = false; }
  });
  return [heading('汇报收件箱', '同一轮的阶段进展合并展示，点开可查看完整时间线', markAllBtn),
    triage,
    panel('汇报', node('div', { class: 'filters' }, search, kind, node('label', { class: 'checkline' }, unread, '只看未读')),
      listBox)];
}
function taskRow(task) {
  const ctrl = select(Object.entries(statuses), task.state, { 'aria-label': '状态：' + task.title });
  ctrl.addEventListener('change', async () => {
    ctrl.disabled = true;
    try { await api('/api/tasks/status', { id: task.id, state: ctrl.value }); await load(); render(); }
    catch (error) { ctrl.value = task.state; notify(error.message, true); }
    finally { ctrl.disabled = false; }
  });
  return row(node('div', { class: 'task-row' }, node('div', {},
    node('h3', { class: 'wrap' }, task.title), task.body && text(task.body, 'preline'),
    text(formatAgent(task.agent) + ' · ' + date(task.updated_at))), ctrl));
}
function directoriesPage(id) {
  const { projects, tasks } = model.desk;
  const selected = projects.find(project => project.id === id);
  if (selected) {
    const local = tasks.filter(t => t.project_id === id), agentReports = model.desk.reports.filter(r => r.project_id === id);
    const pendingCount = local.filter(t => t.state !== 'done').length;
    const doneCount = local.filter(t => t.state === 'done').length;
    const filteredTasks = model.dirTaskFilter ? local.filter(t => t.state === model.dirTaskFilter) : local;
    const taskFilters = node('div', { class: 'filter-pills', role: 'group', 'aria-label': '按状态筛选任务' },
      [['', '全部 (' + local.length + ')'], ...Object.entries(statuses).map(([key, label]) => [key, label])]
        .map(([key, label]) => node('button', {
          type: 'button',
          class: 'chat-filter-pill',
          'aria-pressed': String(model.dirTaskFilter === key),
          onclick: () => { model.dirTaskFilter = key; render(); }
        }, label)));
    const stats = node('div', { class: 'kpi-strip compact' },
      node('div', { class: 'kpi-card static' + (pendingCount ? ' is-warning' : '') }, node('span', { class: 'kpi-label' }, '待处理任务'), node('strong', { class: 'kpi-value' }, pendingCount)),
      node('div', { class: 'kpi-card static is-success' }, node('span', { class: 'kpi-label' }, '已完成任务'), node('strong', { class: 'kpi-value' }, doneCount)),
      node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, '关联会话'), node('strong', { class: 'kpi-value' }, selected.links.length)),
      node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, '目录汇报'), node('strong', { class: 'kpi-value' }, agentReports.length)));
    return [
      heading(selected.name, selected.cwd,
        button('复制路径', event => copyText(selected.cwd, event.target)),
        button('新建任务', () => taskDialog(id), 'primary')),
      stats,
      node('div', { class: 'columns' }, node('div', { class: 'stack' },
        panel('目录规划', local.length > 0 && taskFilters,
          filteredTasks.length ? filteredTasks.map(taskRow) : empty(local.length ? '该状态下没有任务。' : '还没有与该目录关联的任务。')),
        panel('目录汇报', agentReports.length ? agentReports.map(reportRow) : empty('还没有与该目录关联的汇报。'))),
      panel('关联会话', selected.links.length ? selected.links.slice(0, 25).map(link => row(
        flex(node('h3', { class: 'wrap' }, link.title), badge(formatAgent(link.agent), 'dim')),
        text(link.observed_at ? '活动记录 ' + date(link.observed_at) + ' · ' + formatRelative(link.observed_at) : '登记记录 · 活动时间未核实'))) : empty('同步来源后查看会话。')))
    ];
  }
  const cards = node('div', { class: 'project-gallery', 'aria-label': '本机工作目录' });
  const search = input('search', { type: 'search', 'aria-label': '搜索目录', placeholder: '搜索名称或路径' });
  search.value = model.projectSearch;
  const source = select([['', '全部来源'], ...Object.entries(agentName)], model.projectSource, { 'aria-label': '目录来源' });
  function refreshCards() {
    const term = model.projectSearch.trim().toLocaleLowerCase();
    const filtered = projects.filter(project => (!term || (project.name + ' ' + project.cwd).toLocaleLowerCase().includes(term))
      && (!model.projectSource || project.links.some(link => link.agent === model.projectSource)));
    cards.replaceChildren(...(filtered.length ? filtered.map(project => {
      const count = tasks.filter(task => task.project_id === project.id && task.state !== 'done').length;
      const sources = [...new Set(project.links.map(link => link.agent))];
      return node('a', { class: 'project-card', href: directoryHref(project.id) },
        node('span', { class: 'folder-icon', 'aria-hidden': 'true' }),
        node('div', { class: 'project-card-main' },
          node('h2', { class: 'wrap' }, project.name),
          text(project.cwd, 'path muted')),
        node('div', { class: 'project-card-footer' },
          node('div', { class: 'source-tokens' }, sources.length ? sources.map(id => node('span', {}, formatAgent(id)))
            : node('span', {}, '本地登记')),
          count > 0 && badge(count + ' 项未结', 'warning')));
    }) : [empty('没有符合条件的目录。')]));
  }
  search.addEventListener('input', () => { model.projectSearch = search.value; refreshCards(); });
  source.addEventListener('change', () => { model.projectSource = source.value; refreshCards(); });
  refreshCards();
  return [heading('工作目录', '管理查询、规划和会话关联使用的本机目录', button('登记目录', addDirectory, 'primary')),
    node('div', { class: 'gallery-controls' }, search, source), cards];
}
function dispatchPage() {
  return [heading('下发记录', '查看每个目标的规划或通知回执', button('新建下发', dispatchDialog, 'primary')),
    panel('最近下发', model.desk.dispatches.length ? model.desk.dispatches.map(result => row(
      flex(node('h3', {}, result.title), badge(result.action === 'plan' ? '目录规划' : '原会话通知', result.action === 'notify' ? 'accent' : 'dim')),
      text(date(result.created_at) + (formatRelative(result.created_at) ? ' · ' + formatRelative(result.created_at) : '')),
      node('div', { class: 'dispatch-targets' }, result.targets.map(target => node('div', { class: 'dispatch-target' },
        node('strong', {}, target.project),
        badge(targetStates[target.state] ?? target.state, targetTones[target.state] ?? 'dim'),
        target.receipt && target.state !== 'queued' && node('span', { class: 'muted' }, target.receipt))))))
      : empty('还没有下发。'))];
}

function openConversationBySummary(item) {
  const pool = item.bot_kind === 'workflow' ? studioData().workflows : studioData().agents;
  const bot = pool.find(entry => entry.id === item.bot_id);
  if (!bot) { notify('该 Bot 已被删除或不可用', true); return; }
  if (bot.builtin) { openEggBot(); return; }
  openBotConversation(item.bot_kind, bot);
}

function runsPage() {
  const queryBox = node('div', { class: 'list' });
  const convBox = node('div', { class: 'stack' });
  const search = input('runsSearch', { type: 'search', class: 'filter-search wide', 'aria-label': '搜索历史记录', placeholder: '搜索统一询问或 Bot 会话内容…' });
  search.value = model.runsSearch;
  const conversations = model.desk.conversations ?? [];

  function refreshHistory() {
    const term = model.runsSearch.trim().toLocaleLowerCase();
    const matchedQueries = model.desk.queries.filter(run => !term
      || [run.input, run.workflow_name].filter(Boolean).join(' ').toLocaleLowerCase().includes(term));
    queryBox.replaceChildren(...(matchedQueries.length ? matchedQueries.map(run => row(
      flex(node('h3', {}, linkButton(run.input, () => restoreQuery(run.id))), text(date(run.created_at))),
      badge(run.workflow_name ?? '统一询问', 'dim')))
      : [empty(model.desk.queries.length ? '没有匹配的统一询问记录。' : '工作室发起的询问会显示在这里。')]));

    const matchedConvs = conversations.filter(item => !term
      || [item.bot_name, item.last_prompt, item.last_output, item.model, eggCliLabel(item.cli)].filter(Boolean).join(' ').toLocaleLowerCase().includes(term));
    if (!matchedConvs.length) {
      convBox.replaceChildren(empty(conversations.length ? '没有匹配的 Bot 会话历史。' : '还没有 Bot 对话记录，点击任意 Agent 或工作流发起会话后会自动汇总到这里。'));
      return;
    }
    const groups = new Map();
    for (const item of matchedConvs) {
      const bucket = dayBucket(item.last_at);
      const group = groups.get(bucket.key) ?? { label: bucket.label, items: [] };
      group.items.push(item);
      groups.set(bucket.key, group);
    }
    const sections = [];
    for (const group of groups.values()) {
      sections.push(node('div', { class: 'history-group' },
        node('div', { class: 'history-group-label' }, group.label),
        node('div', { class: 'conv-history-grid' }, group.items.map(item => {
          const icon = item.bot_kind === 'workflow' ? 'workflow' : item.cli === 'agy' ? 'agy' : item.cli === 'dsh' ? 'dsh' : 'codex';
          const preview = item.last_prompt || item.last_output || '暂无预览';
          const stateTone = item.last_state === 'failed' || item.last_state === 'interrupted' ? 'fail'
            : ['running', 'queued', 'claimed'].includes(item.last_state) ? 'warning' : 'dim';
          return node('button', { type: 'button', class: 'conv-history-card', onclick: () => openConversationBySummary(item) },
            node('div', { class: 'conv-history-head' },
              icon === 'workflow' ? node('span', { class: 'conv-wf-icon', 'aria-hidden': 'true' }, 'WF')
                : node('span', { class: 'bot-avatar conv-avatar avatar-' + icon, 'aria-hidden': 'true' }),
              node('div', { class: 'conv-history-title' },
                node('strong', {}, item.bot_name),
                node('div', { class: 'conv-history-badges' },
                  badge(item.bot_kind === 'workflow' ? '工作流' : eggCliLabel(item.cli), 'dim'),
                  item.model && badge(item.model),
                  badge(item.turns + ' 轮记录', stateTone))),
              node('span', { class: 'conv-history-time' }, formatRelative(item.last_at) || date(item.last_at))),
            node('p', { class: 'conv-history-preview' }, preview));
        }))));
    }
    convBox.replaceChildren(...sections);
  }
  search.addEventListener('input', () => { model.runsSearch = search.value; refreshHistory(); });
  refreshHistory();

  return [
    heading('历史中心', '回溯统一询问快照与全部 Bot 的近期多轮会话记录'),
    node('div', { class: 'gallery-controls' }, search),
    panel('统一询问', queryBox),
    panel('Bot 会话历史', convBox)
  ];
}

const autoEndpoint = '/api/autoloop';
const autoLabels = { pause: '暂停', resume: '恢复', replay: '补跑事件', run: '立即运行', cancel: '终止轮次', answer: '提交答复', resolve: '结案' };
const autoRunState = { queued: '排队', claimed: '执行中', done: '已完成', nothing: '无新结果', unknown: '结果未知',
  failed: '执行失败', cancelled: '已终止', canceled: '已终止', stopped: '已终止' };

async function loadAutoloop() {
  if (!model.desk.autoloop) return;
  try { model.automation = await api(autoEndpoint); }
  catch (error) { model.automation = { online: false, note: error.message }; }
  if (route().page === 'autoloop') render();
}

function describeCron(expr) {
  const textExpr = expr.trim();
  const presets = {
    '0 * * * *': '每小时整点执行（北京时间）',
    '*/30 * * * *': '每隔 30 分钟执行（北京时间）',
    '*/15 * * * *': '每隔 15 分钟执行（北京时间）',
    '0 9 * * *': '每天 09:00 执行（北京时间）',
    '0 21 * * *': '每天 21:00 执行（北京时间）',
    '0 9 * * 1-5': '工作日（周一至周五）09:00 执行（北京时间）',
    '0 9 * * 1': '每周一 09:00 执行（北京时间）'
  };
  if (presets[textExpr]) return presets[textExpr];
  const parts = textExpr.split(/\s+/);
  if (parts.length !== 5) return '标准 5 段 Cron：分 时 日 月 周（北京时间）';
  const [m, h, dom, mon, dow] = parts;
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*') {
    const timeStr = h.padStart(2, '0') + ':' + m.padStart(2, '0');
    if (dow === '*') return '每天 ' + timeStr + ' 执行（北京时间）';
    if (dow === '1-5') return '工作日（周一至周五）' + timeStr + ' 执行（北京时间）';
    return '按周计划（周 ' + dow + '）' + timeStr + ' 执行（北京时间）';
  }
  return '自定义 5 段 Cron 计划（北京时间）';
}

function editAutoRule(rule, preset) {
  const configuration = model.automation?.configuration;
  const botOptions = [
    ...studioData().agents.filter(agent => !agent.builtin).map(agent => ['agent/' + agent.id, agent.name + ' · Agent']),
    ...studioData().workflows.map(workflow => ['workflow/' + workflow.id, workflow.name + ' · 工作流'])
  ];
  const selected = rule?.botId ? rule.botKind + '/' + rule.botId : preset ?? botOptions[0]?.[0];
  const bot = select(botOptions, selected, { name: 'bot', required: true, disabled: Boolean(rule || preset) });
  const name = input('name', { required: true, maxlength: 120, readonly: Boolean(rule) });
  name.value = rule?.name ?? '';
  const trigger = select([['cron', '定时'], ['event', '事件']], rule?.when?.source ? 'event' : 'cron', { name: 'trigger' });
  const cron = input('cron', { maxlength: 80, placeholder: '0 * * * *' });
  cron.value = rule?.when?.cron ?? '0 * * * *';
  const cronHint = text(describeCron(cron.value));
  cron.addEventListener('input', () => { cronHint.textContent = describeCron(cron.value); });
  const cronPresets = [
    ['每小时', '0 * * * *'], ['每天 09:00', '0 9 * * *'], ['每天 21:00', '0 21 * * *'],
    ['工作日 09:00', '0 9 * * 1-5'], ['每周一 09:00', '0 9 * * 1'], ['每 30 分钟', '*/30 * * * *']
  ];
  const sources = configuration?.sources ?? ['local'];
  const source = select(sources.map(id => [id, id === 'local' ? '工作台' : id]), rule?.when?.source ?? 'local', { name: 'source' });
  const types = input('types', { placeholder: '例如 topic.new 或 topic.*' });
  types.value = rule?.when?.types?.join(', ') ?? '';
  const cronField = node('div', { class: 'stack cron-group' },
    field('Cron 表达式', cron),
    cronHint,
    node('div', { class: 'query-examples', 'aria-label': '常用定时预设' },
      cronPresets.map(([label, expr]) => node('button', { type: 'button', class: 'chip', onclick: () => {
        cron.value = expr;
        cronHint.textContent = describeCron(expr);
      } }, label))));
  const eventFields = node('div', { class: 'stack' }, field('事件来源', source), field('事件类型，多个用逗号分隔', types));
  function updateTrigger() {
    cronField.hidden = trigger.value !== 'cron';
    eventFields.hidden = trigger.value !== 'event';
  }
  trigger.addEventListener('change', updateTrigger);
  updateTrigger();
  const prompt = node('textarea', { name: 'prompt', rows: 4, maxlength: 8000 });
  prompt.value = rule?.prompt ?? '';
  const extras = node('textarea', { name: 'options', rows: 4, 'aria-label': 'Autoloop 高级规则 JSON' });
  if (rule) {
    const { name, when, prompt, cwd, to, botKind, botId, ...advanced } = rule;
    extras.value = JSON.stringify(advanced, null, 2);
  } else extras.value = '{"tell":"always"}';
  const selectedDirectory = model.desk.projects.find(project => project.cwd === rule?.cwd)?.id ?? '';
  openDialog(rule ? '编辑自动化规则' : '新建自动化规则', dialogForm('保存规则', [
    field('名称', name), field('执行 Bot', bot),
    field('工作目录', select([['', '工作台目录'], ...directoryOptions()], selectedDirectory, { name: 'projectId' })),
    field('触发方式', trigger), cronField, eventFields, field('要做的事', prompt),
    node('details', {}, node('summary', {}, '高级设置'), text('可配置 skill、resume、group、parallel、maxActive、tell、emits 和 channels。'), extras)
  ], async form => {
    let advanced;
    try { advanced = JSON.parse(form.get('options') || '{}'); }
    catch { throw new Error('高级设置需要有效的 JSON 对象'); }
    if (!advanced || Array.isArray(advanced) || typeof advanced !== 'object') throw new Error('高级设置需要 JSON 对象');
    const when = form.get('trigger') === 'cron' ? { cron: form.get('cron').trim() }
      : { source: form.get('source'), types: form.get('types').split(',').map(part => part.trim()).filter(Boolean) };
    const [botKind, botId] = bot.value.split('/');
    await api(autoEndpoint + '/rules', { botKind, botId, projectId: form.get('projectId'),
      rule: { ...advanced, name: form.get('name'), when, prompt: form.get('prompt').trim() } });
    dialog.close(); notify('规则已保存'); await load(); render(); await loadAutoloop();
    if (preset) {
      const target = (botKind === 'agent' ? studioData().agents : studioData().workflows).find(item => item.id === botId);
      if (target) void botRulesDialog(botKind, target);
    }
  }));
}

async function botRulesDialog(kind, bot) {
  const title = bot.name + ' · 定时规则';
  openDialog(title, text('正在读取绑定规则…'));
  try {
    const snapshot = await api(autoEndpoint);
    if (!dialog.open || $('#dialog-title').textContent !== title) return;
    model.automation = snapshot;
    const bound = (snapshot.configuration?.rules ?? []).filter(rule => rule.botKind === kind && rule.botId === bot.id);
    const lines = new Map((snapshot.state?.lines ?? []).map(line => [line.name, line]));
    function remove() {
      confirmDeleteBot(kind, bot, bound.length);
    }
    openDialog(title,
      bound.length ? node('div', { class: 'list' }, bound.map(rule => {
        const line = lines.get(rule.name);
        const recent = snapshot.state?.runs?.find(run => run.rule === rule.name);
        return row(flex(node('h3', {}, rule.name), badge(line?.paused ? '已暂停' : line ? '已加载' : '已保存')),
          text(rule.when.cron ?? rule.when.types.join('、')),
          line?.next && text('下次运行 ' + date(line.next)),
          recent && text('上次运行 · ' + (autoRunState[recent.state] ?? recent.state) + ' · ' + date(recent.createdAt)),
          node('div', { class: 'actions' }, button('编辑规则', () => editAutoRule(rule, kind + '/' + bot.id)),
            recent && button('查看轮次', () => autoloopWhy(recent.id)),
            line && button(line.paused ? '恢复' : '暂停', () => autocontrol('rule', line.paused ? 'resume' : 'pause', rule.name, rule.name)),
            line && !line.paused && (studioData().canChatBots
              ? button('打开会话', () => openBotConversation(kind, bot, rule.name))
              : button('立即运行', () => autocontrol('rule', 'run', rule.name, rule.name)))));
      })) : empty('这个 Bot 还没有绑定规则。'),
      node('div', { class: 'actions' }, button('绑定规则', () => editAutoRule(null, kind + '/' + bot.id), 'primary'),
        button('删除 Bot', remove)));
  } catch (error) { showDialogError(error.message); }
}

function autocontrol(target, action, id, caption, card) {
  const optional = [
    ...(action === 'run' ? [field('事项标识（可选）', input('subject', { maxlength: 100 }))] : []),
    ...(action === 'pause' ? [field('自动恢复时间（可选，带时区）', input('until', { placeholder: '2026-12-24T10:00:00+08:00' }))] : []),
    ...(['pause', 'run', 'resolve'].includes(action) ? [field(action === 'resolve' ? '处理结果' : '原因（可选）', input('reason', { maxlength: 1000, required: action === 'resolve' }))] : []),
    ...(action === 'replay' ? [field('补跑起点（带时区）', input('since', { value: card?.since ?? '', required: true }))] : []),
    ...(action === 'answer' ? [field('选项', select([['', '输入文字答复'], ...(card.options ?? []).map((option, index) => [String(index), option])], '', { name: 'choice' })),
      field('文字答复', node('textarea', { name: 'text', maxlength: 1000 }))] : [])
  ];
  let sent = false;
  openDialog(autoLabels[action], dialogForm('确认' + autoLabels[action], [text(caption), optional], async form => {
    if (sent) throw new Error('请先读回原状态，再决定是否操作');
    const fields = Object.fromEntries([...form].filter(([, value]) => value !== ''));
    if (fields.choice !== undefined) fields.choice = Number(fields.choice);
    sent = true;
    try {
      const result = await api(autoEndpoint + '/action', { target, action, id, confirmed: true, ...fields });
      dialog.close();
      if (action === 'resume' && result.paused?.skipped?.count) model.resumedRules.set(id, result.paused);
      notify(action === 'resume' && result.paused?.skipped?.count
        ? '已恢复，暂停期间有 ' + result.paused.skipped.count + ' 条事件可补跑' : '已提交' + autoLabels[action]);
      await loadAutoloop();
    } catch (error) {
      if (error instanceof TypeError) throw new Error('连接中断，请先读回原状态。');
      if (!error.message.includes('未返回回执')) sent = false;
      throw error;
    }
  }));
}

function sendAutoEvent() {
  const id = newId();
  openDialog('发送工作台事件', dialogForm('确认发送', [
    field('事件类型', input('type', { required: true, maxlength: 64, placeholder: 'topic.new' })),
    field('事项标识（可选）', input('subject', { maxlength: 100 })),
    field('摘要', input('summary', { maxlength: 200 })), field('详情', node('textarea', { name: 'detail', maxlength: 4000 }))
  ], async form => {
    const fields = Object.fromEntries([...form].filter(([, value]) => value !== ''));
    const event = await api(autoEndpoint + '/event', { ...fields, id, confirmed: true });
    dialog.close(); notify('事件 #' + event.event + ' 已登记，匹配 ' + (event.routed?.length ?? 0) + ' 条规则');
    await loadAutoloop();
  }));
}

async function autoloopHistory(rule, before) {
  const heading = rule ? '运行记录 · ' + rule : 'Autoloop 运行记录';
  openDialog(heading, text('正在读取轮次…'));
  try {
    const search = new URLSearchParams({ ...(rule && { rule }), ...(before && { before }) });
    const data = await api(autoEndpoint + '/runs?' + search);
    if (dialog.open && $('#dialog-title').textContent === heading)
      openDialog(heading, data.runs?.length ? node('div', { class: 'list' }, data.runs.map(autoRunRow)) : empty('没有匹配的轮次'),
        data.nextBefore && button('更早轮次', () => autoloopHistory(rule, data.nextBefore)));
  } catch (error) { showDialogError(error.message); }
}

async function autoloopWhy(id) {
  const title = '轮次 #' + id;
  openDialog(title, text('正在读取执行事实…'));
  try {
    const facts = await api(autoEndpoint + '/run?id=' + id);
    if (dialog.open && $('#dialog-title').textContent === title) {
      const jsonText = JSON.stringify(facts, null, 2);
      openDialog(title,
        node('div', { class: 'actions' }, button('复制 JSON', event => copyText(jsonText, event.target))),
        node('pre', { class: 'preline auto-facts' }, jsonText));
    }
  } catch (error) { showDialogError(error.message); }
}

function autoRunRow(run) {
  const tone = run.stopping ? 'warning' : run.state === 'done' ? 'success'
    : ['failed', 'unknown'].includes(run.state) ? 'fail' : ['queued', 'claimed'].includes(run.state) ? 'warning' : 'dim';
  return row(flex(node('h3', {}, linkButton('#' + run.id + ' · ' + run.rule, () => autoloopWhy(run.id))),
    badge(run.stopping ? '正在终止' : autoRunState[run.state] ?? run.state, tone)),
  text(run.agent + ' · ' + date(run.createdAt) + (formatRelative(run.createdAt) ? ' · ' + formatRelative(run.createdAt) : '')),
  (run.summary || run.error) && text(run.summary || run.error),
  ['queued', 'claimed', 'unknown'].includes(run.state) && !run.stopping && button('终止', () => autocontrol('run', 'cancel', run.id, run.rule)));
}

function autoloopPage() {
  const snapshot = model.automation;
  if (!model.desk.autoloop) return [heading('自动化', '等待新版工作台服务加载')];
  if (!snapshot) return [heading('自动化', '正在连接 Autoloop…')];
  const { online, state, configuration, note } = snapshot;
  const configured = configuration?.rules ?? [];
  const runtimeRules = state?.lines ?? [];
  const byName = new Map(configured.map(rule => [rule.name, rule]));
  const linesByName = new Map(runtimeRules.map(line => [line.name, line]));
  const allNames = Array.from(new Set([...byName.keys(), ...linesByName.keys()]));
  const activeCount = runtimeRules.filter(line => !line.paused).length;
  const pausedCount = runtimeRules.filter(line => line.paused).length;
  const rules = allNames.map(name => {
    const rule = byName.get(name), line = linesByName.get(name);
    const bot = [...studioData().agents, ...studioData().workflows].find(item => item.id === rule?.botId);
    const cronExpr = rule?.when?.cron ?? line?.every;
    const triggerText = cronExpr ? cronExpr + ' · ' + describeCron(cronExpr) : (rule?.when?.types ?? line?.types ?? []).join(', ');
    const actions = [rule?.botId && button('编辑', () => editAutoRule(rule)),
      line && button('历史', () => autoloopHistory(name)),
      online && line && button(line.paused ? '恢复' : '暂停', () => autocontrol('rule', line.paused ? 'resume' : 'pause', name, name)),
      online && line && !line.paused && (studioData().canChatBots && bot
        ? button('打开会话', () => openBotConversation(rule.botKind, bot, name))
        : button('立即运行', () => autocontrol('rule', 'run', name, name))),
      online && line && !line.paused && line.source !== 'schedule' && button('补跑事件', () => autocontrol('rule', 'replay', name, name, model.resumedRules.get(name)))];
    return row(flex(node('h3', {}, name), badge(line?.paused ? '已暂停' : line ? '已加载' : '已保存', line?.paused ? 'warning' : line ? 'success' : 'dim')),
      text((bot?.name ?? line?.agent ?? 'Bot') + ' · ' + triggerText),
      line?.next && text('下次运行 ' + date(line.next) + (formatRelative(line.next) ? '（' + formatRelative(line.next) + '）' : '')),
      line?.paused?.until && text('恢复时间 ' + date(line.paused.until)),
      node('div', { class: 'actions' }, actions));
  });
  const cards = state?.cards ?? [];
  const cardRows = cards.map(card => row(flex(node('h3', {}, card.title), badge(card.kind === 'ask' ? '待决定' : '通知')),
    text(card.text), node('div', { class: 'actions' },
      card.kind === 'ask' && button('答复', () => autocontrol('card', 'answer', card.id, card.title, card)),
      !card.fyi && button('结案', () => autocontrol('card', 'resolve', card.id, card.title, card)))));
  const allRuns = state?.runs ?? [];
  const runFilters = [['', '全部'], ['done', '已完成'], ['active', '进行中'], ['failed', '失败']];
  const filteredRuns = allRuns.filter(run => {
    if (!model.autoRunFilter) return true;
    if (model.autoRunFilter === 'done') return run.state === 'done' || run.state === 'nothing';
    if (model.autoRunFilter === 'active') return ['queued', 'claimed'].includes(run.state);
    if (model.autoRunFilter === 'failed') return ['failed', 'unknown'].includes(run.state);
    return true;
  });
  const runFilterBar = allRuns.length > 0 && node('div', { class: 'filter-pills', role: 'group', 'aria-label': '筛选轮次状态' },
    runFilters.map(([id, label]) => node('button', {
      type: 'button', class: 'chat-filter-pill', 'aria-pressed': String(model.autoRunFilter === id),
      onclick: () => { model.autoRunFilter = id; render(); }
    }, label)));
  const kpis = online && node('div', { class: 'kpi-strip compact' },
    node('div', { class: 'kpi-card static is-success' },
      node('span', { class: 'kpi-label' }, '运行中规则'),
      node('strong', { class: 'kpi-value' }, activeCount + ' / ' + allNames.length),
      pausedCount > 0 && node('span', { class: 'kpi-sub' }, pausedCount + ' 条已暂停')),
    node('div', { class: 'kpi-card static' },
      node('span', { class: 'kpi-label' }, '今日执行轮次'),
      node('strong', { class: 'kpi-value' }, state.spending?.today?.rounds ?? 0)),
    node('div', { class: 'kpi-card static' },
      node('span', { class: 'kpi-label' }, '今日 Token'),
      node('strong', { class: 'kpi-value' }, state.spending?.today?.tokens ?? 0)),
    node('div', { class: 'kpi-card static' + (cards.length ? ' is-warning' : '') },
      node('span', { class: 'kpi-label' }, '待处理卡片'),
      node('strong', { class: 'kpi-value' }, cards.length)));
  const inventory = (title, items, detail) => node('details', { class: 'row' }, node('summary', {}, title + ' · ' + (items?.length ?? 0)),
    items?.map(item => text(detail(item))));
  return [heading('自动化', online ? 'Autoloop 在线 · ' + state.timezone : note,
    button('刷新', loadAutoloop), online && button('发送事件', sendAutoEvent),
    (studioData().agents.some(agent => !agent.builtin) || studioData().workflows.length > 0) && button('新建规则', () => editAutoRule(), 'primary')),
  kpis,
  node('div', { class: 'stack' },
    cards.length > 0 && panel('待决定与通知', cardRows),
    panel('规则', rules.length ? node('div', { class: 'list' }, rules) : empty('还没有规则。可以用 Egg Bot 创建带定时的 Agent。')),
    online && panel('近期轮次', runFilterBar,
      filteredRuns.length ? node('div', { class: 'list' }, filteredRuns.slice(0, 12).map(autoRunRow)) : empty('没有符合条件的执行轮次'),
      button('全部轮次', () => autoloopHistory())),
    online && panel('接入与运行状态',
      state.spending?.today && text('今日已完成轮次 ' + state.spending.today.rounds + ' · 已上报 Token ' + state.spending.today.tokens
        + ' · 缺用量 ' + state.spending.today.missingTokens),
      inventory('Agent', state.agents, item => item.name + ' · ' + item.use + (item.online ? ' · 在线' : ' · 离线') + (item.limited?.until ? ' · 额度恢复 ' + date(item.limited.until) : '')),
      inventory('事件来源', state.sources, item => item.name + ' · ' + item.events + ' 条事件'),
      inventory('通知通道', state.channels, item => item.name + (item.online ? ' · 在线' : ' · 离线') + (item.lastFailure ? ' · ' + item.lastFailure.error : '')),
      inventory('预约复查', state.timers, item => item.rule + ' · ' + date(item.at)),
      inventory('外部定时', state.elsewhere, item => item.name + ' · ' + item.where + ' · ' + date(item.next)),
      inventory('已跳过的事件', state.skipped, item => item.type + ' · ' + item.rules.join('、')),
      inventory('未匹配的事件', state.unrouted, item => item.type + ' · ' + (item.summary || item.subject))))];
}

function showDialogError(value) {
  const target = $('#dialog-error');
  target.textContent = value; target.hidden = !value;
}
function openDialog(title, ...content) {
  $('#dialog-title').textContent = title;
  $('#dialog-content').replaceChildren(...content.filter(Boolean));
  showDialogError('');
  if (!dialog.open) dialog.showModal();
}
function dialogForm(label, fields, submit) {
  const save = node('button', { type: 'submit', class: 'button' }, label);
  const form = node('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true; showDialogError('');
    try { await submit(new FormData(form)); }
    catch (error) { showDialogError(error.message); }
    finally { save.disabled = false; }
  } }, ...fields, node('div', { class: 'actions' }, save));
  return form;
}
async function saved(label) {
  dialog.close(); await load(); render(); notify(label);
}
function addDirectory() {
  openDialog('登记工作目录', dialogForm('登记', [
    field('目录名称', input('name', { maxlength: 120, required: true })),
    field('本机绝对目录', input('cwd', { maxlength: 1000, required: true }))
  ], async form => {
    await api('/api/projects', Object.fromEntries(form));
    await saved('工作目录已登记');
  }));
}
function taskDialog(projectId) {
  openDialog('新建规划任务', dialogForm('加入规划', [
    field('任务标题', input('title', { maxlength: 120, required: true })),
    field('任务说明', node('textarea', { name: 'body', maxlength: 2000 })),
    field('负责 Agent', select([['', '暂未指定'], ...Object.entries(agentName)], '', { name: 'agent' }))
  ], async form => {
    await api('/api/tasks', { ...Object.fromEntries(form), projectId });
    await saved('任务已加入目录规划');
  }));
}
function dispatchDialog() {
  const canNotify = model.desk.sources.some(s => s.agent === 'codex' && s.queueReadable);
  const action = select([['plan', '加入目录规划'], ...canNotify ? [['notify', '通知 Codex 原会话']] : []], 'plan', { name: 'action' });
  const title = input('title', { maxlength: 120, required: true });
  const details = node('textarea', { name: 'body', maxlength: 2000 });
  const options = node('div', { class: 'options' });
  const actionNote = text('');
  const choices = [];
  function drawTargets() {
    const isNotify = action.value === 'notify';
    choices.length = 0;
    actionNote.textContent = isNotify ? '确认后提交至所选 Codex 原会话，入队后显示待处理。'
      : canNotify ? '写入所选目录的规划列表。' : '写入所选目录的规划列表。同步后可检查原会话通知是否可用。';
    options.replaceChildren(...model.desk.projects.map(project => {
      const links = project.links.filter(link => link.agent === 'codex');
      const pick = input('pick', { type: 'checkbox', disabled: isNotify && !links.length });
      const target = isNotify && links.length ? select(links.map(link => [link.external_id, link.title]), links[0].external_id,
        { 'aria-label': project.name + '的目标会话', class: 'target-select' }) : null;
      choices.push({ project, pick, target });
      return node('div', {}, node('label', { class: 'checkline' }, pick,
        project.name + (isNotify && !links.length ? '（无原会话）' : '')), target);
    }));
  }
  action.addEventListener('change', drawTargets);
  drawTargets();
  openDialog('新建下发', dialogForm('检查目标', [
    field('动作', action), actionNote, field('标题', title), field('说明', details),
    node('div', {}, text('目标目录'), options)
  ], async form => {
    const selected = choices.filter(item => item.pick.checked);
    if (!selected.length) throw new Error('请选择至少一个目标目录');
    const payload = {
      ...Object.fromEntries(form), id: newId(),
      targets: selected.map(item => ({ projectId: item.project.id, threadId: item.target?.value })),
      confirmed: true
    };
    openDialog('确认下发', dialogForm(payload.action === 'notify' ? '确认并通知' : '确认加入规划', [
      node('h3', { class: 'wrap' }, payload.title), text(payload.body, 'preline'),
      node('ul', {}, selected.map(item => node('li', {}, item.project.name + (item.target ? ' · ' + item.target.selectedOptions[0].textContent : ''))))
    ], async () => {
      let result;
      try { result = await api('/api/dispatch', payload); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        result = await api('/api/dispatch?id=' + encodeURIComponent(payload.id)).catch(() => null);
        if (!result) throw new Error('未确认提交状态。请先核对下发记录。');
      }
      await saved(result.targets.map(target => target.project + '：' + targetStates[target.state]).join('；'));
    }));
  }));
}

function guidePage() {
  const stepCard = (num, title, desc, linkHref, linkLabel) => node('article', { class: 'guide-step' },
    node('span', { class: 'guide-step-num' }, num),
    node('div', { class: 'stack' },
      node('h3', {}, title),
      text(desc),
      linkHref && node('div', {}, node('a', { href: linkHref, class: 'guide-link' }, linkLabel + ' →'))));

  const featureCard = (tag, title, desc, href, linkLabel) => node('article', { class: 'guide-card' },
    badge(tag, 'dim'),
    node('h3', {}, title),
    text(desc),
    href && node('a', { href, class: 'guide-link' }, linkLabel + ' →'));

  const engineRow = (name, desc, tip) => row(
    flex(node('h3', {}, name), badge(tip, 'dim')),
    text(desc));

  const faqItem = (q, a) => node('details', { class: 'guide-faq' },
    node('summary', {}, q),
    text(a, 'detail preline muted'));

  return [
    heading('使用指南', '快速了解 Agent 工作台的核心功能、多模型配置、工作流编排与定时自动化',
      node('a', { href: '#overview', class: 'button primary' }, '前往工作室')),

    panel('三步快速上手',
      node('div', { class: 'guide-steps' },
        stepCard('01', '确认 CLI 执行引擎', '前往「CLI 设置」确认 Codex CLI、Antigravity (AGY) 或 DSH CLI 显示「已找到」。系统会自动从环境变量或指定目录识别可执行文件。', '#cli', '打开 CLI 设置'),
        stepCard('02', '创建你的第一个 Bot', '在「工作室」点击「新建 Bot → Agent」手动选择执行 CLI 与模型；或直接打开内置的 Egg Bot，输入一句自然语言自动生成 Agent / 工作流与定时规则。', '#overview', '前往工作室'),
        stepCard('03', '对话、编排与自动化', '点击 Bot 卡片即可多轮对话（支持 Ctrl/Cmd + Enter 快捷发送）；工作流点「编辑」进入画布连线；如需定时运行，在 Bot 编辑弹窗或「自动化」页面绑定 Cron 规则。', '#autoloop', '查看自动化'))),

    panel('核心功能模块',
      node('div', { class: 'guide-grid' },
        featureCard('工作室', '全局 Agent 与 Egg Bot', 'Agent 是可跨工作流复用的全局节点，支持独立选择执行 CLI 与具体模型、置顶、排序和搜索。Egg Bot 可将一句话需求结构化生成为 Bot 与定时规则。', '#overview', '进入工作室'),
        featureCard('编排画布', '多模型工作流 DAG', '点工作流卡片「编辑」可打开可视化画布：添加多个 Agent 节点（支持混搭 Codex 与 AGY 模型）、拖动手柄或用方向键排版、连接上游依赖（自动防止环路）。在会话中可逐轮展开查看各节点输出。', '#overview', '管理工作流'),
        featureCard('定时中台', 'Autoloop 自动化', '支持 5 段式 Cron 定时（北京时间）与事件触发；支持立即运行、暂停、恢复、补跑事件、终止轮次、查看完整执行事实 JSON，以及待决定卡片人工答复。', '#autoloop', '打开自动化'),
        featureCard('只读工具', '统一询问与目录规划', '工作室顶部「统一询问」可在三段式画布中只读汇总多目录进度与来源；「管理工作目录」用于登记项目路径与任务台账；「目录规划下发」可批量写入规划或通知 Codex 原会话。', '#directories', '管理工作目录'),
        featureCard('收件箱', '汇报时间线与人工决策', '同一轮的阶段进展会自动折叠合并，点击标题可展开完整时间线。Agent 发起「待决定」汇报时，可直接在弹窗内填写答复供 Agent 读回。', '#reports', '打开汇报收件箱'),
        featureCard('审计追踪', '历史中心与下发记录', '「历史中心」聚合了统一询问快照与所有 Bot 的多轮对话记录（按今天/昨天/更早分组并支持搜索回看）；「下发记录」带语义状态标签追踪每个目标回执。', '#runs', '查看历史中心'))),

    panel('多引擎与模型选择说明',
      node('div', { class: 'list' },
        engineRow('Antigravity (AGY)', '直接使用 Google Antigravity 订阅账号，无需配置 AI Studio API Key。自动同步订阅内全部模型（Gemini 4 Neon / Carbon / Hydrogen、Claude Opus 5.5 / Sonnet 5.5 等），支持原生多轮续会话（--conversation）和只读模式。', '推荐 · Google 订阅'),
        engineRow('Codex CLI', '使用 ChatGPT / OpenAI 账号，自动同步可用模型（如 gpt-6.2-sol、gpt-6.2-astra 等），支持原生会话续接与本机项目会话采集。', 'ChatGPT 订阅'),
        engineRow('DSH CLI', 'DeepSeek Harness 命令行工具，适合国内直连 DeepSeek 模型与日志来源采集场景。', 'DeepSeek'))),

    panel('快捷键与常见问题（FAQ）',
      node('div', { class: 'stack' },
        faqItem('有哪些提升效率的快捷键与隐藏技巧？', '• 全局命令面板：随时按 Cmd + K（Windows/Linux 按 Ctrl + K）快速搜索并跳转任意 Bot、页面、快捷操作或工作目录\\n• 深色模式：点击右上角 ☾ / ☀ 图标一键切换日间 / 夜间模式，偏好自动保存在本机\\n• 会话快捷操作：Bot 会话支持 Ctrl/Cmd + Enter 快捷发送、会话内搜索与来源筛选、日期分组、一键导出 Markdown (.md)\\n• 工作流画布：支持拖拽节点端口磁吸连线、拖到空白处快捷添加节点、Undo/Redo（Cmd/Ctrl + Z）、一键自动排版和内嵌实时试运行'),
        faqItem('常用 Cron 定时表达式示例（北京时间）', '• 每小时整点：0 * * * *\n• 每天上午 9:00：0 9 * * *\n• 工作日每天 18:30：30 18 * * 1-5\n• 每周一上午 10:00：0 10 * * 1\n• 每 30 分钟一次：*/30 * * * *'),
        faqItem('为什么有时提示登录失效或执行失败？', 'CLI 的登录态保存在服务器运行用户的家目录中（如 ~/.codex、~/.gemini）。若凭据过期，请通过 SSH 登录服务器对应用户：\n• 重新登录 AGY：运行 agy 按提示完成 Google 授权\n• 重新登录 Codex：运行 codex login\n完成后无需重启工作台，刷新页面即可继续使用。'),
        faqItem('如何在页面外让 Agent 主动上报进展？', '打开「管理工作目录」进入对应目录，复制地址栏 #directories/ 后的目录 ID 作为 projectId，在工作台目录执行：\nnode scripts/report.mjs submit report.json\n支持 kind：stage（阶段进展）、blocked（阻塞）、decision（待决定）、finished（结束汇报）。'),
        faqItem('HTTP 与 HTTPS 访问有什么区别？', '工作台已同时兼容 HTTP 与 HTTPS（含安全的 UUID 降级生成），但仍强烈建议优先使用 HTTPS 地址访问，以保障传输加密与浏览器完整安全上下文。')))
  ];
}

let currentTheme = 'light';
function safeStorage() {
  if (typeof window === 'undefined' || !document?.documentElement) return null;
  try { return window.localStorage; } catch { return null; }
}
function applyTheme(theme) {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement?.setAttribute?.('data-theme', currentTheme);
  const toggle = $('#theme-toggle');
  if (toggle) {
    toggle.textContent = currentTheme === 'dark' ? '☀' : '☾';
    toggle.setAttribute('aria-label', currentTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
    toggle.setAttribute('title', currentTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
  }
  try { safeStorage()?.setItem('agent-workbench-theme', currentTheme); } catch { /* ignore */ }
}
function toggleTheme() {
  applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
}
try {
  const savedTheme = safeStorage()?.getItem('agent-workbench-theme');
  if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);
} catch { /* ignore */ }

function openCommandPalette() {
  if (!cmdkDialog) return;
  if (cmdkDialog.open) { cmdkDialog.close(); return; }
  const { agents, workflows } = studioData();
  const actions = [
    { group: '快捷操作', title: '新建 Agent', sub: '创建可跨工作流复用的全局 Agent', badge: '新建', run: () => editStudioAgent() },
    { group: '快捷操作', title: '新建工作流', sub: '打开可视化编排画布，拖拽连线与试运行', badge: '画布', run: () => editStudioWorkflow() },
    { group: '快捷操作', title: '打开 Egg Bot', sub: '一句话自然语言生成 Agent、工作流或定时规则', badge: '助手', run: () => openEggBot() },
    { group: '快捷操作', title: '统一询问', sub: '多目录只读汇总与来源核对', badge: '工具', run: () => openWorkflow() },
    { group: '快捷操作', title: '新建下发', sub: '写入目录规划或通知 Codex 原会话', badge: '下发', run: () => dispatchDialog() },
    { group: '快捷操作', title: '同步来源', sub: '重新采集本机 Codex / DSH / Grok 会话记录', badge: '同步', run: () => $('#sync')?.click() },
    { group: '快捷操作', title: currentTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式', sub: '在日间和夜间主题之间切换', badge: '外观', run: () => toggleTheme() },
    ...agents.map(agent => ({
      group: '工作室 Bot',
      title: agent.name,
      sub: agent.description || (agent.builtin ? '内置创建助手' : '全局 Agent'),
      badge: agent.builtin ? 'Egg Bot' : (agent.model || eggCliLabel(agent.cli)),
      run: () => agent.builtin ? openEggBot() : openBotConversation('agent', agent)
    })),
    ...workflows.map(flow => ({
      group: '工作室 Bot',
      title: flow.name,
      sub: flow.description || flow.agentNodes.map(a => a.name).join(' → ') || '可视化工作流',
      badge: '工作流 · ' + (flow.agentNodes?.length ?? 0),
      run: () => openBotConversation('workflow', flow)
    })),
    { group: '页面导航', title: '工作室', sub: '管理 Agent、工作流与 Egg Bot', badge: '#overview', run: () => { location.hash = '#overview'; } },
    ...(model.desk.autoloop ? [{ group: '页面导航', title: '自动化', sub: 'Cron 定时规则、事件触发与执行轮次', badge: '#autoloop', run: () => { location.hash = '#autoloop'; } }] : []),
    { group: '页面导航', title: '汇报收件箱', sub: '查看阶段进展时间线与待决定卡片', badge: '#reports', run: () => { location.hash = '#reports'; } },
    { group: '页面导航', title: '历史中心', sub: '搜索统一询问与全部 Bot 会话历史', badge: '#runs', run: () => { location.hash = '#runs'; } },
    { group: '页面导航', title: '下发记录', sub: '查看规划与通知回执状态', badge: '#dispatch', run: () => { location.hash = '#dispatch'; } },
    { group: '页面导航', title: '工作目录', sub: '管理已登记的本机项目目录', badge: '#directories', run: () => { location.hash = '#directories'; } },
    { group: '页面导航', title: 'CLI 设置', sub: '检查 Codex / Antigravity / DSH 引擎状态', badge: '#cli', run: () => { location.hash = '#cli'; } },
    { group: '页面导航', title: '使用指南', sub: '快速上手、多模型说明与 FAQ', badge: '#guide', run: () => { location.hash = '#guide'; } },
    ...model.desk.projects.slice(0, 12).map(project => ({
      group: '工作目录',
      title: project.name,
      sub: project.cwd,
      badge: '目录',
      run: () => { location.hash = directoryHref(project.id); }
    }))
  ];

  const queryInput = input('cmdk', { type: 'search', class: 'cmdk-input', 'aria-label': '全局命令搜索', placeholder: '输入关键词搜索 Bot、快捷操作、页面或目录…' });
  const listEl = node('div', { class: 'cmdk-list', role: 'listbox' });
  let selectedIndex = 0;
  let visibleItems = [];

  function execute(item) {
    cmdkDialog.close();
    item.run();
  }

  function drawList() {
    const term = queryInput.value.trim().toLocaleLowerCase();
    visibleItems = actions.filter(item => !term
      || (item.title + ' ' + item.sub + ' ' + item.group + ' ' + item.badge).toLocaleLowerCase().includes(term));
    if (selectedIndex >= visibleItems.length) selectedIndex = Math.max(0, visibleItems.length - 1);
    if (!visibleItems.length) {
      listEl.replaceChildren(empty('没有匹配的命令或 Bot。'));
      return;
    }
    const groups = new Map();
    visibleItems.forEach((item, idx) => {
      const bucket = groups.get(item.group) ?? [];
      bucket.push({ item, idx });
      groups.set(item.group, bucket);
    });
    const sections = [];
    for (const [groupName, entries] of groups.entries()) {
      sections.push(node('div', { class: 'cmdk-group' },
        node('div', { class: 'cmdk-group-title' }, groupName),
        ...entries.map(({ item, idx }) => node('button', {
          type: 'button',
          role: 'option',
          class: 'cmdk-item' + (idx === selectedIndex ? ' is-selected' : ''),
          'aria-selected': String(idx === selectedIndex),
          onclick: () => execute(item),
          onmouseenter: () => { selectedIndex = idx; updateHighlight(); }
        },
        node('div', { class: 'cmdk-item-main' },
          node('strong', {}, item.title),
          node('span', { class: 'cmdk-item-sub' }, item.sub)),
        item.badge && badge(item.badge, 'dim')))));
    }
    listEl.replaceChildren(...sections);
  }

  function updateHighlight() {
    const buttons = [...listEl.querySelectorAll('.cmdk-item')];
    buttons.forEach((btn, idx) => {
      btn.classList.toggle('is-selected', idx === selectedIndex);
      btn.setAttribute('aria-selected', String(idx === selectedIndex));
    });
    buttons[selectedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }

  queryInput.addEventListener('input', () => { selectedIndex = 0; drawList(); });
  queryInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleItems.length) { selectedIndex = (selectedIndex + 1) % visibleItems.length; updateHighlight(); }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleItems.length) { selectedIndex = (selectedIndex - 1 + visibleItems.length) % visibleItems.length; updateHighlight(); }
    } else if (event.key === 'Enter' && visibleItems[selectedIndex]) {
      event.preventDefault();
      execute(visibleItems[selectedIndex]);
    }
  });

  drawList();
  cmdkDialog.replaceChildren(
    node('div', { class: 'cmdk-box' },
      node('div', { class: 'cmdk-head' },
        node('span', { class: 'cmdk-icon', 'aria-hidden': 'true' }, '⌘'),
        queryInput,
        node('button', { type: 'button', class: 'cmdk-esc', onclick: () => cmdkDialog.close() }, 'ESC')),
      listEl,
      node('div', { class: 'cmdk-foot' },
        node('span', {}, '↑ ↓ 选择'),
        node('span', {}, '↵ 执行'),
        node('span', {}, 'ESC 关闭'))));
  cmdkDialog.showModal();
  queryInput.focus?.();
}

$('#cmdk-trigger')?.addEventListener('click', openCommandPalette);
$('#theme-toggle')?.addEventListener('click', toggleTheme);
cmdkDialog?.addEventListener('click', event => {
  if (event.target === cmdkDialog) cmdkDialog.close();
});
window.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key?.toLowerCase() === 'k') {
    event.preventDefault();
    openCommandPalette();
  }
});

function render() {
  const { page, id } = route();
  for (const item of document.querySelectorAll('[data-nav]')) {
    if (item.dataset.nav === 'autoloop') item.hidden = !model.desk.autoloop;
    if (item.dataset.nav === (page === 'directories' ? 'overview' : page)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  const n = model.desk.reports.filter(item => !item.read_at).length;
  $('#unread').hidden = !n;
  $('#unread').textContent = n;
  $('#source-brief').replaceChildren(...model.desk.sources.map(source => {
    const status = sourceStatus(source);
    return node('button', { type: 'button', class: 'brief-agent ' + status.tone, title: formatAgent(source.agent) + ' · ' + status.title,
      onclick: () => sourceDetails(source.agent) },
      node('span', { class: 'source-dot', 'aria-hidden': 'true' }), formatAgent(source.agent),
      status.tone !== 'available' && node('small', {}, status.title));
  }));
  $('#sync').disabled = model.syncing;
  $('#sync').textContent = model.syncing ? '同步中…' : '同步来源';
  if (!model.loaded) return view.replaceChildren(empty(model.loadError || '正在读取本机工作台…'));
  const content = { overview, reports: inbox, directories: () => directoriesPage(id), runs: runsPage,
    dispatch: dispatchPage, cli: cliSettingsPage, autoloop: autoloopPage, guide: guidePage }[page]();
  view.replaceChildren(...content);
  if (workflowDialog.open && !model.editingGraph) renderWorkflow();
}
$('#sync').addEventListener('click', async () => {
  if (model.syncing) return;
  model.syncing = true; notify(''); render();
  try { model.desk = await api('/api/sync', {}); model.loaded = true; notify('来源已同步，可在工作室查看覆盖范围。'); }
  catch (error) { notify(error.message, true); }
  finally { model.syncing = false; render(); }
});
window.addEventListener('hashchange', () => {
  if (dialog.open) dialog.close();
  if (workflowDialog.open) workflowDialog.close();
  if (cmdkDialog?.open) cmdkDialog.close();
  notify('');
  render();
  if (route().page === 'autoloop') void loadAutoloop();
});
workflowDialog.addEventListener('close', () => {
  model.editingGraph = false;
  if (route().page === 'overview' && model.workflowId)
    [...document.querySelectorAll('[data-studio-id]')].find(card => card.getAttribute('data-studio-id') === model.workflowId)?.focus();
});
try {
  await load();
  if (model.desk.queries[0]) model.result = await api('/api/query?id=' + encodeURIComponent(model.desk.queries[0].id));
} catch (error) { model.loadError = error.message; }
render();
if (route().page === 'autoloop') void loadAutoloop();
setInterval(async () => {
  if (!model.loaded || document.hidden || model.querying || model.syncing || dialog.open || workflowDialog.open || cmdkDialog?.open) return;
  const active = document.activeElement;
  if (active?.matches('input,select,textarea')) return;
  if (route().page === 'autoloop') { await loadAutoloop(); return; }
  try {
    const next = await api('/api/desk');
    if (JSON.stringify(next) === JSON.stringify(model.desk)) return;
    if (dialog.open || workflowDialog.open || cmdkDialog?.open || document.activeElement?.matches('input,select,textarea') || model.querying || model.syncing) return;
    model.desk = next; render();
  } catch { /* Keep the last known snapshot available. */ }
}, 8000);
