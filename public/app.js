const $ = selector => document.querySelector(selector);
const view = $('#view'), dialog = $('#dialog'), message = $('#message');
const workflowDialog = $('#workflow-dialog'), workflowContent = $('#workflow-content');
const cmdkDialog = $('#cmdk-dialog');
const pages = new Set(['overview', 'reports', 'directories', 'runs', 'dispatch', 'cli', 'autoloop', 'plugins', 'guide']);
const agentName = { codex: 'Codex', dsh: 'DSH', grok: 'Grok' };
const statuses = { pending: '待处理', running: '进行中', blocked: '阻塞', review: '待确认', done: '已完成' };
const kinds = { stage: '阶段进展', blocked: '阻塞', decision: '待决定', finished: '结束汇报' };
const targetStates = { planned: '已加入规划', waiting: '等待提交', sending: '正在提交', queued: '已入队 · 待处理', unknown: '结果未知', failed: '未发送' };
const targetTones = { planned: 'dim', waiting: 'warning', sending: 'warning', queued: 'ok', unknown: 'fail', failed: 'fail' };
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
function copyText(value, trigger) {
  const done = () => {
    if (!trigger) return;
    const prev = trigger.textContent;
    trigger.textContent = '已复制';
    setTimeout(() => { if (trigger.textContent === '已复制') trigger.textContent = prev; }, 1400);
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
  copyText(content, trigger);
}
const model = {
  desk: { projects: [], reports: [], tasks: [], sources: [], queries: [], dispatches: [], conversations: [] },
  question: '', projectId: '', agent: '', result: null, querying: false, syncing: false, reportKind: '',
  reportSearch: '', unreadOnly: false, loaded: false, loadError: '', step: null, projectSearch: '', projectSource: '',
  runsSearch: '', dirTaskFilter: '', autoRunFilter: '',
  studioKind: 'all', studioSort: 'recent', studioSearch: '', studioCat: '', columnLibrary: [], zoom: 100, workflowError: '', workflowId: '', editingGraph: false,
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
function copyTextButton(value) {
  const btn = button('复制', async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.textContent = '已复制';
      setTimeout(() => { if (btn.textContent === '已复制') btn.textContent = '复制'; }, 1600);
    } catch (error) { showDialogError(error.message); }
  });
  return btn;
}

function cliPrimaryLayer(invocation = {}) {
  const layers = (invocation.processes && invocation.processes.length) ? invocation.processes : [invocation];
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i] && (layers[i].commandLine || layers[i].file)) return { layer: layers[i], index: i, layers };
  }
  return { layer: layers[layers.length - 1] || invocation, index: Math.max(layers.length - 1, 0), layers };
}
function cliRawText(layer = {}) {
  const line = layer.commandLine || '';
  if (layer.stdin == null) return line;
  if (!line) return String(layer.stdin);
  return line + '\n' + layer.stdin;
}
const cliTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
function cliTime(value) {
  return value ? cliTimeFormat.format(new Date(value)) + ' 北京时间' : '';
}
function cliResultLine(layer) {
  const parts = [];
  if (layer.pid != null) parts.push('pid ' + layer.pid);
  if (layer.exitCode != null) parts.push('exit ' + layer.exitCode);
  if (layer.signal) parts.push('signal ' + layer.signal);
  if (layer.startedAt || layer.finishedAt) {
    parts.push((cliTime(layer.startedAt) || '开始未记录') + '–' + (cliTime(layer.finishedAt) || '结束未记录'));
  }
  if (layer.timeoutMs != null) parts.push('timeout ' + layer.timeoutMs + 'ms');
  return parts.join(' · ');
}
function detailBlock(label, text) {
  if (text == null || text === '') return null;
  return node('div', { class: 'cli-detail' },
    node('h4', { class: 'cli-detail-label' }, label),
    node('pre', { class: 'preline cli-pre' }, text));
}
function cliLayerDetails(layer, title) {
  const envText = (layer.env || []).map(item => item.name + '=' + item.value).join('\n');
  const argv = [layer.file, ...(layer.args || [])].filter(item => item != null && item !== '').join('\n');
  const notes = layer.unavailable || [];
  return node('section', { class: 'cli-layer' },
    title && node('h4', { class: 'cli-layer-title' }, title),
    detailBlock('argv', argv),
    detailBlock('cwd', layer.cwd),
    layer.envRecorded === false
      ? node('p', { class: 'muted' }, '环境变量未记录')
      : detailBlock('env', envText || '（空）'),
    cliResultLine(layer) && node('p', { class: 'cli-result muted' }, cliResultLine(layer)),
    detailBlock('stdout', layer.stdout),
    detailBlock('stderr', layer.stderr),
    detailBlock('output-schema' + (layer.schemaFile ? ' · ' + layer.schemaFile : ''), layer.schema),
    detailBlock('overlay' + (layer.patchFile ? ' · ' + layer.patchFile : ''), layer.patch),
    notes.length && node('p', { class: 'muted' }, notes.join(' ')));
}
function missingCliNotice(item) {
  const tool = typeof item?.input === 'string' && item.input.trim().startsWith('{') && /"tool"\s*:/.test(item.input);
  return node('div', { class: 'cli-invocation' },
    node('p', { class: 'muted' }, tool
      ? '该节点是工作台内的工具调用。这一轮没记录进程级调用，工具内部若另起 CLI（如选栏目）也没有记录。'
      : '这一轮没保存调用详情，下面是当时的输入。'),
    item?.input && node('details', { class: 'cli-block' },
      node('summary', {}, flex(node('span', {}, '当时写入的输入'), copyTextButton(item.input))),
      node('pre', { class: 'preline cli-pre' }, item.input)));
}
function cliInvocationView(invocation, key = 'cli') {
  if (!invocation) return null;
  const { layer, index, layers } = cliPrimaryLayer(invocation);
  const notes = invocation.unavailable || [];
  const empty = layers.every(item => !item.file && !(item.args || []).length && item.stdin == null && !item.schema && !item.stdout && !item.commandLine);
  if (empty) {
    return node('details', { class: 'cli-invocation' },
      node('summary', {}, '查看输入'),
      node('p', { class: 'muted' }, notes.join(' ') || '未记录调用详情。'));
  }
  const raw = cliRawText(layer);
  const others = layers.map((item, i) => ({ item, i })).filter(entry => entry.i !== index);
  return node('details', { class: 'cli-invocation' },
    node('summary', {}, '查看输入'),
    raw !== '' && node('pre', { class: 'preline cli-pre cli-raw-pre' }, raw),
    node('details', { class: 'cli-details' },
      node('summary', {}, '调用明细'),
      cliLayerDetails(layer, layers.length > 1 ? (layer.role || '最终启动的 CLI') : ''),
      ...others.map(entry => node('div', { class: 'cli-other-layer' },
        cliLayerDetails(entry.item, '第 ' + (entry.i + 1) + ' 层' + (entry.item.role ? ' · ' + entry.item.role : '')),
        detailBlock('commandLine 与 stdin', cliRawText(entry.item)))),
      notes.length && node('p', { class: 'muted' }, notes.join(' '))));
}

function confirmByName(fieldName, value, label) {
  return node('div', { class: 'confirm-name' },
    flex(node('span', {}, label), copyTextButton(value)),
    input(fieldName, { required: true, autocomplete: 'off', 'aria-label': label }));
}
const linkButton = (label, onclick) => node('button', { type: 'button', class: 'link-button', onclick }, label);
const directoryHref = id => '#directories/' + id;
const directoryOptions = () => model.desk.projects.map(directory => [directory.id, directory.name]);
const cliNames = { agy: 'Antigravity (AGY)', codebuddy: 'CodeBuddy CLI', claude: 'Claude Code CLI', zcode: 'ZCode CLI（智谱）', grok: 'Grok CLI（xAI）' };
const formatAgent = agent => agentName[agent] ?? cliNames[agent] ?? (agent === 'autoloop' ? 'Autoloop' : '未指定');
const studioData = () => model.desk.studio ?? { agents: [], workflows: [] };
const defaultAgentCli = () => studioData().defaultCli ?? 'codex';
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
function notify(value, error = false) {
  message.textContent = value;
  message.hidden = !value;
  message.classList.toggle('error', error);
}
// 麦田顶栏选的账户类型随每个请求带给服务端：只显示这一类的工作流、Agent、定时和历史。
const accountGroup = safeStorage()?.getItem('maitian:account-group') || 'ai';
async function api(path, payload) {
  const headers = { 'X-Account-Group': accountGroup };
  const options = payload === undefined ? { headers } : {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload)
  };
  const response = await fetch('.' + path, options);
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? '请求失败');
  return json;
}
function openXReplyLink() {
  const fragment = location.hash;
  if (!fragment.startsWith('#reply/')) return false;
  const token = fragment.slice('#reply/'.length);
  const expired = '回复链接无效或已过期。';
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) {
    view.replaceChildren(empty(expired));
    return true;
  }
  view.replaceChildren(empty('正在打开 X 回复编辑器…'));
  void api('/api/x-reply-links/' + token).then(result => {
    if (location.hash !== fragment) return;
    const target = new URL(result.url);
    if (target.origin !== 'https://x.com' || target.pathname !== '/intent/tweet') throw new Error(expired);
    view.replaceChildren(node('a', { class: 'button', href: target.href, rel: 'noreferrer' }, '打开 X 回复编辑器'));
    location.replace(target.href);
  }).catch(error => {
    if (location.hash === fragment) view.replaceChildren(empty(error.message));
  });
  return true;
}
async function load() {
  model.desk = await api('/api/desk');
  // 分类库与发布共用：直接读麦田栏目清单（根路径接口，不走带 /agents 前缀的相对 fetch），失败时只影响分类下拉和筛选行。
  try { model.columnLibrary = (await (await fetch('/api/prep/contract')).json()).columns ?? []; }
  catch { model.columnLibrary = []; }
  // The scheduler snapshot also carries a wrong rules file, which the studio page shows on load.
  try { model.automation = await api(autoEndpoint); } catch { /* Keep the scoped pause label when the hub is offline. */ }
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
    report.body && fold('report/' + report.id, '', report.body, text(report.body, 'preline')));
}
async function reportDetails(report) {
  openDialog(report.title, text('正在读取时间线…'));
  const content = $('#dialog-content');
  try {
    const history = await api('/api/timeline?id=' + encodeURIComponent(report.id));
    if (!dialog.open || $('#dialog-title').textContent !== report.title) return;
    const toneForKind = k => k === 'finished' ? 'ok' : k === 'blocked' ? 'fail' : k === 'decision' ? 'warning' : 'dim';
    content.replaceChildren(...[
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
          item.body && fold('timeline/' + item.id, '', item.body, text(item.body, 'preline'), history.length === 1),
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
        }))].filter(Boolean));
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
    workflow ? text(workflow.agentNodes.length ? '按画布节点配置的来源读取。' : '请先在画布添加 Agent 节点。')
      : field('Agent 来源', agent),
    submit);
}
async function submitQuery() {
  if (model.querying || !model.question.trim()) return;
  const workflow = currentWorkflow();
  if (workflow && !workflow.agentNodes.length) {
    model.step = 'input';
    model.workflowError = '请先在画布添加 Agent 节点。';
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
      formatAgent(agent.provider), { title: agent.name, description: agent.scope === 'local' ? '仅此画布' : '引用全局定义', type: agent.scope === 'local' ? '局部 Agent' : '全局 Agent',
        avatar: agent.builtin ? 'egg' : agent.provider })))
    : button('添加节点', () => editStudioWorkflow(workflow)))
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
        node('div', {}, node('h2', { id: 'inspector-heading', tabindex: '-1' }, agent.name), text(agent.scope === 'local' ? '画布局部 Agent' : '引用全局 Agent'))),
      node('div', { class: 'inspector-body stack' }, agent.description && text(agent.description, 'preline'),
        source ? sourceList([source]) : text(formatAgent(agent.provider)),
        agent.scope === 'local' ? button('打开画布', () => openWorkflowGraph(workflow)) : button('编辑全局 Agent', () => editStudioAgent(agent))));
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
        node('span', { class: 'workflow-meta' }, workflow ? (workflow.graph?.nodes.length ?? workflow.agentNodes.length) + ' 个节点' : '3 个节点 · 2 条连线')),
      node('div', { class: 'workflow-project' }, node('span', {}, '工作目录'),
        node('button', { id: 'toolbar-project-scope', type: 'button', onclick: () => showStep('input') }, project?.name ?? '全部目录')),
      node('div', { class: 'workflow-actions' },
        workflow && model.desk.autoloop && button('定时规则', () => botRulesDialog('workflow', workflow)),
        workflow && button('编辑工作流', () => editStudioWorkflow(workflow)),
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

function modelSelect(choices, cliId, currentModel = '', fieldName = 'model', emptyLabel = '默认模型') {
  const control = node('select', { name: fieldName });
  function sync(nextCli, keepValue = '') {
    const models = [...(choices.find(option => option.id === nextCli)?.models ?? [])];
    if (keepValue && !models.includes(keepValue)) models.unshift(keepValue);
    const items = [['', emptyLabel], ...models.map(item => [item, item])];
    control.replaceChildren(...items.map(([id, label]) => node('option', { value: id }, label)));
    control.value = keepValue && models.includes(keepValue) ? keepValue : '';
  }
  sync(cliId, currentModel);
  return { control, sync };
}

function agentSkillPicker(agent, onEdit) {
  const legacy = agent?.presetContext?.skill;
  const selected = new Set(agent?.execution?.skills ?? (legacy && /^[\w-]+$/.test(legacy) ? [legacy] : []));
  const title = node('summary');
  const address = input(undefined, { maxlength: 1000, placeholder: '共享技能名称或本机 SKILL.md 路径', 'aria-label': '技能名称或路径' });
  const list = node('div', { class: 'agent-skill-list' });
  let changed = false;
  function show() {
    title.textContent = '技能' + (selected.size ? '（' + selected.size + '）' : '');
    list.replaceChildren(...(selected.size ? [...selected].map(ref =>
      node('div', { class: 'agent-skill-option' }, node('span', {}, ref),
        button('移除', () => { selected.delete(ref); edited(); }))) : [text('尚未配置技能。')]));
  }
  function edited() {
    changed = true;
    show();
    onEdit();
  }
  function add() {
    const ref = address.value.trim().replace(/^"([^"]+)"$/, '$1');
    if (!ref) { address.focus(); return; }
    if (!selected.has(ref)) { selected.add(ref); edited(); }
    address.value = '';
    address.focus();
  }
  address.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add(); }
  });
  show();
  return { field: node('details', { class: 'bot-advanced', open: selected.size > 0 }, title, list,
    node('div', { class: 'agent-skill-address' }, address, button('添加', add))),
    read: () => changed ? [...selected] : agent?.execution?.skills };
}

// 分类下拉：选项来自麦田栏目清单，只显示当前账户类型的栏目（栏目自带归属）；
// bot 已存但清单里没有的旧值也保留显示。
function categoryOptions(current) {
  const names = [...new Set([...(model.columnLibrary ?? []).filter(col => col.account_group === accountGroup).map(col => col.name),
    ...(current ? [current] : [])])];
  return [['', '未分类'], ...names.map(name => [name, name])];
}

// 栏目管理：新建、重命名、改说明、删除、改账户类型归属，改的就是发布共用的那份栏目库。
function openColumnLibraryDialog() {
  const box = node('div', { class: 'stack column-library' });
  // 栏目是账户类型级别的：弹窗只管当前类型（顶栏切到哪个类型就配置哪个），没有「两边」。
  const typeLabel = { ai: 'AI类', daily: '日常类' }[accountGroup] ?? accountGroup;
  async function call(body) {
    try { await api('/api/studio/column-library', body); } catch (error) { notify(error.message, true); throw error; }
    await load();
    render();
    draw();
  }
  function draw() {
    const rows = (model.columnLibrary ?? []).filter(col => col.account_group === accountGroup).map(col =>
      node('div', { class: 'column-library-row' },
        node('span', { class: 'column-library-name', title: col.description }, col.name),
        button('编辑', () => editColumn(col)),
        button('删除', () => removeColumn(col), 'danger')));
    const name = input('column-name', { maxlength: 40, placeholder: '栏目名称' });
    const description = input('column-description', { maxlength: 500, placeholder: '说明（必填，给写稿 AI 看的定位）' });
    box.replaceChildren(...rows,
      node('div', { class: 'column-library-row column-library-new' }, name, description,
        button('添加栏目', () => {
          const column = name.value.trim(), text = description.value.trim();
          if (!column || !text) { notify('栏目名称和说明都要填，说明是给写稿 AI 看的定位', true); return; }
          call({ action: 'create', name: column, description: text }).catch(() => {});
        })));
  }
  function editColumn(col) {
    const name = input('name', { maxlength: 40, required: true });
    name.value = col.name;
    const description = node('textarea', { name: 'description', maxlength: 500, required: true });
    description.value = col.description;
    openDialog('编辑栏目「' + col.name + '」', dialogForm('保存', [field('名称', name), field('说明', description)], async form => {
      const newName = form.get('name').trim(), newDesc = form.get('description').trim();
      if (newName === col.name && newDesc === col.description) { dialog.close(); openColumnLibraryDialog(); return; }
      await call({ action: 'edit', id: col.id, revision: col.revision, name: newName, description: newDesc, previousName: col.name });
      dialog.close();
      openColumnLibraryDialog();
    }));
    name.focus();
  }
  function removeColumn(col) {
    openDialog('删除栏目「' + col.name + '」', dialogForm('删除', [
      text('删除后使用它的任务变成未分类。')
    ], async () => {
      await call({ action: 'delete', name: col.name });
      dialog.close();
      openColumnLibraryDialog();
    }));
  }
  draw();
  openDialog('管理栏目（' + typeLabel + '）', box);
}

function agentSettingsFields(agent, onEdit) {
  const fieldName = name => onEdit ? 'local-agent-' + name : name;
  const name = input(fieldName('name'), { required: true, maxlength: 100, placeholder: '例如：项目进度巡查' });
  name.value = agent?.name ?? '';
  const provider = select(Object.entries(agentName), agent?.provider ?? 'codex', { name: fieldName('provider') });
  const choices = eggData().choices;
  const cli = select(choices.map(option => [option.id, option.label + (option.available ? '' : '（未找到）')]),
    agent?.cli ?? defaultAgentCli(), { name: fieldName('cli'), required: true });
  const modelPicker = modelSelect(choices, cli.value, agent?.model ?? '', fieldName('model'));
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
  const description = node('textarea', { name: fieldName('description'), maxlength: 600 });
  description.value = agent?.description ?? '';
  const canConfigure = studioData().agentNodeExecution;
  const category = onEdit ? null : select(categoryOptions(agent?.category), agent?.category ?? '', { name: fieldName('category') });
  const skills = studioData().canConfigureSkills ? agentSkillPicker(agent, () => onEdit?.(read())) : null;
  const task = node('textarea', { rows: 3, maxlength: 8000, placeholder: '留空时执行职责说明' });
  task.value = agent?.execution?.task ?? '';
  const names = (keys, hint) => {
    const box = node('input', { type: 'text', placeholder: hint });
    box.value = (keys ?? []).join('、');
    return box;
  };
  const required = names(agent?.execution?.inputs, '无须提供材料时留空');
  const outputs = names(agent?.execution?.outputs, '例如：候选清单、来源链接');
  const tools = studioData().tools ?? [];
  const tool = select([['', '由 CLI 执行'], ...tools.map(item => [item.id, item.name])], agent?.execution?.toolId ?? '');
  const textOnly = node('input', { type: 'checkbox' });
  textOnly.checked = agent?.execution?.textOnly === true;
  const minutes = node('input', { type: 'number', min: '1', max: '180', step: '1' });
  minutes.value = agent?.execution?.timeoutMinutes ?? '';
  const custom = { inputs: required.value, outputs: outputs.value };
  const showToolFields = () => {
    const current = tools.find(item => item.id === tool.value);
    for (const [key, box] of [['inputs', required], ['outputs', outputs]]) {
      if (current && !box.readOnly) custom[key] = box.value;
      box.value = current ? current[key].join('、') : custom[key];
      box.readOnly = Boolean(current);
    }
  };
  tool.addEventListener('change', showToolFields);
  if (tool.value) showToolFields();
  const list = box => box.value.split(/[、，,\n]/).map(key => key.trim()).filter(Boolean);
  const read = () => {
    const selected = skills?.read() ?? agent?.execution?.skills;
    return { name: name.value.trim(), provider: provider.value, cli: cli.value,
      ...(!tool.value && (modelPicker.control.value || agent?.model) ? { model: modelPicker.control.value } : {}),
      description: description.value.trim(),
      ...(!onEdit && { category: category.value }),
      ...(canConfigure && { execution: { task: task.value.trim(), inputs: list(required), outputs: list(outputs),
        ...(tool.value && { toolId: tool.value }), ...(textOnly.checked && { textOnly: true }),
        ...(minutes.value && { timeoutMinutes: Number(minutes.value) }),
        ...(selected !== undefined && { skills: selected }) } }) };
  };
  if (onEdit) {
    for (const box of [name, description, task, required, outputs, minutes]) box.addEventListener('input', () => onEdit(read()));
    for (const box of [provider, cli, modelPicker.control, tool, textOnly]) box.addEventListener('change', () => onEdit(read()));
  }
  // A tool runs the node itself, so a tool node has no model to pick.
  const modelField = studioData().canRunAgents && field('模型', modelPicker.control);
  const syncModelField = () => { if (modelField) modelField.hidden = Boolean(tool.value); };
  tool.addEventListener('change', syncModelField);
  syncModelField();
  return { read, fields: [
    node('div', { class: 'bot-fields' }, field('名称', name), !onEdit && field('分类', category), studioData().canRunAgents && field('执行 CLI', cli)),
    modelField,
    foldField('职责说明', description),
    canConfigure && foldField('预设任务', task),
    skills?.field,
    node('details', { class: 'bot-advanced' }, node('summary', {}, '高级设置'),
      tools.length > 0 && field('预设任务的执行工具', tool),
      canConfigure && node('label', { class: 'row' }, textOnly, '仅使用已提供的材料'),
      canConfigure && field('运行时长上限（分钟，留空为 10）', minutes),
      canConfigure && field('必填输入（顿号分隔）', required), canConfigure && field('命名输出（顿号分隔）', outputs),
      field('历史记录来源', provider), text('用于统一询问读取历史。'), studioData().canRunAgents && pathText)
  ] };
}

function studioPinControl(kind, bot) {
  const currentBot = () => (kind === 'agent' ? studioData().agents : studioData().workflows).find(item => item.id === bot.id);
  let pinned = Boolean((currentBot() ?? bot).pinned_at);
  const control = button('', async () => {
    if (control.disabled) return;
    control.disabled = true;
    feedback.hidden = true;
    try {
      const receipt = await api('/api/studio/pin', { kind, id: bot.id, pinned: !pinned });
      const current = currentBot();
      if (current) current.pinned_at = receipt.pinned_at;
      bot.pinned_at = receipt.pinned_at;
      pinned = Boolean(receipt.pinned_at);
      update();
      const gallery = document.getElementById('studio-gallery');
      if (gallery) drawStudioCards(gallery);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally { control.disabled = false; }
  }, 'secondary studio-pin');
  const feedback = node('span', { class: 'form-error', role: 'alert', hidden: true });
  function update() {
    control.setAttribute('aria-label', (pinned ? '取消置顶 ' : '置顶 ') + bot.name);
    control.setAttribute('aria-pressed', String(pinned));
    control.replaceChildren(node('span', { 'aria-hidden': 'true' }, pinned ? '★' : '☆'), pinned ? '取消置顶' : '置顶到工作室首行');
  }
  update();
  return node('div', { class: 'actions' }, control, feedback);
}

function openBotWorkspace(title, chat, buildEditor, { scope = 'Bot', editing = false } = {}) {
  const editor = node('section', { class: 'stack bot-editor', id: 'bot-view-edit', hidden: true, 'aria-label': scope + '编辑' });
  chat.setAttribute('id', 'bot-view-chat');
  let initialized = false;
  const views = [chat, editor];
  const buttons = views.map((panel, index) => node('button', { type: 'button', class: 'studio-tab',
    'aria-controls': panel.getAttribute('id'), 'aria-pressed': String(index === 0), onclick: () => selectView(panel)
  }, index === 0 ? '会话' : '编辑'));
  function selectView(panel) {
    if (panel === editor && !initialized) {
      editor.append(...buildEditor().filter(Boolean));
      initialized = true;
    }
    for (const [i, view] of views.entries()) {
      view.hidden = view !== panel;
      buttons[i].setAttribute('aria-pressed', String(view === panel));
    }
    showDialogError('');
  }
  openDialog(title, node('div', { class: 'studio-tabs bot-view-switch', role: 'group', 'aria-label': scope + '视图' }, buttons), chat, editor);
  if (editing) selectView(editor);
}

function agentSettingsForm(agent, onSaved) {
  const { fields, read } = agentSettingsFields(agent);
  const form = dialogForm(onSaved ? '保存设置' : '保存 Agent', fields, async () => {
    const result = await api('/api/studio/agents', { ...read(), ...(agent ? { id: agent.id } : {}) });
    if (onSaved) {
      await load(); render();
      if (dialog.open && $('#agent-settings-form') === form) onSaved(studioData().agents.find(item => item.id === agent.id) ?? agent);
      notify(result.automationError ? 'Bot 设置已保存，定时规则同步失败：' + result.automationError : 'Bot 设置已保存', Boolean(result.automationError));
      return;
    }
    if (!agent) revealStudioCreation('agent');
    await saved(agent ? '全局 Agent 已更新' : '全局 Agent 已创建');
    if (result.automationError) notify('Bot 设置已保存，定时规则同步失败：' + result.automationError, true);
  });
  form.setAttribute('id', 'agent-settings-form');
  return form;
}

function editStudioAgent(agent) {
  openDialog(agent ? 'Bot 设置' : '新建 Agent 项目', agent && studioPinControl('agent', agent), agentSettingsForm(agent));
}

function openStudioAgent(agent) {
  const cli = eggData().choices.find(option => option.id === (agent.cli ?? agent.provider));
  const status = node('div', { class: 'stack agent-run-result', role: 'status', id: 'agent-run-result' });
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
      badge(run.state === 'finished' ? '已完成' : '中断', run.state === 'finished' ? 'dim' : 'warning'), text(date(run.updated_at))),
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
  openDialog(agent.name, studioPinControl('agent', agent), agentSettingsForm(agent, openStudioAgent),
    model.desk.autoloop && agentSchedulePreview(agent),
    node('details', { class: 'bot-manual' }, node('summary', {}, '临时任务'), runForm));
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
  void refresh();
}

function agentSchedulePreview(agent) {
  const ruleStatus = node('section', { class: 'stack bot-schedule', id: 'bot-schedule-preview', 'aria-label': '定时与自动化' });
  const ruleVisible = () => dialog.open && $('#bot-schedule-preview') === ruleStatus;
  const showRules = button('定时规则', () => botRulesDialog('agent', agent));
  ruleStatus.append(showRules, text('正在读取自动化状态…'));
  void api('/api/autoloop').then(snapshot => {
    if (!ruleVisible()) return;
    const rules = (snapshot.configuration?.rules ?? []).filter(rule => rule.botKind === 'agent' && rule.botId === agent.id);
    const lines = new Map((snapshot.state?.lines ?? []).map(line => [line.name, line]));
    const recent = snapshot.state?.runs?.find(run => rules.some(rule => rule.name === run.rule));
    ruleStatus.replaceChildren(node('div', { class: 'actions' }, showRules,
      !rules.length && badge('未绑定定时'), rules.length && badge(rules.length + ' 条规则')),
    ...rules.map(rule => {
      const line = lines.get(rule.name);
      return text([rule.name, ruleTiming(rule.when, snapshot.configuration?.timezone),
        line?.paused ? pauseLabel(line.paused.reason) : line?.next && '下次运行 ' + date(line.next)].filter(Boolean).join(' · '));
    }),
    recent ? row(flex(text('最近一次自动化'), badge(autoRunState[recent.state] ?? recent.state)),
      text(recent.summary || recent.error || date(recent.createdAt)),
      !studioData().canChatBots && linkButton('查看轮次', () => autoloopWhy(recent.id)))
      : text(snapshot.online ? '尚未有自动化运行记录。' : snapshot.note));
  }).catch(error => { if (ruleVisible()) ruleStatus.replaceChildren(showRules, text(error.message)); });
  return ruleStatus;
}

function eggSettingsForm(onSaved) {
  const { cli, choices, model: currentModel = '' } = eggData();
  const options = node('select', { name: 'cli', required: true },
    choices.map(choice => node('option', { value: choice.id, disabled: !choice.available },
      choice.label + (choice.available ? '' : '（本机未找到）'))));
  options.value = cli;
  const modelPicker = modelSelect(choices, cli, currentModel);
  options.addEventListener('change', () => modelPicker.sync(options.value, ''));
  const form = dialogForm('保存 CLI', [field('生成 CLI', options), field('生成模型', modelPicker.control)], async values => {
    const selectedModel = values.get('model') ?? '';
    const payload = { cli: values.get('cli'), ...(selectedModel || currentModel ? { model: selectedModel } : {}) };
    model.desk.egg = await api('/api/studio/egg/settings', payload);
    render();
    if (dialog.open && $('#egg-settings-form') === form) onSaved();
    notify('已保存 ' + eggCliLabel(eggData().cli) + (eggData().model ? ' · ' + eggData().model : ''));
  });
  form.setAttribute('id', 'egg-settings-form');
  return form;
}

function eggResultCard(result) {
  const project = result.project;
  const graph = project.graph?.nodes ?? [];
  const current = (result.kind === 'workflow' ? studioData().workflows : studioData().agents).find(bot => bot.id === project.id);
  const kind = result.kind === 'workflow' ? '工作流' : 'Agent';
  const nodes = graph.map(item => {
    const ref = project.agentNodes?.find(agent => agent.id === item.agentId);
    return { name: item.name || ref?.name || 'Agent', detail: item.instructions || ref?.description || '' };
  });
  const config = node('div', { class: 'stack' },
    project.description && text(project.description),
    result.kind === 'agent' && text('执行 CLI · ' + eggCliLabel(project.cli)),
    result.kind === 'agent' && project.execution?.task && text(project.execution.task),
    ...nodes.filter(item => item.detail).map(item => text(item.name + ' · ' + item.detail)));
  return node('div', { class: 'egg-result' },
    node('header', { class: 'egg-result-head' },
      badge(kind, 'studio-type studio-type-' + (result.kind === 'workflow' ? 'workflow' : 'agent')),
      node('strong', {}, project.name),
      result.automation?.when?.cron && badge(ruleTiming(result.automation.when, studioData().scheduleTimezone), 'dim')),
    nodes.length > 0 && node('p', { class: 'muted egg-result-summary' }, nodes.length + ' 个节点 · ' + nodes.map(item => item.name).join(' → ')),
    node('details', { class: 'egg-result-config' }, node('summary', {}, '查看配置'),
      nodes.length > 0 && node('ol', { class: 'egg-result-nodes' }, ...nodes.map(item => node('li', {}, item.name))), config),
    current && linkButton(result.kind === 'workflow' ? '打开工作流' : '打开 Agent',
      () => result.kind === 'workflow' ? openWorkflowGraph(current, false) : openAgentConversation(current)));
}

function openEggBot(draft = '', replyTo) {
  const { cli, model: eggModel = '' } = eggData();
  const historyAvailable = studioData().canViewEggHistory === true;
  const consult = studioData().canConsultEgg === true;
  if (!consult && !replyTo) replyTo = '';
  const label = eggCliLabel(cli);
  const prompt = node('textarea', { name: 'prompt', required: true, maxlength: 2000, rows: 3,
    placeholder: '例如：我想每周收到各项目的进展和需要我决定的事。（Ctrl/Cmd + Enter 快捷发送）' });
  prompt.value = draft;
  const thread = node('div', { id: 'egg-history', class: 'bot-chat-thread', role: 'log', 'aria-label': 'Egg Bot 对话' },
    text(historyAvailable ? '正在读取对话…' : '重启台式工作台服务后，新创建的对话会保存在这里。当前服务只保存创建的 Bot。'));
  const jumpBottomBtn = node('button', { type: 'button', class: 'chat-jump-bottom', hidden: true, onclick: () => {
    thread.scrollTop = 0;
    jumpBottomBtn.hidden = true;
  } }, '↓ 回到底部');
  const stage = node('div', { class: 'bot-chat-stage' }, thread, jumpBottomBtn);
  thread.addEventListener?.('scroll', () => {
    jumpBottomBtn.hidden = (thread.scrollTop ?? 0) < 64;
  });
  const visible = () => dialog.open && $('#egg-history') === thread;
  const entries = new Map();
  let before, olderLoaded = false, timer, request, revision = 0, lastView;
  const older = linkButton('加载更早的记录', () => refresh(true));
  older.hidden = true;
  const contextPreview = node('span', { class: 'egg-context-preview' }, consult ? '继续上一轮' : '正在回复 Egg Bot 的提问');
  const contextBody = node('p', { class: 'preline' });
  const context = node('div', { class: 'egg-context', hidden: !replyTo },
    node('div', { class: 'egg-context-head' },
      node('details', { class: 'egg-context-fold' }, node('summary', {}, contextPreview), contextBody),
      linkButton(consult ? '新话题' : '改为新请求', () => { replyTo = ''; context.hidden = true; prompt.focus(); })));
  function selectParent(entry, focus = false) {
    replyTo = entry.id;
    const raw = consult ? entry.prompt : (entry.reply || entry.prompt || '');
    contextPreview.textContent = (consult ? '接着聊' : '正在回复 Egg Bot 的提问') + (raw ? ' · ' + plainPreview(raw, 80) : '');
    contextBody.textContent = raw;
    context.hidden = false;
    if (focus) prompt.focus();
  }
  function exchange(entry, latest) {
    const busy = ['running', 'binding'].includes(entry.state);
    const reply = entry.reply || (entry.state === 'binding' ? '正在保存定时规则…' : busy ? eggCliLabel(entry.cli) + ' 正在处理…' : '正在生成…');
    const history = { started: new Map([[entry.id, entry.created_at]]),
      openIds: latest ? [entry.id + '/user', entry.id + '/bot'] : [] };
    const state = busy ? 'running' : { created: 'done', answered: 'done', failed: 'failed', interrupted: 'interrupted' }[entry.state];
    const response = chatMessage({ role: 'bot', id: entry.id + '/bot', label: 'Egg Bot · ' + eggCliLabel(entry.cli),
      at: entry.updated_at, text: reply, state }, history);
    if (entry.state === 'clarify' || (consult && ['created', 'answered'].includes(entry.state)))
      response.append(linkButton(entry.state === 'clarify' ? '回复这条提问' : '从这里继续', () => selectParent(entry, true)));
    const result = entry.result;
    const runDetails = [
      result?.reviewedSkills?.length && node('div', {}, node('strong', {}, '已查阅的技能'), text(result.reviewedSkills.join('、'))),
      ...(result?.cliInvocations?.length ? result.cliInvocations.map((item, index) => cliInvocationView(item, entry.id + '/cli/' + index))
        : ['created', 'answered', 'failed'].includes(entry.state) ? [node('p', { class: 'muted' }, '未记录调用详情。')] : [])
    ].filter(Boolean);
    if (runDetails.length) response.append(more('egg-run/' + entry.id, '运行详情',
      result?.reviewedSkills?.length ? '查阅 ' + result.reviewedSkills.length + ' 项技能' : '', ...runDetails));
    if (result?.project) response.append(eggResultCard(result));
    const message = chatMessage({ role: 'user', id: entry.id + '/user', at: entry.created_at, text: entry.prompt }, history);
    const parent = entries.get(entry.reply_to);
    if (parent) {
      const prior = node('details', { class: 'egg-prior' },
        node('summary', {}, consult ? '上一轮' : '回复的提问'),
        node('p', { class: 'preline' }, parent.reply || parent.prompt || ''));
      const parts = Array.from(message.children);
      message.replaceChildren(parts[0], prior, ...parts.slice(1));
    }
    return [message, response];
  }
  function acceptReply(entry) {
    if (!request || !entry || ['running', 'binding'].includes(entry.state)) return;
    if (['created', 'answered', 'clarify'].includes(entry.state)) {
      prompt.value = '';
      if (consult || entry.state === 'clarify') selectParent(entry);
      else { replyTo = ''; context.hidden = true; }
    }
    request = null;
  }
  function draw(previous = false) {
    const ordered = [...entries.values()].sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    const nextView = ordered.map(entry => [entry.id, entry.state, entry.updated_at]).join('|');
    if (nextView === lastView) return ordered;
    const height = thread.scrollHeight, top = thread.scrollTop;
    const follow = lastView === undefined || top < 48;
    const latest = ordered.at(-1)?.id;
    thread.replaceChildren(...(ordered.length ? ordered.flatMap(entry => exchange(entry, entry.id === latest)) : [text('描述你想达到的结果。')]));
    if (previous) thread.scrollTop = top + thread.scrollHeight - height;
    else if (follow) thread.scrollTop = 0;
    lastView = nextView;
    return ordered;
  }
  async function refresh(previous = false) {
    clearTimeout(timer);
    if (!historyAvailable || !visible() || (previous && !before)) return;
    const current = ++revision;
    try {
      const page = await api('/api/studio/egg/history' + (previous ? '?before=' + before : ''));
      if (!visible() || revision !== current) return;
      if (previous || !olderLoaded) before = page.next;
      if (previous) olderLoaded = true;
      older.hidden = !before;
      page.entries.forEach(entry => entries.set(entry.id, entry));
      const ordered = draw(previous);
      if (consult && replyTo === undefined && !['running', 'binding'].includes(ordered.at(-1)?.state)) {
        const last = ordered.findLast(entry => ['created', 'answered', 'clarify'].includes(entry.state));
        if (last) selectParent(last);
        else replyTo = '';
      }
      const submitted = request && entries.get(request.id);
      acceptReply(submitted);
      if (submitted?.state === 'created') {
        const { kind, project } = submitted.result;
        if (!(kind === 'workflow' ? studioData().workflows : studioData().agents).some(bot => bot.id === project.id && bot.updated_at === project.updated_at)) {
          await load();
          if (!visible() || revision !== current) return;
          render();
        }
      }
      const busy = ordered.some(entry => ['running', 'binding'].includes(entry.state));
      timer = setTimeout(refresh, busy || request ? 2000 : 10000);
    } catch (cause) {
      if (!visible() || revision !== current) return;
      if (lastView === undefined) thread.replaceChildren(text('读取创建对话失败。' + cause.message));
      timer = setTimeout(refresh, 5000);
    }
  }
  const starterExamples = [
    ['每日 AI 简报（定时）', '创建一个每天早上 9 点整理 AI 行业关键动态并给出行动建议的助手。'],
    ['代码评审专家', '创建一个严谨的代码审查助手，负责找出潜在 Bug、性能隐患和可维护性改进点。'],
    ['多步资料工作流', '建一个资料分析工作流：先由研究助手梳理背景与关键事实，再由总结助手提炼可执行结论。']
  ];
  const form = dialogForm(consult ? '发送' : studioData().tools ? '提交需求' : '生成并创建', [context,
    field(consult ? '你想做什么？' : studioData().tools ? '描述要创建的 Bot 或要调整的工作流' : '描述要创建的 Agent 或工作流', prompt),
    node('div', { class: 'query-examples', 'aria-label': '快速示例' },
      starterExamples.map(([title, sample]) => node('button', { type: 'button', class: 'chip', onclick: () => {
        prompt.value = sample;
        prompt.focus?.();
      } }, title)))], async fields => {
    if (consult && replyTo === undefined) {
      await refresh();
      if (replyTo === undefined) throw Error('上一轮尚未读回，请稍后再发。');
    }
    const message = fields.get('prompt').trim();
    if (!request || request.prompt !== message || request.replyTo !== replyTo) request = { id: newId(), prompt: message, cli, replyTo };
    const submitted = request;
    const previousText = prompt.value;
    prompt.value = '';
    if (historyAvailable && !entries.has(submitted.id)) {
      entries.set(submitted.id, { id: submitted.id, reply_to: submitted.replyTo || '', prompt: message, cli,
        state: 'running', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), reply: '', result: null, seq: 1e15 });
      lastView = undefined;
      draw();
    }
    clearTimeout(timer);
    timer = setTimeout(refresh, 350);
    try {
      const result = await api('/api/studio/egg', submitted);
      if (result.project) { await load(); render(); }
      lastView = undefined;
      const messageText = result.kind === 'answer' ? 'Egg Bot 已答复' : (result.change ? '已更新「' : '已创建「') + result.project.name + '」';
      if (!visible()) notify(messageText);
      else if (!historyAvailable) {
        thread.append(...exchange({ cli, prompt: message, reply: messageText + '。', result }, true));
        prompt.value = ''; request = null;
      }
    } catch (error) {
      if (!prompt.value.trim()) prompt.value = previousText;
      if (!visible()) { notify(error.message, true); return; }
      if (!historyAvailable) {
        thread.append(...exchange({ cli, prompt: message, reply: error.message }, true));
        request = null; return;
      }
      await refresh();
      const entry = entries.get(submitted.id);
      if (!entry) throw error;
      if (entry.state === 'created') { await load(); render(); lastView = undefined; }
    } finally {
      if (visible()) await refresh();
    }
  });
  prompt.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit?.();
    }
  });
  const egg = studioData().agents.find(item => item.builtin);
  openBotWorkspace('Egg Bot', node('section', { class: 'bot-chat egg-chat' },
    node('div', { class: 'row-label egg-chat-head' },
      node('div', { class: 'egg-chat-title' },
        node('h3', {}, consult ? '对话记录' : '创建对话'),
        badge('生成 CLI · ' + label + (eggModel ? ' · ' + eggModel : ''), 'dim'))), stage, older, form),
    () => [egg && studioPinControl('agent', egg), eggSettingsForm(() => openEggBot(prompt.value, replyTo))]);
  void refresh();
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

function editModelOrder(choices, order) {
  const ranked = structuredClone(order.models);
  const threshold = input('minimum', { type: 'number', min: 1, max: 100, step: 1, required: true });
  threshold.value = order.minimum;
  const list = node('div', { class: 'stack' });
  const cliOptions = choices.map(cli => [cli.id, cli.label + (cli.available ? '' : '（未找到）')]);
  function renderRows() {
    list.replaceChildren(...ranked.map((candidate, index) => {
      const cli = select(cliOptions, candidate.cli, { 'aria-label': '第 ' + (index + 1) + ' 项 CLI' });
      const picker = modelSelect(choices, candidate.cli, candidate.model, 'model', 'CLI 当前模型');
      picker.control.setAttribute('aria-label', '第 ' + (index + 1) + ' 项模型');
      cli.addEventListener('change', () => {
        candidate.cli = cli.value;
        candidate.model = '';
        picker.sync(cli.value);
      });
      picker.control.addEventListener('change', () => { candidate.model = picker.control.value; });
      const move = offset => {
        const other = index + offset;
        [ranked[index], ranked[other]] = [ranked[other], ranked[index]];
        renderRows();
      };
      const up = button('上移', () => move(-1));
      const down = button('下移', () => move(1));
      const remove = button('移除', () => { ranked.splice(index, 1); renderRows(); });
      up.disabled = index === 0;
      down.disabled = index === ranked.length - 1;
      remove.disabled = ranked.length === 1;
      return node('div', { class: 'model-order-row' }, text(index === 0 ? '1 · 默认' : String(index + 1)), cli, picker.control,
        node('div', { class: 'model-order-actions' }, up, down, remove));
    }));
  }
  const add = button('添加模型', () => {
    const choice = choices.find(cli => cli.available && !ranked.some(candidate => candidate.cli === cli.id)) ?? choices[0];
    ranked.push({ cli: choice.id, model: choice.appliedModel ?? '' });
    renderRows();
  });
  renderRows();
  openDialog('模型优先顺序', dialogForm('保存顺序', [
    field('最低剩余额度（%）', threshold),
    text('跟随排序的节点开跑前逐项检查，低于门槛就看下一项。'),
    list, add
  ], async form => {
    const result = await api('/api/cli/model-order', { minimum: Number(form.get('minimum')), models: ranked });
    model.desk.studio.modelOrder = result;
    model.desk.studio.defaultCli = result.models[0].cli;
    dialog.close();
    render();
    notify('已保存模型优先顺序');
  }));
}

function chooseAllAgentClis(choices) {
  if (!choices.length) return notify('工作台尚未接入 CLI', true);
  const control = select(choices.map(c => [c.id, c.label + (c.available ? '' : '（未找到启动文件）')]),
    choices.find(c => c.id === defaultAgentCli())?.id ?? choices[0].id, {name:'cli'});
  const warning = text('');
  const missing = () => !choices.find(c => c.id === control.value)?.available;
  const update = () => {
    warning.hidden = !missing();
    warning.textContent = '本机尚未找到这个 CLI。应用后所有 Agent 都会改用它，安装或设置目录前无法执行任务。';
  };
  control.addEventListener('change',update); update();
  openDialog('切换所有 Agent 的 CLI', dialogForm('应用到全部 Agent', [
    field('执行 CLI', control), warning,
    text('同时更新 Egg Bot、全局 Agent 和工作流的局部 Agent。跟随排序的节点按「模型优先顺序」选择执行模型。')
  ], async form => {
    const result = await api('/api/cli/all', {cli:form.get('cli'), allowMissing:missing()});
    dialog.close();
    model.desk = await api('/api/desk'); render();
    notify('已切换到 ' + eggCliLabel(result.cli) + '，更新了 ' + result.globals + ' 个普通全局 Agent、' + result.locals + ' 个局部节点。');
  }));
}

function zcodeAccountLabel(account) {
  const region = account?.region === 'bigmodel' ? '国内' : '国际';
  return account?.status === 'confirmed' ? '智谱已登录 · ' + region
    : account?.status === 'pending' ? '智谱等待授权 · ' + region
    : account?.status === 'unavailable' ? '智谱 CLI 未找到' : '智谱登录未确认';
}
function paintZcodeAccount(el,account) {
  el.textContent = zcodeAccountLabel(account);
  el.classList.toggle('ok',account?.status==='confirmed');
  el.title = account?.verifiedAt ? '上次确认登录：' + date(account.verifiedAt) + '。授权可能在官网撤销。' : '工作台尚无可核实的当前登录回执';
}
function zcodeBadge(account, clickable=false) {
  const el = node(clickable?'button':'span', {class:'badge', 'data-zcode-status':'', ...(clickable && {type:'button',onclick:openZcodeLogin})});
  paintZcodeAccount(el,account); return el;
}
function reflectZcode(account) {
  if (!account) return;
  const cli = eggData().choices?.find(c=>c.id==='zcode');
  if (cli) cli.account=account;
  for (const el of document.querySelectorAll?.('[data-zcode-status]') ?? []) paintZcodeAccount(el,account);
}
function openZcodeLogin() {
  const route = '/api/cli/zcode/login', region = select([['bigmodel','智谱国内账号'],['zai','Z.AI 国际账号']], 'bigmodel');
  const status = node('p',{role:'status'},'正在读取本次登录状态…');
  const link = node('a',{class:'button primary',target:'_blank',rel:'noopener noreferrer',hidden:true},'打开智谱官方授权页');
  const start = button('开始网页授权',()=>request({action:'start',region:region.value}));
  const cancel = button('取消本次授权',()=>request({action:'cancel'}));
  const holder = node('div',{class:'stack'},field('账号地区',region),status,
    node('div',{class:'actions'},start,link,cancel),text('在官方网页完成登录后回到这里，工作台会自动显示授权结果。'));
  let timer, seq=0;
  const active=()=>dialog.open && holder.isConnected;
  async function request(command) {
    const turn=++seq; clearTimeout(timer);
    start.disabled=cancel.disabled=true;
    try {
      const state=await api(route,command);
      if (!active() || turn!==seq) return;
      const pending=['starting','waiting'].includes(state.phase);
      reflectZcode(state.account ?? (pending ? {status:'pending',region:state.region} : null));
      region.disabled=pending;
      if(pending && state.region) region.value=state.region;
      else if(!command && state.account?.status==='confirmed') region.value=state.account.region;
      start.hidden=pending; cancel.hidden=!pending; link.hidden=state.phase!=='waiting';
      if(!link.hidden) link.href=state.url; else link.removeAttribute('href');
      const failures={catalog:'智谱 CLI 未找到内置模型配置，请核对所选的 ZCode 安装目录。',credentialStore:'智谱 CLI 无法使用系统凭据存储，请检查系统凭据服务和 ZCode 安装是否完整。',callback:'智谱 CLI 无法启动本机授权回调，请重试。',network:'智谱 CLI 连接授权服务失败，请检查网络后重试。',startup:'智谱 CLI 未能启动，请核对安装目录。'};
      status.textContent=({idle:'可发起网页授权。',starting:'正在获取官方授权地址…',waiting:'请点击「打开智谱官方授权页」，在网页确认后回到这里。',confirmed:'智谱 CLI 已确认本次登录成功。',expired:'本次授权已过期，请重新开始。',cancelled:'本次授权已取消。',failed:failures[state.reason] || '智谱 CLI 已退出，未确认授权成功。可重新发起授权。'})[state.phase];
      if (state.account && ['idle','confirmed'].includes(state.phase)) {
        status.textContent = zcodeAccountLabel(state.account) + (state.account.verifiedAt ? '。上次确认于 ' + date(state.account.verifiedAt) + '。' : '。');
      }
      start.textContent = state.account?.status==='confirmed' ? '重新授权或切换账号' : '开始网页授权';
      if(pending) timer=setTimeout(()=>{if(active())void request()},1000);
    } catch (error) { if(active() && turn===seq) { status.textContent=error.message; start.hidden=false; } }
    finally { if(turn===seq) start.disabled=cancel.disabled=false; }
  }
  start.hidden=cancel.hidden=true;
  openDialog('智谱 CLI 网页登录',holder);
  void request();
}

function cliAccountButton(cli) {
  if(!studioData().canLoginClis) return null;
  if(cli.id==='zcode' && cli.available) return button('网页登录',openZcodeLogin,'primary');
  const instructions = {codex:'登录窗口会调用 codex login，请在官方浏览器页面确认。',
    agy:'在本机 Antigravity 窗口选择 Google 登录方式，然后在浏览器确认。已有登录时可能直接进入 CLI。',
    codebuddy:'在 CodeBuddy 启动界面选择国内站或国际站，然后在浏览器确认。',
    claude:'登录窗口会调用 claude auth login，请在官方浏览器页面确认。',
    grok:'登录窗口会调用 grok login，请在官方浏览器页面确认。',
    dsh:'此版本使用 DSH 配置中的模型供应商和凭据。请在 DSH 客户端配置对应供应商，本页不接收密钥。'};
  return button(cli.id==='dsh'?'账号配置':'登录',()=>{
    const message=text(instructions[cli.id] || '请使用该 CLI 的官方登录方式。');
    const open=button('在本机发起授权',async()=>{
      open.disabled=true;
      try { await api('/api/cli/login',{cli:cli.id}); message.textContent+=' 已打开本机登录窗口，授权结果以 CLI 提示为准。'; }
      catch(e) { showDialogError(e.message); open.disabled=false; }
    },'primary');
    openDialog(cli.label+' 账号',message,!cli.available && text('未检测到启动文件。安装后可在本卡片设置目录。'),
      !cli.available ? button('设置目录',()=>editCliDirectory(cli)) : ['agy','claude','codebuddy','codex','grok'].includes(cli.id) && open);
  });
}

const expandedCliModels = new Set();
function confirmCliModel(cli, selected) {
  const studio=studioData(), globals=studio.agents.filter(a=>!a.builtin && a.cli===cli.id).length;
  if (!studio.canApplyCliModel) {
    openDialog('模型设置尚未生效',node('div',{class:'stack'},text('工作台服务仍在运行旧版本，重启后即可批量设置模型。本次未更改任何 Agent。'),button('知道了',()=>dialog.close())));
    return;
  }
  const locals=studio.workflows.flatMap(w=>w.graph?.nodes ?? []).filter(n=>n.scope==='local' && n.localAgent?.cli===cli.id).length;
  const egg=eggData().cli===cli.id;
  const form=dialogForm('确认应用',[
    text('将 '+cli.label+' 的模型设为 '+selected+'。'),
    text('应用范围：'+globals+' 个全局 Agent、'+locals+' 个工作流局部节点'+(egg?'和 Egg Bot':'')+'。新建同类 Agent 也会使用这个模型。其他 CLI 保持原设置。'),
    !cli.available && text('尚未找到这个 CLI，配置可先保存，安装后才能运行。')
  ],async()=>{
    const result=await api('/api/cli/model',{cli:cli.id,model:selected});
    dialog.close(); await load(); render();
    notify('已应用 '+result.model+'，更新 '+result.globals+' 个全局 Agent 和 '+result.locals+' 个局部节点。');
  });
  form.querySelector('.actions').append(button('取消',()=>dialog.close()));
  openDialog('确认更换 '+cli.label+' 的模型',form);
}
const cliQuotaCache = {};
let cliQuotaAutoLoaded = false;
function quotaText(quota) {
  return quota.items.map(item => item.label + ' 剩 ' + item.percent + '%'
    + (item.resetAt ? '（' + new Date(item.resetAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 重置）' : '')).join('；');
}
async function refreshAllQuotas() {
  const clis = ['agy', 'codex', 'grok', 'zcode'];
  const settled = await Promise.allSettled(clis.map(cli => api('/api/cli/quota', { cli })));
  settled.forEach((result, i) => {
    if (result.status === 'fulfilled') cliQuotaCache[clis[i]] = result.value;
    else notify(clis[i] + ' 额度查询失败：' + result.reason.message, true);
  });
  render();
}
function cliSettingsPage() {
  // 额度进页面自动拉一次，不再要求手动点「刷新额度」才显示。
  if (!cliQuotaAutoLoaded) { cliQuotaAutoLoaded = true; void refreshAllQuotas(); }
  const choices = eggData().choices ?? [];
  const order = studioData().modelOrder;
  const first = order?.models[0];
  const readyCount = choices.filter(c => c.available).length;
  const totalModels = choices.reduce((sum, c) => sum + (c.models?.length ?? 0), 0);
  const cards = choices.map(cli => {
    const location = cli.executable ?? (cli.directory || 'PATH 中未找到启动文件');
    const models = cli.models ?? [];
    const tone = { agy: 'agy', dsh: 'dsh', zcode: 'zcode' }[cli.id] ?? 'codex';
    const expanded=expandedCliModels.has(cli.id);
    const rankedModels=models.includes(cli.appliedModel)
      ? [cli.appliedModel,...models.filter(m=>m!==cli.appliedModel)] : models;
    const previewModels = expanded?models:rankedModels.slice(0, 6);
    return node('article', { class: 'cli-card' + (cli.available ? ' is-ready' : ' is-missing'), 'data-cli': tone },
      node('header', { class: 'cli-card-head' },
        node('div', { class: 'cli-card-identity' },
          botAvatar(tone, 'cli-card-avatar'),
          node('div', { class: 'cli-card-titles' },
            node('h3', {}, cli.label),
            node('div', { class: 'cli-card-badges' },
              badge(cli.available ? '已找到' : '未找到', cli.available ? 'ok' : 'dim'),
              cli.id==='zcode' && cli.account && zcodeBadge(cli.account),
              badge(cli.directory ? '手动指定' : '自动查找', 'dim')))),
        node('div',{class:'actions'},cliAccountButton(cli),
          button('设置目录', () => editCliDirectory(cli), 'secondary'))),
      node('div', { class: 'cli-card-path' },
        node('span', { class: 'cli-path-label' }, '启动路径'),
        node('code', { class: 'cli-path-code wrap' }, location)),
      node('div', { class: 'cli-card-models' },
        node('span', { class: 'cli-path-label' }, models.length ? '已发现可用模型 (' + models.length + ')' : '可用模型'),
        cli.appliedModel && text('已应用模型：'+cli.appliedModel),
        models.length
          ? node('div', { class: 'cli-model-pills' },
            ...previewModels.map(m => node('button', {type:'button',class:'cli-model-pill','data-cli-model':m,
              'aria-pressed':String(cli.appliedModel===m),onclick:()=>confirmCliModel(cli,m)},m)),
            models.length>6 && node('button',{type:'button',class:'cli-model-pill is-more','aria-expanded':String(expanded),
              onclick:()=>{if(expanded)expandedCliModels.delete(cli.id);else expandedCliModels.add(cli.id);render();}},expanded?'收起':'+'+(models.length-6)))
          : text(cli.available ? '使用该 CLI 默认模型配置' : '配置可用启动目录后自动检测模型列表', 'muted')),
      cliQuotaCache[cli.id] && node('div', { class: 'cli-card-quota' },
        node('span', { class: 'cli-path-label' }, '额度（' + new Date(cliQuotaCache[cli.id].fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 查询）'),
        text(quotaText(cliQuotaCache[cli.id]))));
  });
  const kpi = node('div', { class: 'kpi-strip compact cli-kpi' },
    node('div', { class: 'kpi-card static is-success' }, node('span', { class: 'kpi-label' }, '就绪引擎'), node('strong', { class: 'kpi-value' }, readyCount + ' / ' + choices.length)),
    node('div', { class: 'kpi-card static is-accent' }, node('span', { class: 'kpi-label' }, '已发现模型'), node('strong', { class: 'kpi-value' }, totalModels)),
    node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, 'Egg Bot 当前引擎'), node('strong', { class: 'kpi-value cli-kpi-name' }, eggCliLabel(eggData().cli))),
    first && node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, '排序首选'),
      node('strong', { class: 'kpi-value cli-kpi-name' }, first.model || eggCliLabel(first.cli)),
      text(order.minimum + '% 最低剩余额度')));
  return [heading('CLI 设置', '管理本机执行引擎的安装目录、登录方式和可用模型。',
    button('刷新额度', refreshAllQuotas),
    order && button('模型优先顺序', () => editModelOrder(choices, order)),
    studioData().canSwitchAllClis && button('切换所有 Agent 的 CLI', () => chooseAllAgentClis(choices), 'primary')),
    kpi,
    !studioData().canRunAgents && text('普通 Agent 的执行入口将在工作台服务更新后显示。'),
    node('div', { class: 'cli-grid cli-settings' }, cards)];
}

function editStudioWorkflow(workflow) {
  if (studioData().canEditWorkflowGraph) { openWorkflowGraph(workflow); return; }
  const name = input('name', { required: true, maxlength: 100, placeholder: '例如：每周项目跟进' });
  name.value = workflow?.name ?? '';
  const description = node('textarea', { name: 'description', maxlength: 600 });
  description.value = workflow?.description ?? '';
  const category = select(categoryOptions(workflow?.category), workflow?.category ?? '', { name: 'category' });
  const selected = new Set(workflow?.agentNodes.map(agent => agent.id));
  const options = studioData().agents.filter(agent => !agent.builtin || selected.has(agent.id));
  const refs = node('fieldset', { class: 'agent-reference-list' }, node('legend', {}, '引用全局 Agent'),
    options.length ? options.map(agent => node('label', { class: 'checkline' },
      input('agentId', { type: 'checkbox', value: agent.id, checked: selected.has(agent.id) }),
      agent.name + ' · ' + formatAgent(agent.provider)))
      : text('还没有全局 Agent。可以先保存工作流，再到 Agent 分类创建。'));
  openDialog(workflow ? '编辑工作流' : '新建工作流项目', workflow && studioPinControl('workflow', workflow), dialogForm('保存工作流', [
    field('名称', name), field('说明', description), field('分类', category), refs
  ], async form => {
    await api('/api/studio/workflows', {
      name: form.get('name'), description: form.get('description'), category: form.get('category'), agentIds: form.getAll('agentId'),
      ...(workflow ? { id: workflow.id } : {})
    });
    if (!workflow) revealStudioCreation('workflow');
    if (workflowDialog.open) model.step = 'input';
    await saved(workflow ? '工作流已更新' : '工作流已创建');
  }));
}

// Positions are a projection for reading. Saved coordinates and execution edges stay untouched.
function sequencePositions(nodes, edges) {
  const incoming = new Map(nodes.map(n => [n.id, []])), outgoing = new Map(nodes.map(n => [n.id, []]));
  for (const { from, to } of edges) {
    if (!incoming.has(to) || !outgoing.has(from)) continue;
    incoming.get(to).push(from); outgoing.get(from).push(to);
  }
  const remaining = new Map(nodes.map(n => [n.id, incoming.get(n.id).length]));
  const queue = nodes.filter(n => !remaining.get(n.id)).map(n => n.id);
  const places = new Map(), occupied = new Map();
  let nextLane = 0;
  for (const id of queue) {
    const parents = incoming.get(id), prev = parents.map(p => places.get(p));
    const column = prev.length ? Math.max(...prev.map(p => p.column)) + 1 : 0;
    let lane;
    if (!parents.length) lane = nextLane++;
    else if (parents.length > 1) lane = (Math.min(...prev.map(p => p.lane)) + Math.max(...prev.map(p => p.lane))) / 2;
    else lane = outgoing.get(parents[0])[0] === id ? prev[0].lane : nextLane++;
    const used = occupied.get(column) ?? [];
    if (used.some(y => Math.abs(y - lane) < 0.9)) lane = nextLane++;
    used.push(lane); occupied.set(column, used);
    places.set(id, {column, lane, x: 32 + column * 216, y: 48 + Math.round(lane * 204)});
    for (const child of outgoing.get(id)) {
      remaining.set(child, remaining.get(child) - 1);
      if (!remaining.get(child)) queue.push(child);
    }
  }
  return places;
}

function stopSummary(stage) {
  if (stage?.state !== 'finished' || !stage.stop) return '';
  if (/^质量未达标/.test(stage.output || '')) return '复核未通过';
  const { urls, scores } = stage.fields ?? {};
  if (Array.isArray(scores) && scores.length) {
    if (scores.some(row => row?.action === 'invalid')) return '评分结果异常';
    if (scores.some(row => row?.action === 'blocked')) return '有原帖无法判断';
    if (!scores.every(row => row?.action === 'skip')) return '';
    return scores.length === 1 && Number.isFinite(scores[0].total)
      ? scores[0].total + ' 分未入选' : scores.length + ' 条未入选';
  }
  if (Array.isArray(urls) && !urls.length && /没有新链接/.test(stage.output)) return '无新链接';
  return '';
}

// Keep the reason visible on touch screens, including when reopening an older run.
function showRunReasons(box, steps) {
  const rows = [];
  for (const step of steps) {
    if (step.state === 'failed') {
      rows.push(node('div', {}, node('strong', {}, step.name + '失败 '), step.output));
      continue;
    }
    if (step.state !== 'finished' || !step.stop) continue;
    const scores = step.fields?.scores;
    if (!Array.isArray(scores) || !scores.length) {
      if (step.output) rows.push(node('div', {}, step.output));
      continue;
    }
    for (const item of scores) {
      if (!item || item.action === 'write') continue;
      const link = /^https:\/\//i.test(item.url) && node('a',
        { href: item.url, target: '_blank', rel: 'noopener noreferrer' }, '查看原帖 ↗');
      const label = item.action === 'invalid' ? '评分异常' : item.action === 'blocked' ? '无法判断'
        : Number.isFinite(item.total) ? item.total + '/10 · 未入选' : '未入选';
      rows.push(node('div', {}, node('strong', {}, label), '　', link, node('div', {}, item.reason)));
    }
  }
  box.replaceChildren(...rows);
}

function nodeOutcome(stage) {
  if (stage?.state === 'finished' && stage.stop) return stopSummary(stage) || '本轮不继续';
  return workflowNodeState(stage?.state);
}

// A shortcut is shown as a field/condition reference while an independent path connects its endpoints.
function graphPaths(edges) {
  const outgoing = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }
  return (from, to, omit) => {
    const visited = new Set([from]), queue = [from];
    for (const id of queue) for (const edge of outgoing.get(id) ?? []) {
      if (edge === omit || visited.has(edge.to)) continue;
      if (edge.to === to) return true;
      visited.add(edge.to); queue.push(edge.to);
    }
    return false;
  };
}
function referenceEdges(edges) {
  const reaches = graphPaths(edges);
  return edges.filter(edge => reaches(edge.from, edge.to, edge));
}
function cutGraphEdges(edges, remove) {
  const refs = new Set(referenceEdges(edges));
  const reaches = graphPaths(edges.filter(edge => !remove(edge) && !refs.has(edge)));
  return edges.filter(edge => !remove(edge) && (!refs.has(edge) || reaches(edge.from, edge.to)));
}

function openWorkflowGraph(workflow, showSettings = true, initialNodeId) {
  if (dialog.open) dialog.close();
  const agents = studioData().agents.filter(agent => !agent.builtin);
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const localEnabled = studioData().canUseLocalAgents === true;
  const nodeAgent = item => item.scope === 'local' ? item.localAgent : byId.get(item.agentId);
  const graph = structuredClone(workflow?.graph ?? { nodes: [], edges: [] });
  const nodes = graph.nodes, shareNodes = new Set();
  const savedNodes = new Set(workflow?.graph?.nodes.map(item => item.id));
  let NODE_W = 240;
  const NODE_H = 104, PORT_Y = 48;
  const vp = { x: 0, y: 0, zoom: 1 };
  let selected = nodes[0]?.id, connectFrom, dirty = false, selectedEdge = null, changingEnd = null;
  let dragPan = null, dragNode = null, pendingConn = null, connecting = null;
  let suppressPortClick = false, suppressCardClick = false;
  let showMinimap = true, quickMenuOpen = false, showDataEdges = false;
  const undoStack = [], redoStack = [];
  let sequenceView = !!workflow && nodes.length > 1, positions = new Map();
  const pos = item => positions.get(item.id) ?? item;
  function keepPositions() {
    for (const item of nodes) {
      const {x, y} = pos(item);
      Object.assign(item, {x, y});
    }
    positions.clear();
    graph.layout = 'manual';
    arrangeBtn.hidden = false;
  }
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}) => {
    if (typeof document.createElementNS !== 'function') return null;
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    return el;
  };

  const name = input('name', { required: true, maxlength: 100, placeholder: '输入工作流名称…' });
  const description = node('textarea', { name: 'description', maxlength: 600, rows: 2, placeholder: '补充工作流用途与触发场景…' });
  name.value = workflow?.name ?? '';
  description.value = workflow?.description ?? '';
  const category = select(categoryOptions(workflow?.category), workflow?.category ?? '', { name: 'category' });
  const titleEl = node('h2', { id: 'workflow-title' }, workflow?.name ?? '新建工作流');
  const error = node('p', { class: 'form-error', role: 'alert', hidden: true });
  const linkHint = node('span', { class: 'wf-link-text', role: 'status' });
  const cancelLink = linkButton('取消', () => { selectedEdge = changingEnd = connectFrom = null; renderGraph(); });
  const changeEndButton = (label, end) => linkButton(label, () => {
    changingEnd = end; connectFrom = null; drawEdges();
  });
  const changeFrom = changeEndButton('改上游', 'from'), changeTo = changeEndButton('改下游', 'to');
  const linkBanner = node('div', { class: 'wf-link-banner', hidden: true }, linkHint, changeFrom, changeTo, cancelLink);
  const dirtyBadge = node('span', { class: 'wf-dirty-dot', hidden: true }, '未保存更改');
  const nodeMetaBadge = node('span', { class: 'workflow-meta' }, '');
  const studioZcode = eggData().choices?.find(c=>c.id==='zcode');
  const canvasAccount = studioZcode?.account && zcodeBadge(studioZcode.account,true);

  const edgeSvg = svgEl('svg', { class: 'wf-edges', role: 'group', 'aria-label': '工作流连线' }) ?? node('div', { class: 'wf-edges' });
  const edgeControls = node('div', { class: 'wf-edge-controls' });
  const cards = node('div', { class: 'graph-nodes' });
  const plane = node('div', { class: 'graph-plane wf-plane' }, edgeSvg, cards, edgeControls);
  const quickPopover = node('div', { class: 'wf-quick-popover', hidden: true, role: 'dialog', 'aria-label': '快速追加节点' });
  const emptyOverlay = node('div', { class: 'wf-empty-overlay', hidden: true });
  const minimapCanvas = node('div', { class: 'wf-minimap-canvas' });
  const minimap = node('div', { class: 'wf-minimap', title: '点击小地图快速跳转视角' },
    node('div', { class: 'wf-minimap-label' }, '画布概览'), minimapCanvas);
  const stage = node('div', { class: 'wf-stage' }, plane, emptyOverlay, quickPopover, linkBanner, minimap);
  const zoomLabel = node('span', { class: 'wf-dock-zoom' }, '100%');
  const undoBtn = node('button', { type: 'button', class: 'wf-dock-btn', title: '撤销 (⌘Z / Ctrl+Z)', disabled: true, onclick: () => undo() }, '撤销');
  const redoBtn = node('button', { type: 'button', class: 'wf-dock-btn', title: '重做 (⌘⇧Z / Ctrl+Shift+Z)', disabled: true, onclick: () => redo() }, '重做');
  const minimapBtn = node('button', { type: 'button', class: 'wf-dock-btn is-active', title: '显示/隐藏小地图', onclick: () => {
    showMinimap = !showMinimap;
    minimap.hidden = !showMinimap;
    minimapBtn.classList?.toggle?.('is-active', showMinimap);
    if (showMinimap) drawMinimap();
  } }, '小地图');
  const dataEdgesBtn = node('button', { type: 'button', class: 'wf-dock-btn', 'aria-pressed': 'false',
    title: '显示或隐藏跨步骤传递的材料与条件', onclick: () => {
      showDataEdges = !showDataEdges;
      selectedEdge = null;
      drawEdges();
    } }, '补充连线');

  const nodeName = item => item.name || nodeAgent(item)?.name || 'Agent 节点';
  const toolOf = id => (studioData().tools ?? []).find(tool => tool.id === id);
  const nodeKindOf = item => nodeAgent(item)?.execution?.toolId ? 'tool' : item.scope === 'local' ? 'local' : 'global';
  const scopeLabel = item => {
    const toolId = nodeAgent(item)?.execution?.toolId;
    return toolId ? '工具 · ' + (toolOf(toolId)?.name ?? toolId) : item.scope === 'local' ? '画布局部' : '全局引用';
  };
  const tilePosition = (tile, item) => { tile.style.left = pos(item).x + 'px'; tile.style.top = pos(item).y + 'px'; };
  const nodeTilesMap = new Map();

  function updateUndoButtons() {
    undoBtn.disabled = undoStack.length === 0;
    redoBtn.disabled = redoStack.length === 0;
  }
  const snapshotGraph = () => JSON.stringify({ nodes, edges:graph.edges, layout:graph.layout, share:[...shareNodes] });
  function pushSnapshot() {
    undoStack.push(snapshotGraph());
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    updateUndoButtons();
  }
  function restoreSnapshot(raw) {
    const snap = JSON.parse(raw);
    graph.nodes.length = 0;
    graph.nodes.push(...snap.nodes);
    graph.edges = snap.edges;
    graph.layout = snap.layout;
    shareNodes.clear(); for (const id of snap.share ?? []) shareNodes.add(id);
    selectedEdge = null;
    if (selected && !nodes.some(n => n.id === selected)) selected = nodes[0]?.id;
    connectFrom = null;
    closeQuickMenu();
    markDirty();
    renderGraph();
  }
  function undo() {
    if (!undoStack.length) return;
    redoStack.push(snapshotGraph());
    restoreSnapshot(undoStack.pop());
    updateUndoButtons();
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(snapshotGraph());
    restoreSnapshot(redoStack.pop());
    updateUndoButtons();
  }

  function clientToWorld(clientX, clientY) {
    if (typeof stage.getBoundingClientRect !== 'function') return { x: clientX, y: clientY };
    const rect = stage.getBoundingClientRect();
    return { x: (clientX - rect.left - vp.x) / vp.zoom, y: (clientY - rect.top - vp.y) / vp.zoom };
  }
  function applyViewport() {
    if (vp.x === 0 && vp.y === 0 && vp.zoom === 1) {
      plane.style.transform = '';
    } else {
      plane.style.transform = `translate(${Math.round(vp.x)}px, ${Math.round(vp.y)}px) scale(${vp.zoom})`;
    }
    const grid = Math.max(10, Math.round(20 * vp.zoom));
    stage.style.backgroundSize = `${grid}px ${grid}px`;
    stage.style.backgroundPosition = `${Math.round(vp.x)}px ${Math.round(vp.y)}px`;
    zoomLabel.textContent = Math.round(vp.zoom * 100) + '%';
    drawMinimap();
  }
  function setZoom(next, clientX, clientY) {
    const clamped = Math.max(0.25, Math.min(1.6, Math.round(next * 100) / 100));
    if (typeof stage.getBoundingClientRect === 'function') {
      const rect = stage.getBoundingClientRect();
      const cx = (clientX ?? rect.left + rect.width / 2) - rect.left;
      const cy = (clientY ?? rect.top + rect.height / 2) - rect.top;
      const ratio = clamped / vp.zoom;
      vp.x = cx - (cx - vp.x) * ratio;
      vp.y = cy - (cy - vp.y) * ratio;
    }
    vp.zoom = clamped;
    applyViewport();
  }
  function fitView() {
    if (!nodes.length || typeof stage.getBoundingClientRect !== 'function') {
      vp.x = 0; vp.y = 0; vp.zoom = 1; applyViewport(); return;
    }
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) { vp.x = 0; vp.y = 0; vp.zoom = 1; applyViewport(); return; }
    const minX = Math.min(...nodes.map(n => pos(n).x));
    const minY = Math.min(...nodes.map(n => pos(n).y));
    const maxX = Math.max(...nodes.map(n => pos(n).x + NODE_W));
    const maxY = Math.max(...nodes.map(n => pos(n).y + NODE_H));
    const pad = 64;
    const spanX = Math.max(240, maxX - minX + pad * 2);
    const spanY = Math.max(180, maxY - minY + pad * 2);
    vp.zoom = Math.max(0.05, Math.min(1.12, Math.floor(Math.min(rect.width / spanX, (rect.height - 56) / spanY) * 100) / 100));
    vp.x = Math.round((rect.width - (maxX - minX) * vp.zoom) / 2 - minX * vp.zoom);
    vp.y = Math.round(((rect.height - 48) - (maxY - minY) * vp.zoom) / 2 - minY * vp.zoom);
    applyViewport();
  }

  function wouldCycle(from, to, replacing) {
    if (from === to) return true;
    const reachable = new Set([to]), queue = [to];
    for (const id of queue) for (const edge of graph.edges) if (edge !== replacing && edge.from === id && !reachable.has(edge.to)) {
      reachable.add(edge.to); queue.push(edge.to);
    }
    return reachable.has(from);
  }
  function bezierPath(x1, y1, x2, y2) {
    const dx = Math.abs(x2 - x1);
    const bend = x2 >= x1 ? Math.min(180, dx * 0.48) : Math.max(54, Math.min(180, dx * 0.48));
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
  }

  function supplementalEdges() {
    return referenceEdges(graph.edges);
  }
  function cutConnections(remove) {
    const old = graph.edges;
    graph.edges = cutGraphEdges(old, remove);
    for (const item of nodes) {
      if (old.some(e => e.to === item.id) && !graph.edges.some(e => e.to === item.id)) item.awaitingConnection = true;
    }
    return old.filter(e => !remove(e) && !graph.edges.includes(e)).length;
  }

  function edgeRoute(src, dst, lane) {
    const x1 = pos(src).x + NODE_W, y1 = pos(src).y + PORT_Y, x2 = pos(dst).x, y2 = pos(dst).y + PORT_Y;
    const midX = Math.round((x1 + x2) / 2);
    if (lane === undefined || x2 - x1 < 48) {
      return { d: bezierPath(x1, y1, x2, y2), x: midX, y: Math.round((y1 + y2) / 2) };
    }
    return { d: `M ${x1} ${y1} H ${x1 + 18} V ${lane} H ${x2 - 18} V ${y2} H ${x2}`, x: midX, y: lane };
  }

  function drawEdges() {
    const maxW = Math.max(1200, ...nodes.map(n => pos(n).x + NODE_W + 240));
    const maxH = Math.max(760, ...nodes.map(n => pos(n).y + NODE_H + 240));
    const byNode = new Map(nodes.map(n => [n.id, n]));
    if (!graph.edges.includes(selectedEdge)) selectedEdge = changingEnd = null;
    const source = byNode.get(connectFrom);
    linkBanner.hidden = !selectedEdge && !source;
    changeFrom.hidden = changeTo.hidden = !selectedEdge || !!changingEnd;
    if (selectedEdge) linkHint.textContent = changingEnd
      ? '点击新的' + (changingEnd === 'from' ? '上游' : '下游') + '节点'
      : nodeName(byNode.get(selectedEdge.from)) + ' → ' + nodeName(byNode.get(selectedEdge.to));
    else if (source) linkHint.textContent = '从「' + nodeName(source) + '」连线，点击下游节点';
    const controls = [];
    const supplemental = supplementalEdges();
    const lanes = new Map(supplemental.map((edge, index) => [edge, index]));
    const topLane = Math.min(...nodes.map(n => pos(n).y)) - 32;
    const bottomLane = Math.max(...nodes.map(n => pos(n).y + NODE_H)) + 64;
    dataEdgesBtn.hidden = supplemental.length === 0;
    dataEdgesBtn.setAttribute('aria-pressed', String(showDataEdges && supplemental.length > 0));
    dataEdgesBtn.classList.toggle('is-active', showDataEdges && supplemental.length > 0);

    if (typeof document.createElementNS === 'function' && edgeSvg.tagName?.toLowerCase() === 'svg') {
      edgeSvg.setAttribute('width', String(maxW));
      edgeSvg.setAttribute('height', String(maxH));
      edgeSvg.setAttribute('viewBox', `0 0 ${maxW} ${maxH}`);
      const defs = svgEl('defs');
      const markerNormal = svgEl('marker', { id: 'wf-arrow', viewBox: '0 0 10 10', refX: '8.5', refY: '5', markerWidth: '6.5', markerHeight: '6.5', orient: 'auto-start-reverse' });
      markerNormal.append(svgEl('path', { d: 'M 0 1 L 9 5 L 0 9 z', class: 'wf-arrow-fill' }));
      defs.append(markerNormal);
      const parts = [defs];

      const visibleEdges = graph.edges.filter(edge => !lanes.has(edge) || showDataEdges);
      for (const edge of visibleEdges) {
        const src = byNode.get(edge.from), dst = byNode.get(edge.to);
        if (!src || !dst) continue;
        const index = lanes.get(edge);
        const lane = index === undefined ? undefined
          : topLane - index * 18 >= 16 ? topLane - index * 18 : bottomLane + index * 18;
        const route = edgeRoute(src, dst, lane);
        const srcState = nodeRunStates.get(src.id)?.state;
        const dstState = nodeRunStates.get(dst.id)?.state;
        const isFlowing = dstState === 'running' && srcState === 'finished';
        const isDone = srcState === 'finished' && dstState === 'finished';
        const isSelectedEdge = selectedEdge === edge;
        parts.push(svgEl('path', {
          d: route.d,
          class: 'wf-edge-path' + (isSelectedEdge ? ' is-highlight' : ''),
          'aria-hidden': 'true',
          'data-supplemental': index === undefined ? undefined : 'true',
          'marker-end': 'url(#wf-arrow)'
        }));
        const openEdge = () => {
          changingEnd = connectFrom = null;
          selectedEdge = selectedEdge === edge ? null : edge;
          drawEdges();
          edgeControls.querySelector?.('.wf-edge-pill')?.focus?.();
        };
        const hit = svgEl('path', { d: route.d, class: 'wf-edge-hit', role: 'button', tabindex: 0,
          'aria-pressed': String(isSelectedEdge), 'aria-label': nodeName(src) + ' → ' + nodeName(dst),
          'data-edge-from': edge.from, 'data-edge-to': edge.to });
        const legend = svgEl('title');
        legend.textContent = isDone ? '两端已执行。复核是否通过请看节点结果。' :
          isFlowing ? '下游正在执行' : '两端尚未都执行完成。请看下游节点是否等待、跳过或中断。';
        hit.append(legend);
        hit.addEventListener('click', openEdge);
        hit.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          openEdge();
        });
        parts.push(hit);
        if (!isSelectedEdge) continue;
        const bindLabel = edge.bindings?.length
          ? edge.bindings.map(b => (b.output === 'output' ? 'output' : b.output) + '→' + (b.input || '?')).join(', ')
          : '';
        const wrap = node('div', { class: 'wf-edge-mid' },
          node('button', {
            type: 'button', class: 'wf-edge-pill', title: bindLabel || '查看上游输入和运行条件',
            onclick: event => { event?.stopPropagation?.(); openNode(dst, true); }
          }, '连线设置'),
          node('button', {
            type: 'button', class: 'wf-edge-del', title: '断开连线', 'aria-label': '断开 ' + nodeName(src) + ' 到 ' + nodeName(dst) + ' 的连线',
            onclick: event => {
              event?.stopPropagation?.();
              pushSnapshot();
              keepPositions(); cutConnections(item => item === edge);
              selectedEdge = null;
              markDirty(); renderGraph();
            }
          }, '×'));
        wrap.style.left = route.x + 'px';
        wrap.style.top = route.y - 20 + 'px';
        controls.push(wrap);
      }

      if (connecting) {
        const src = byNode.get(connecting.anchor);
        if (src) {
          parts.push(svgEl('path', {
            d: connecting.end === 'from'
              ? bezierPath(connecting.x, connecting.y, pos(src).x, pos(src).y + PORT_Y)
              : bezierPath(pos(src).x + NODE_W, pos(src).y + PORT_Y, connecting.x, connecting.y),
            class: 'wf-edge-preview' + (connecting.targetId ? ' is-snapped' : '')
          }));
        }
      }
      edgeSvg.replaceChildren(...parts);
    }
    edgeControls.replaceChildren(...controls);
  }

  function drawMinimap() {
    minimap.hidden = !showMinimap || !nodes.length;
    if (minimap.hidden) { minimapCanvas.replaceChildren(); return; }
    const mapW = 160, mapH = 98;
    const minX = Math.min(0, ...nodes.map(n => pos(n).x)) - 48;
    const minY = Math.min(0, ...nodes.map(n => pos(n).y)) - 48;
    const maxX = Math.max(900, ...nodes.map(n => pos(n).x + NODE_W)) + 48;
    const maxY = Math.max(540, ...nodes.map(n => pos(n).y + NODE_H)) + 48;
    const scale = Math.min(mapW / Math.max(1, maxX - minX), mapH / Math.max(1, maxY - minY));
    const items = nodes.map(item => {
      const box = node('span', { class: 'wf-mm-node kind-' + nodeKindOf(item) + (item.id === selected ? ' is-selected' : '') });
      box.style.left = Math.round((pos(item).x - minX) * scale) + 'px';
      box.style.top = Math.round((pos(item).y - minY) * scale) + 'px';
      box.style.width = Math.max(11, Math.round(NODE_W * scale)) + 'px';
      box.style.height = Math.max(6, Math.round(NODE_H * scale)) + 'px';
      return box;
    });
    if (typeof stage.getBoundingClientRect === 'function') {
      const rect = stage.getBoundingClientRect();
      if (rect.width && rect.height) {
        const frame = node('span', { class: 'wf-mm-viewport' });
        frame.style.left = Math.max(0, Math.round((-vp.x / vp.zoom - minX) * scale)) + 'px';
        frame.style.top = Math.max(0, Math.round((-vp.y / vp.zoom - minY) * scale)) + 'px';
        frame.style.width = Math.min(mapW, Math.max(18, Math.round((rect.width / vp.zoom) * scale))) + 'px';
        frame.style.height = Math.min(mapH, Math.max(12, Math.round((rect.height / vp.zoom) * scale))) + 'px';
        items.push(frame);
      }
    }
    minimapCanvas.replaceChildren(...items);
  }
  minimap.addEventListener?.('pointerdown', event => {
    if (event.button !== 0 || typeof minimapCanvas.getBoundingClientRect !== 'function' || typeof stage.getBoundingClientRect !== 'function' || !nodes.length) return;
    event?.stopPropagation?.();
    const mRect = minimapCanvas.getBoundingClientRect();
    const sRect = stage.getBoundingClientRect();
    const minX = Math.min(0, ...nodes.map(n => pos(n).x)) - 48;
    const minY = Math.min(0, ...nodes.map(n => pos(n).y)) - 48;
    const maxX = Math.max(900, ...nodes.map(n => pos(n).x + NODE_W)) + 48;
    const maxY = Math.max(540, ...nodes.map(n => pos(n).y + NODE_H)) + 48;
    const scale = Math.min(160 / Math.max(1, maxX - minX), 98 / Math.max(1, maxY - minY));
    const wx = minX + (event.clientX - mRect.left) / scale;
    const wy = minY + (event.clientY - mRect.top) / scale;
    vp.x = Math.round(sRect.width / 2 - wx * vp.zoom);
    vp.y = Math.round(sRect.height / 2 - wy * vp.zoom);
    applyViewport();
  });

  function updateMagneticTarget(worldX, worldY) {
    if (!connecting) return;
    const reverse = connecting.end === 'from', portSelector = reverse ? '.wf-port-out' : '.wf-port-in';
    let best = null, bestDist = 28 / vp.zoom;
    for (const candidate of nodes) {
      const dist = Math.hypot(worldX - pos(candidate).x - (reverse ? NODE_W : 0), worldY - (pos(candidate).y + PORT_Y));
      if (dist < bestDist) { bestDist = dist; best = candidate; }
    }
    for (const tile of nodeTilesMap.values()) {
      const p = tile.querySelector?.(portSelector);
      p?.classList?.toggle?.('is-valid-target', false);
      p?.classList?.toggle?.('is-invalid-target', false);
    }
    if (best) {
      const invalid = linkProblem(reverse ? best.id : connecting.anchor, reverse ? connecting.anchor : best.id, connecting.edge);
      const portEl = nodeTilesMap.get(best.id)?.querySelector?.(portSelector);
      portEl?.classList?.toggle?.(invalid ? 'is-invalid-target' : 'is-valid-target', true);
      connecting.targetId = best.id;
      if (!invalid) {
        connecting.x = pos(best).x + (reverse ? NODE_W : 0);
        connecting.y = pos(best).y + PORT_Y;
        return;
      }
    }
    if (!best) connecting.targetId = null;
    connecting.x = worldX;
    connecting.y = worldY;
  }

  function closeQuickMenu() {
    quickMenuOpen = false;
    quickPopover.hidden = true;
    quickPopover.replaceChildren();
  }
  function openQuickMenu(worldX, worldY, fromId) {
    if (nodes.length >= 20) { notify('画布最多支持 20 个节点', true); return; }
    quickMenuOpen = true;
    quickPopover.hidden = false;
    const sx = Math.max(12, Math.round(worldX * vp.zoom + vp.x));
    const sy = Math.max(12, Math.round(worldY * vp.zoom + vp.y));
    const maxL = typeof stage.getBoundingClientRect === 'function' ? Math.max(12, stage.getBoundingClientRect().width - 260) : sx;
    const maxT = typeof stage.getBoundingClientRect === 'function' ? Math.max(12, stage.getBoundingClientRect().height - 320) : sy;
    quickPopover.style.left = Math.min(sx, maxL) + 'px';
    quickPopover.style.top = Math.min(sy, maxT) + 'px';

    const tools = localEnabled ? (studioData().tools ?? []) : [];
    const search = input('wf-quick-search', { type: 'search', class: 'wf-quick-search', placeholder: '筛选要追加的节点…' });
    const list = node('div', { class: 'wf-quick-list' });
    const pick = (fn) => {
      closeQuickMenu();
      const created = fn({ x: Math.max(16, Math.round(worldX)), y: Math.max(16, Math.round(worldY)) }, fromId);
      return created;
    };
    function drawChoices() {
      const term = search.value.trim().toLocaleLowerCase();
      const rows = [];
      if (localEnabled && (!term || '自定义局部 agent'.includes(term))) {
        rows.push(node('button', { type: 'button', class: 'wf-quick-item kind-local', onclick: () => pick((pos, src) => addAgent(true, null, pos, src)) },
          node('strong', {}, '+ 自定义局部 Agent'), node('span', {}, '当前画布专属步骤')));
      }
      for (const tool of tools) {
        if (term && !(tool.name + ' ' + (tool.description ?? '')).toLocaleLowerCase().includes(term)) continue;
        rows.push(node('button', { type: 'button', class: 'wf-quick-item kind-tool', onclick: () => pick((pos, src) => addAgent(true, tool, pos, src)) },
          node('strong', {}, tool.name), node('span', {}, '工具 · ' + (tool.inputs?.join(', ') || '无输入'))));
      }
      for (const agent of agents) {
        if (term && !(agent.name + ' ' + (agent.description ?? '') + ' ' + (agent.model ?? '')).toLocaleLowerCase().includes(term)) continue;
        rows.push(node('button', { type: 'button', class: 'wf-quick-item kind-global', onclick: () => pick((pos, src) => addGlobalAgentNode(agent, pos, src)) },
          node('strong', {}, agent.name), node('span', {}, [eggCliLabel(agent.cli), agent.model].filter(Boolean).join(' · '))));
      }
      list.replaceChildren(...(rows.length ? rows : [text('没有匹配的节点', 'muted')]));
    }
    search.addEventListener('input', drawChoices);
    drawChoices();
    quickPopover.replaceChildren(
      node('div', { class: 'wf-quick-head' }, node('strong', {}, fromId ? '追加并自动连线' : '添加节点'),
        node('button', { type: 'button', class: 'wf-quick-close', onclick: closeQuickMenu }, '×')),
      search, list);
    search.focus?.();
  }

  function toggleLayout() {
    sequenceView = !sequenceView; selectedEdge = null;
    renderGraph(); frameSequence();
  }
  function frameSequence() {
    fitView();
    if (sequenceView && graph.layout !== 'manual' && vp.zoom < 0.8) {
      vp.zoom = 0.8; vp.x = 8;
      const rect = stage.getBoundingClientRect();
      const height = Math.max(...nodes.map(n => pos(n).y + NODE_H));
      vp.y = Math.max(8, Math.round((rect.height - 50 - height * vp.zoom) / 2)); applyViewport();
    }
  }

  function applyTemplate(kind) {
    if (!agents.length && !localEnabled) {
      error.textContent = '请先新建至少一个全局 Agent，再套用模板。';
      error.hidden = false;
      return;
    }
    pushSnapshot();
    nodes.length = 0;
    graph.edges = [];
    const makeStep = (title, idx, x, y, instructions) => {
      const id = newId();
      if (agents.length) {
        const ref = agents[idx % agents.length];
        return { id, name: title, agentId: ref.id, instructions, x, y };
      }
      return {
        id, name: title, scope: 'local', agentId: 'local:' + id, instructions, x, y,
        localAgent: { name: title, provider: 'codex', cli: defaultAgentCli(),
          description: instructions, execution: { task: instructions, inputs: [], outputs: [] } }
      };
    };
    if (kind === 'linear') {
      const n1 = makeStep('阶段一 · 调研分析', 0, 56, 120, '拆解核心问题，收集关键信息并列出要点。');
      const n2 = makeStep('阶段二 · 结论汇总', 1, 388, 120, '结合上游分析结果，提炼清晰结论与可执行下一步建议。');
      nodes.push(n1, n2);
      graph.edges.push({ from: n1.id, to: n2.id });
      if (!name.value.trim()) { name.value = '调研与总结工作流'; titleEl.textContent = name.value; }
      selected = n1.id;
    } else if (kind === 'parallel') {
      const n1 = makeStep('视角 A · 深度拆解', 0, 56, 52, '从方案可行性与技术细节角度进行分析。');
      const n2 = makeStep('视角 B · 风险评审', 1, 56, 200, '从潜在风险、边界条件与用户体验角度提出挑战。');
      const n3 = makeStep('最终汇总决策', 2, 404, 126, '综合两位专家的并行意见，输出平衡且可落地的最终方案。');
      nodes.push(n1, n2, n3);
      graph.edges.push({ from: n1.id, to: n3.id }, { from: n2.id, to: n3.id });
      if (!name.value.trim()) { name.value = '多视角并行评审工作流'; titleEl.textContent = name.value; }
      selected = n3.id;
    } else if (kind === 'single') {
      addAgent(localEnabled, null, { x: 80, y: 120 });
      return;
    }
    error.hidden = true;
    markDirty();
    renderGraph();
    fitView();
  }

  function move(item, tile, x, y) {
    item.x = Math.max(-32000, Math.min(32000, Math.round(x)));
    item.y = Math.max(-32000, Math.min(32000, Math.round(y)));
    markDirty(); tilePosition(tile, item); drawEdges(); drawMinimap();
  }
  function markDirty() { dirty = true; dirtyBadge.hidden = false; updateRunButton(); }
  name.addEventListener('input', () => {
    titleEl.textContent = name.value.trim() || '新建工作流';
    markDirty();
  });
  description.addEventListener('input', markDirty);
  category.addEventListener('change', markDirty);

  // A tool node takes its inputs from the tool's definition: the new edge starts bound to the first unused one.
  function toolBinding(link) {
    const execution = nodeAgent(nodes.find(item => item.id === link.to))?.execution;
    if (!execution?.toolId || !execution.inputs?.length) return;
    const used = new Set(graph.edges.filter(other => other !== link && other.to === link.to)
      .flatMap(other => (other.bindings ?? []).map(binding => binding.input)));
    const inputKey = execution.inputs.find(key => !used.has(key)) ?? execution.inputs[0];
    const upstream = nodeAgent(nodes.find(item => item.id === link.from))?.execution?.outputs ?? [];
    link.bindings = [{ output: upstream.includes(inputKey) ? inputKey : 'output', input: inputKey }];
  }
  function linkProblem(from, to, replacing) {
    if (wouldCycle(from, to, replacing)) return '请选择不会形成循环的节点。';
    if (graph.edges.some(e => e !== replacing && e.from === from && e.to === to)) return '两个节点已连接。';
    if (nodes.find(n => n.id === from)?.optional && !nodes.find(n => n.id === to)?.optional) return '必需节点不能依赖可选节点。';
    return '';
  }
  function connectNodes(from, to, replacing) {
    const problem = linkProblem(from, to, replacing);
    if (problem) {
      error.textContent = problem;
      error.hidden = false;
      return false;
    }
    if (replacing && replacing.from === from && replacing.to === to) {
      selectedEdge = changingEnd = null; renderGraph(); return true;
    }
    pushSnapshot();
    error.hidden = true;
    connectFrom = null;
    if (replacing) {
      Object.assign(replacing, {from, to});
      notify('连线已改接，原有字段和条件已保留。请核对后保存工作流。');
    } else {
      const link = { from, to };
      graph.edges.push(link);
      toolBinding(link);
    }
    delete nodes.find(n => n.id === to).awaitingConnection;
    selectedEdge = changingEnd = null;
    markDirty();
    renderGraph();
    return true;
  }
  function linkTo(item) {
    if (changingEnd && selectedEdge) return connectNodes(changingEnd === 'from' ? item.id : selectedEdge.from,
      changingEnd === 'to' ? item.id : selectedEdge.to, selectedEdge);
    if (!connectFrom) { openNode(item); return; }
    connectNodes(connectFrom, item.id);
  }
  function openNode(item, editing = false) {
    selectedEdge = null;
    selected = item.id;
    renderGraph();
    cards.querySelector('[data-graph-id="' + item.id + '"]')?.focus();
    openWorkflowNodeThread(savedNodes.has(item.id) ? workflow : null, item, () => nodeAgent(item),
      () => buildNodeEditor(item), editing, () => {
        const edges = graph.edges.filter(e => e.to === item.id);
        if (!edges.length) return null;
        return node('details', {class:'wf-dependencies', open:true}, node('summary', {}, '输入来源与运行条件'),
          ...edges.map(edge => {
            const parent = nodes.find(n => n.id === edge.from);
            const parts = (edge.bindings ?? [{output:'output'}]).map(b => (b.output === 'output' ? '完整结果' : b.output) + (b.input ? ' → ' + b.input : ''));
            for (const rule of edge.require ?? []) parts.push(rule.equals === undefined ? '要求 ' + rule.field + ' 有值' : '要求 ' + rule.field + ' = ' + rule.equals);
            return node('p',{}, node('strong',{},nodeName(parent)), ' · ' + (parts.join('，') || '等待此步完成'));
          }));
      });
  }

  // Left Visual Asset Palette (ZERO <select> elements inside .graph-workspace!)
  const paletteSearch = input('wf-palette-search', { type: 'search', class: 'wf-palette-search', 'aria-label': '搜索节点库', placeholder: '搜索节点、工具或 Agent…' });
  const paletteBody = node('div', { class: 'wf-palette-body' });
  const paletteCount = node('span', { class: 'wf-palette-count' }, '');
  function renderPalette() {
    const term = paletteSearch.value.trim().toLocaleLowerCase();
    const tools = localEnabled ? (studioData().tools ?? []) : [];
    const sections = [];
    paletteCount.textContent = nodes.length + '/20';

    if (localEnabled) {
      const specialItems = [];
      if (!term || '自定义局部 agent local'.includes(term)) {
        const localBtn = node('button', {
          type: 'button', class: 'wf-palette-item kind-local', draggable: true,
          title: '点击添加或拖到画布任意位置',
          onclick: () => addAgent(true),
          ondragstart: e => { e.dataTransfer?.setData('text/plain', 'local:new'); }
        },
        node('span', { class: 'wf-pal-badge kind-local', 'aria-hidden': 'true' }, '局'),
        node('span', { class: 'wf-pal-info' }, node('strong', {}, '自定义局部 Agent'), node('small', {}, '当前画布专属步骤')),
        node('span', { class: 'wf-pal-plus', 'aria-hidden': 'true' }, '+'));
        specialItems.push(localBtn);
      }
      for (const tool of tools) {
        if (term && !(tool.name + ' ' + (tool.description ?? '') + ' ' + (tool.id ?? '')).toLocaleLowerCase().includes(term)) continue;
        specialItems.push(node('button', {
          type: 'button', class: 'wf-palette-item kind-tool', draggable: true,
          title: (tool.description || tool.name) + '（可拖拽到画布）',
          onclick: () => addAgent(true, tool),
          ondragstart: e => { e.dataTransfer?.setData('text/plain', 'tool:' + tool.id); }
        },
        node('span', { class: 'wf-pal-badge kind-tool', 'aria-hidden': 'true' }, '工'),
        node('span', { class: 'wf-pal-info' }, node('strong', {}, tool.name), node('small', {}, tool.inputs?.length ? '输入: ' + tool.inputs.join(', ') : '插件工具')),
        node('span', { class: 'wf-pal-plus', 'aria-hidden': 'true' }, '+')));
      }
      if (specialItems.length) {
        sections.push(node('div', { class: 'wf-palette-group' },
          node('div', { class: 'wf-palette-group-title' }, '局部节点与插件工具'),
          ...specialItems));
      }
    }

    const matchedAgents = agents.filter(agent => !term
      || (agent.name + ' ' + (agent.description ?? '') + ' ' + (agent.model ?? '') + ' ' + (agent.cli ?? '')).toLocaleLowerCase().includes(term));
    sections.push(node('div', { class: 'wf-palette-group' },
      node('div', { class: 'wf-palette-group-title' }, '全局 Agent 库 (' + matchedAgents.length + ')'),
      ...(matchedAgents.length ? matchedAgents.map(agent => node('button', {
        type: 'button', class: 'wf-palette-item kind-global', draggable: true,
        title: (agent.description || agent.name) + '（点击添加或拖拽到画布）',
        onclick: () => addGlobalAgentNode(agent),
        ondragstart: e => { e.dataTransfer?.setData('text/plain', 'agent:' + agent.id); }
      },
      botAvatar(agent.cli === 'agy' ? 'agy' : agent.provider, 'wf-pal-avatar'),
      node('span', { class: 'wf-pal-info' },
        node('strong', {}, agent.name),
        node('small', {}, [eggCliLabel(agent.cli), agent.model].filter(Boolean).join(' · ') || '全局复用')),
      node('span', { class: 'wf-pal-plus', 'aria-hidden': 'true' }, '+')))
        : [text(agents.length ? '没有匹配的全局 Agent' : '暂无全局 Agent', 'muted wf-pal-empty')])));

    paletteBody.replaceChildren(...sections);
  }
  paletteSearch.addEventListener('input', renderPalette);

  // Right Canvas Outline
  const outlineList = node('div', { class: 'wf-outline-list' });
  function renderOutline() {
    if (!nodes.length) {
      outlineList.replaceChildren(text('画布上还没有节点。从左侧拖入或点击模板开始。', 'muted'));
      return;
    }
    const ordered = sequenceView ? [...nodes].sort((a,b) => pos(a).x-pos(b).x || pos(a).y-pos(b).y) : nodes;
    outlineList.replaceChildren(...ordered.map((item, idx) => {
      const stageInfo = nodeRunStates.get(item.id);
      const st = stageInfo?.stop && stageInfo.state === 'finished' ? 'stopped' : stageInfo?.state ?? '';
      const inCount = graph.edges.filter(e => e.to === item.id).length;
      const outCount = graph.edges.filter(e => e.from === item.id).length;
      return node('button', {
        type: 'button',
        class: 'wf-outline-item' + (item.id === selected ? ' is-selected' : ''),
        'data-kind': nodeKindOf(item),
        'data-run-state': st,
        onclick: () => {
          selected = item.id;
          if (typeof stage.getBoundingClientRect === 'function') {
            const rect = stage.getBoundingClientRect();
            vp.x = Math.round(rect.width / 2 - (pos(item).x + NODE_W / 2) * vp.zoom);
            vp.y = Math.round(rect.height / 2 - (pos(item).y + NODE_H / 2) * vp.zoom);
            applyViewport();
          }
          renderGraph();
        },
        ondblclick: () => openNode(item)
      },
      node('span', { class: 'wf-outline-dot kind-' + nodeKindOf(item), 'aria-hidden': 'true' }),
      node('span', { class: 'wf-outline-name' }, (idx + 1) + '. ' + nodeName(item)),
      node('span', { class: 'wf-outline-io' }, sequenceView ? (stageInfo?.state ? nodeOutcome(stageInfo) : '') : inCount + '→' + outCount));
    }));
  }

  function duplicateNode(item) {
    if (nodes.length >= 20) { notify('画布最多支持 20 个节点', true); return; }
    pushSnapshot();
    const copy = structuredClone(item);
    copy.id = newId();
    if (copy.scope === 'local') copy.agentId = 'local:' + copy.id;
    copy.name = copy.name ? copy.name + ' 副本' : '';
    copy.x = Math.min(3900, (item.x ?? 40) + 32);
    copy.y = Math.min(3900, (item.y ?? 40) + 32);
    nodes.push(copy);
    selected = copy.id;
    markDirty();
    renderGraph();
  }

  function renderEmptyOverlay() {
    emptyOverlay.hidden = nodes.length > 0;
    if (nodes.length > 0) return;
    emptyOverlay.replaceChildren(
      node('div', { class: 'wf-empty-card' },
        node('h3', {}, '3 秒开启你的多 Agent 工作流'),
        node('p', { class: 'muted' }, '从左侧节点库点击或拖拽到画布，或一键套用经典编排模板：'),
        node('div', { class: 'wf-template-grid' },
          node('button', { type: 'button', class: 'wf-template-btn', onclick: () => applyTemplate('linear') },
            node('strong', {}, '串行接力 · 调研 → 总结'), node('span', {}, '两阶段流水线，适合资料分析后提炼结论')),
          node('button', { type: 'button', class: 'wf-template-btn', onclick: () => applyTemplate('parallel') },
            node('strong', {}, '并行评审 · 多视角 → 汇合'), node('span', {}, '双分支并行拆解，再交由汇总节点统一决策')),
          node('button', { type: 'button', class: 'wf-template-btn', onclick: () => { workflowDialog.close(); openEggBot(); } },
            node('strong', {}, 'Egg Bot 一句话生成'), node('span', {}, '用自然语言描述目标，AI 自动搭建整张流程')),
          node('button', { type: 'button', class: 'wf-template-btn', onclick: () => applyTemplate('single') },
            node('strong', {}, localEnabled ? '空白局部节点起步' : '添加首个 Agent 节点'), node('span', {}, '自由定制提示词与字段连线')))));
  }

  function renderGraph() {
    form.classList.toggle('is-sequence', sequenceView);
    NODE_W = sequenceView ? 184 : 240;
    const extra = new Set(supplementalEdges());
    positions = sequenceView && graph.layout !== 'manual' ? sequencePositions(nodes, graph.edges.filter(e => !extra.has(e))) : new Map();
    arrangeBtn.hidden = graph.layout !== 'manual';
    layoutBtn.textContent = sequenceView ? '自由布局' : '顺序视图';
    layoutBtn.title = sequenceView ? '展开节点和节点库，两种视图都能拖动卡片' : '使用紧凑卡片查看工作流';
    nodeMetaBadge.textContent = (sequenceView ? '顺序视图 · ' : '自由布局 · ') + nodes.length + ' 节点 · ' + (graph.edges.length - extra.size) + ' 主线' + (extra.size ? ' · ' + extra.size + ' 跨步引用' : '');
    addNode.disabled = nodes.length >= 20;
    statusElements.clear();
    durationElements.clear();
    nodeTilesMap.clear();
    cards.replaceChildren(...nodes.map(item => {
      const refAgent = nodeAgent(item);
      const kind = nodeKindOf(item);
      const cliLabel = { agy: 'AGY', dsh: 'DSH', codex: 'Codex', codebuddy: 'CodeBuddy', claude: 'Claude', zcode: 'ZCode' }[refAgent?.cli] ?? '';
      const subMeta = item.useModelOrder && !refAgent?.execution?.toolId ? '按模型排序' : [cliLabel, refAgent?.model].filter(Boolean).join(' · ');
      const previewText = item.instructions || refAgent?.execution?.task || refAgent?.description || '';
      const runState = nodeRunStates.get(item.id)?.state ?? '';
      const tile = node('article', {
        class: 'graph-node wf-node' + (item.id === selected ? ' is-selected' : '') + (item.id === connectFrom ? ' is-link-source' : ''),
        'data-node-kind': kind,
        'data-run-state': runState,
        onpointerdown: event => {
          if (event.button !== 0 || changingEnd || connectFrom) return;
          if (event.target?.closest?.('.wf-port, .wf-quick-add, .wf-node-del, .wf-node-dup')) return;
          event?.stopPropagation?.();
          closeQuickMenu();
          dragNode = {
            id: event.pointerId,
            item,
            tile,
            startX: event.clientX,
            startY: event.clientY,
            origX: pos(item).x,
            origY: pos(item).y,
            active: false,
            snap: snapshotGraph()
          };
        },
        onfocusin: () => { selected = item.id; for (const other of cards.children) other.classList.toggle('is-selected', other === tile); },
        onkeydown: event => {
          if (event.key === 'Delete' && event.target.tagName !== 'INPUT') { event.preventDefault(); deleteNode(item); }
        }
      });
      nodeTilesMap.set(item.id, tile);
      const handle = node('button', { type: 'button', class: 'graph-handle', hidden:sequenceView, 'aria-label': '移动 ' + nodeName(item),
        title: '拖动卡片任意位置移动，或用方向键微调', onkeydown: event => {
          const delta = { ArrowUp: [0, -20], ArrowDown: [0, 20], ArrowLeft: [-20, 0], ArrowRight: [20, 0] }[event.key];
          if (delta) { event.preventDefault(); pushSnapshot(); keepPositions(); move(item, tile, item.x + delta[0], item.y + delta[1]); }
        } }, '⋮⋮');
      const status = node('small', { class: 'graph-node-status', hidden: true });
      const duration = node('small', { class: 'graph-node-duration', hidden: true });
      statusElements.set(item.id, status);
      durationElements.set(item.id, duration);
      showNodeStatus(item.id);
      const avatarEl = kind === 'tool'
        ? node('span', { class: 'wf-node-avatar kind-tool', 'aria-hidden': 'true' }, '⚙')
        : kind === 'local'
          ? node('span', { class: 'wf-node-avatar kind-local', 'aria-hidden': 'true' }, '局')
          : botAvatar(refAgent?.cli === 'agy' ? 'agy' : refAgent?.provider, 'wf-node-avatar');
      const beginPortDrag = (event, end) => {
        if (event.button !== 0 || changingEnd) return;
        const edge = selectedEdge?.[end] === item.id ? selectedEdge : null;
        if (!edge && end === 'to') return;
        event.stopPropagation?.(); closeQuickMenu();
        pendingConn = {id:event.pointerId, edge, end:edge ? end : 'to',
          anchor:edge ? edge[end === 'from' ? 'to' : 'from'] : item.id,
          startX:event.clientX, startY:event.clientY, dragged:false};
      };
      const portOut = node('button', {
        type: 'button', class: 'graph-port graph-port-out wf-port wf-port-out', 'data-graph-from': item.id,
        'aria-label': '从 ' + nodeName(item) + ' 连线', title: '拖出连线，或点击后选择目标节点',
        onpointerdown: event => beginPortDrag(event, 'from'),
        onclick: event => {
          event?.stopPropagation?.();
          if (suppressPortClick) { suppressPortClick = false; return; }
          if (changingEnd && selectedEdge) { linkTo(item); return; }
          selectedEdge = null;
          connectFrom = connectFrom === item.id ? null : item.id; error.hidden = true; renderGraph();
          cards.querySelector('[data-graph-from="' + item.id + '"]')?.focus();
        }
      });
      const quickAppend = node('button', {
        type: 'button', class: 'wf-quick-add', title: '在右侧快速追加并连接下一个节点',
        'aria-label': '在 ' + nodeName(item) + ' 后追加节点',
        onclick: event => {
          event?.stopPropagation?.();
          openQuickMenu(pos(item).x + NODE_W + 76, pos(item).y, item.id);
        }
      }, '+');
      const dupBtn = node('button', {
        type: 'button', class: 'wf-node-dup', title: '复制此节点',
        'aria-label': '复制节点 ' + nodeName(item),
        onclick: event => { event?.stopPropagation?.(); duplicateNode(item); }
      }, '⧉');
      tile.append(
        node('button', { type: 'button', class: 'graph-node-name', 'data-graph-id': item.id,
          'aria-pressed': String(item.id === selected), 'aria-haspopup': connectFrom ? undefined : 'dialog',
          onclick: () => { if (suppressCardClick) { suppressCardClick = false; return; } linkTo(item); }
        },
        node('div', { class: 'wf-node-head' },
          avatarEl,
          node('div', { class: 'wf-node-titles' },
            node('span', { class: 'graph-node-label' }, nodeName(item)),
            localEnabled && node('small', { class: 'graph-node-scope' },
              item.awaitingConnection ? '上游已断开 · 待连线' : refAgent?.execution?.toolId === 'workbench.copy-review' && !graph.edges.some(e => e.from === item.id)
                ? '检查结果未连接下游' : scopeLabel(item)))),
        subMeta && node('small', { class: 'graph-node-cli' }, subMeta),
        previewText && node('p', { class: 'wf-node-preview' }, previewText),
        node('div', { class: 'wf-node-foot' }, status, duration)),
        handle,
        dupBtn,
        node('button', { type: 'button', class: 'graph-port graph-port-in wf-port wf-port-in', 'data-graph-to': item.id,
          'aria-label': '连接到 ' + nodeName(item), title: '作为连线终点', onpointerdown: event => beginPortDrag(event, 'to'),
          onclick: () => { if (!suppressPortClick) linkTo(item); } }),
        portOut,
        quickAppend,
        node('button', { type: 'button', class: 'graph-node-remove wf-node-del', 'aria-label': '删除节点 ' + nodeName(item),
          title: '删除节点（选中后也可按 Delete）', onclick: event => { event?.stopPropagation?.(); deleteNode(item); } }, '×'));
      tilePosition(tile, item);
      return tile;
    }));
    drawEdges();
    drawMinimap();
    renderPalette();
    renderOutline();
    renderEmptyOverlay();
  }

  // Infinite Canvas Pan, Whole-Card Node Drag, Zoom, Magnetic Wire Drag & Palette Drag-and-Drop
  stage.addEventListener?.('pointerdown', event => {
    if (event.button !== 0) return;
    if (event.target === stage || event.target === plane || event.target === edgeSvg) {
      closeQuickMenu();
      if (selectedEdge) { selectedEdge = null; drawEdges(); }
      dragPan = { id: event.pointerId, startX: event.clientX, startY: event.clientY, origX: vp.x, origY: vp.y };
      stage.classList?.toggle?.('is-panning', true);
      stage.setPointerCapture?.(event.pointerId);
    }
  });
  stage.addEventListener?.('pointermove', event => {
    if (dragNode && dragNode.id === event.pointerId) {
      const dx = (event.clientX - dragNode.startX) / vp.zoom;
      const dy = (event.clientY - dragNode.startY) / vp.zoom;
      if (!dragNode.active && Math.hypot(event.clientX - dragNode.startX, event.clientY - dragNode.startY) > 4) {
        dragNode.active = true;
        keepPositions();
        stage.setPointerCapture?.(event.pointerId);
        undoStack.push(dragNode.snap);
        if (undoStack.length > 40) undoStack.shift();
        redoStack.length = 0;
        updateUndoButtons();
        dragNode.tile.classList?.toggle?.('is-dragging', true);
        stage.classList?.toggle?.('is-node-dragging', true);
      }
      if (dragNode.active) {
        const snapPos = v => event.shiftKey ? Math.round(v / 8) * 8 : v;
        move(dragNode.item, dragNode.tile, snapPos(dragNode.origX + dx), snapPos(dragNode.origY + dy));
      }
      return;
    }
    if (dragPan && dragPan.id === event.pointerId) {
      vp.x = dragPan.origX + (event.clientX - dragPan.startX);
      vp.y = dragPan.origY + (event.clientY - dragPan.startY);
      applyViewport();
      return;
    }
    if (pendingConn && pendingConn.id === event.pointerId) {
      if (!pendingConn.dragged && Math.hypot(event.clientX - pendingConn.startX, event.clientY - pendingConn.startY) > 5) {
        pendingConn.dragged = true;
        stage.setPointerCapture?.(event.pointerId);
        const w = clientToWorld(event.clientX, event.clientY);
        connecting = { anchor: pendingConn.anchor, end: pendingConn.end, edge: pendingConn.edge, x:w.x, y:w.y, targetId:null };
        stage.classList?.toggle?.('is-connecting', true);
      }
      if (connecting) {
        const w = clientToWorld(event.clientX, event.clientY);
        updateMagneticTarget(w.x, w.y);
        drawEdges();
      }
    }
  });
  const finishStagePointer = event => {
    if (dragNode && dragNode.id === event.pointerId) {
      const wasActive = dragNode.active;
      const draggedTile = dragNode.tile;
      dragNode = null;
      if (wasActive) {
        suppressCardClick = true;
        setTimeout(() => { suppressCardClick = false; }, 0);
        draggedTile.classList?.toggle?.('is-dragging', false);
        stage.classList?.toggle?.('is-node-dragging', false);
      }
    }
    if (dragPan && dragPan.id === event.pointerId) {
      dragPan = null;
      stage.classList?.toggle?.('is-panning', false);
    }
    if (pendingConn && pendingConn.id === event.pointerId) {
      const wasDragged = pendingConn.dragged;
      pendingConn = null;
      if (wasDragged && connecting) {
        suppressPortClick = true;
        setTimeout(() => { suppressPortClick = false; }, 0);
        const conn = connecting;
        if (event.type !== 'pointercancel') {
          const w = clientToWorld(event.clientX,event.clientY);
          updateMagneticTarget(w.x,w.y);
        }
        connecting = null;
        stage.classList?.toggle?.('is-connecting', false);
        for (const tile of nodeTilesMap.values()) {
          const p = tile.querySelector?.(conn.end === 'from' ? '.wf-port-out' : '.wf-port-in');
          p?.classList?.toggle?.('is-valid-target', false);
          p?.classList?.toggle?.('is-invalid-target', false);
        }
        if (event.type === 'pointercancel') { drawEdges(); return; }
        if (conn.targetId) {
          const reverse = conn.end === 'from';
          if (!connectNodes(reverse ? conn.targetId : conn.anchor, reverse ? conn.anchor : conn.targetId, conn.edge)) drawEdges();
        } else {
          const src = nodes.find(n => n.id === conn.anchor);
          const dist = src ? Math.hypot(conn.x - (pos(src).x + NODE_W), conn.y - (pos(src).y + PORT_Y)) : 0;
          drawEdges();
          if (!conn.edge && dist > 36) openQuickMenu(Math.max(16, conn.x), Math.max(16, conn.y - PORT_Y), conn.anchor);
        }
      }
    }
  };
  stage.addEventListener?.('pointerup', finishStagePointer);
  stage.addEventListener?.('pointercancel', finishStagePointer);
  stage.addEventListener?.('wheel', event => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.08 : 0.92;
    setZoom(vp.zoom * factor, event.clientX, event.clientY);
  }, { passive: false });
  stage.addEventListener?.('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  stage.addEventListener?.('drop', event => {
    event.preventDefault();
    const payload = event.dataTransfer?.getData('text/plain') || '';
    if (!payload) return;
    const world = clientToWorld(event.clientX, event.clientY);
    const pos = { x: Math.max(16, Math.round(world.x - NODE_W / 2)), y: Math.max(16, Math.round(world.y - NODE_H / 2)) };
    if (payload === 'local:new') addAgent(true, null, pos);
    else if (payload.startsWith('tool:')) {
      const tool = toolOf(payload.slice(5));
      if (tool) addAgent(true, tool, pos);
    } else if (payload.startsWith('agent:')) {
      const agent = byId.get(payload.slice(6));
      if (agent) addGlobalAgentNode(agent, pos);
    }
  });

  // Removes the node with its edges (and their field bindings); the change is saved with 保存工作流, whose checks report any problem.
  function deleteNode(item) {
    const index = nodes.indexOf(item);
    if (index < 0) return;
    pushSnapshot();
    const label = nodeName(item);
    keepPositions();
    const lostRefs = cutConnections(edge => edge.from === item.id || edge.to === item.id);
    nodes.splice(index, 1); shareNodes.delete(item.id);
    if (connectFrom === item.id) connectFrom = null;
    if (dialog.open) dialog.close();
    selected = nodes[0]?.id; error.hidden = true; markDirty(); renderGraph();
    notify('已删除「' + label + '」及其连线' + (lostRefs ? '，同时断开 ' + lostRefs + ' 条跨过该步骤的引用' : '') + '。点「保存工作流」后生效，可撤销。');
  }
  function buildNodeEditor(item) {
    const inspector = node('section', { class: 'graph-inspector stack', 'aria-label': '节点设置' });
    const saveNode = button('保存到工作流', () => saveGraph(item.id), 'primary');
    function updateFields() {
      inspector.replaceChildren(...nodeFields(item, updateFields).filter(Boolean));
    }
    updateFields();
    return [inspector, node('div', { class: 'actions' }, saveNode, button('删除节点', () => deleteNode(item), 'danger'))];
  }
  function nodeFields(item, updateFields) {
    function updateLabel() {
      const label = cards.querySelector('[data-graph-id="' + item.id + '"]')?.querySelector('.graph-node-label');
      if (label) label.textContent = nodeName(item);
      $('#dialog-title').textContent = nodeName(item);
      renderOutline();
    }
    const nickname = input('node-name', { maxlength: 100, placeholder: nodeAgent(item)?.name ?? '' });
    nickname.value = item.name;
    nickname.addEventListener('input', () => {
      item.name = nickname.value.trim();
      markDirty();
      updateLabel();
    });
    const instructions = node('textarea', { name: 'node-instructions', rows: 3, maxlength: 500 });
    instructions.value = item.instructions ?? '';
    instructions.addEventListener('input', () => {
      item.instructions = instructions.value.trim();
      markDirty();
      const preview = cards.querySelector('[data-graph-id="' + item.id + '"]')?.querySelector('.wf-node-preview');
      if (preview) preview.textContent = item.instructions || nodeAgent(item)?.description || '';
    });
    const executor = select([['', '选择全局 Agent'], ...agents.map(agent => [agent.id, agent.name])], item.agentId,
      { 'aria-label': '节点引用的 Agent' });
    executor.addEventListener('change', () => { item.agentId = executor.value; markDirty(); updateLabel(); updateFields(); });
    const incoming = graph.edges.filter(edge => edge.to === item.id);
    const local = item.scope === 'local';
    const followOrder = input('node-model-order', { type: 'checkbox' });
    followOrder.checked = item.useModelOrder === true;
    followOrder.addEventListener('change', () => { item.useModelOrder = followOrder.checked; markDirty(); renderGraph(); });
    const orderField = node('label', { class: 'graph-share' }, followOrder, '跟随 CLI 设置的模型优先顺序');
    orderField.hidden = !studioData().modelOrder || Boolean(nodeAgent(item)?.execution?.toolId);
    const definitionFields = local ? agentSettingsFields(item.localAgent, definition => {
      item.localAgent = definition;
      orderField.hidden = !studioData().modelOrder || Boolean(definition.execution?.toolId);
      markDirty(); updateLabel();
    }).fields : [field('引用全局 Agent', executor)];
    const share = local && node('input', { type: 'checkbox', name: 'share-agent' });
    if (share) {
      share.checked = shareNodes.has(item.id);
      share.addEventListener('change', () => { if (share.checked) shareNodes.add(item.id); else shareNodes.delete(item.id); markDirty(); });
    }
    const optional = input('node-optional', { type: 'checkbox' });
    optional.checked = item.optional === true;
    optional.addEventListener('change', () => { item.optional = optional.checked; markDirty(); });
    const research = input('node-research-draft', {type:'checkbox'});
    research.checked = !!item.researchDraft;
    research.addEventListener('change', () => { item.researchDraft=research.checked; markDirty(); });
    return [...definitionFields, orderField, share && node('label', { class: 'graph-share' }, share, '保存为全局 Agent，供其他工作流引用'),
      item.awaitingConnection && linkButton('上游已断开。将此节点设为独立起点', () => {
        pushSnapshot(); delete item.awaitingConnection; markDirty(); renderGraph(); updateFields();
      }),
      (!local || item.name) && field('节点名称', nickname), foldField('节点任务', instructions),
      local && (!nodeAgent(item)?.execution?.toolId || item.researchDraft) && node('label',{class:'graph-share'},research,'读取 X 历史，合并研究与写稿'),
      node('label', { class: 'graph-share' }, optional, '可选步骤。失败时继续其他分支'),
      incoming.length > 0 && node('h4', {}, '上游输入'), ...incoming.map((edge, index) => {
        const parent = nodes.find(other => other.id === edge.from);
        const remove = linkButton('移除连线', () => { pushSnapshot(); keepPositions(); cutConnections(link => link === edge); markDirty(); renderGraph(); updateFields(); });
        const header = flex(node('strong', {}, nodeName(parent)), remove);
        if (!studioData().agentNodeExecution) return header;
        const required = nodeAgent(item)?.execution?.inputs ?? [];
        const bindings = edge.bindings ?? [{ output: 'output', input: required.length === 1 && incoming.length === 1 ? required[0] : 'input' + (index + 1) }];
        const change = () => { edge.bindings = bindings; markDirty(); drawEdges(); };
        const available = nodeAgent(parent)?.execution?.outputs ?? [];
        return node('div', { class: 'stack graph-binding' }, header, ...bindings.map((binding, at) => {
          const names = [...new Set(['output', ...available, binding.output])];
          const source = select(names.map(key => [key, key === 'output' ? '完整产物' : key]), binding.output);
          const specs = toolOf(nodeAgent(item)?.execution?.toolId)?.inputSpecs;
          const target = specs ? select([...new Set([...specs.map(spec => spec.name), binding.input])].map(key =>
            [key, key + (specs.find(spec => spec.name === key)?.required ? '（必填）' : '')]), binding.input, { 'aria-label': '本节点输入名' })
            : node('input', { maxlength: 40, 'aria-label': '本节点输入名' });
          if (!specs) target.value = binding.input;
          target.addEventListener(specs ? 'change' : 'input', () => { binding.input = target.value.trim(); change(); });
          source.addEventListener('change', () => { binding.output = source.value; change(); });
          return node('div', { class: 'graph-binding-fields' }, field('上游输出', source), field('本节点输入', target),
            linkButton('移除字段', () => { bindings.splice(at, 1); change(); updateFields(); }));
        }), linkButton('添加字段', () => {
          const used = new Set(bindings.map(binding => binding.input));
          bindings.push({ output: 'output', input: required.find(key => !used.has(key)) || '' });
          change(); updateFields();
        }));
      })];
  }
  const configuration = node('details', { class: 'graph-config', open: showSettings }, node('summary', {}, '编辑工作流'),
    node('div', { class: 'stack' }, workflow && studioPinControl('workflow', workflow),
      field('工作流名称', name), field('说明', description), field('分类', category)));
  const statusElements = new Map(), durationElements = new Map(), nodeRunStates = new Map();
  const runStatus = node('span', { id: 'graph-run-status', class: 'muted', role: 'status' });
  const reasons = node('div', { class: 'run-reasons' });
  const activeStates = new Set(['running', 'queued', 'claimed']);
  let selectedRun, retryId, activeRun = false, submitting = false, runTimer, refreshSequence = 0;
  const visible = () => workflowDialog.open && $('#graph-run-status') === runStatus;
  const runButton = node('button', { type: 'button', class: 'button wf-run-btn', id: 'graph-run', onclick: async () => {
    if (runButton.disabled) return;
    const id = retryId ?? newId();
    submitting = true; updateRunButton();
    reasons.replaceChildren();
    runStatus.textContent = '正在启动…';
    try {
      const receipt = await api('/api/studio/workflow-run', { botId: workflow.id, id, revision: workflow.updated_at });
      if (!visible()) return;
      retryId = null; selectedRun = receipt.id + '/bot'; activeRun = activeStates.has(receipt.state);
      runStatus.textContent = '手动运行 · ' + workflowRunLabel(receipt.state);
      await refreshRun();
    } catch (cause) {
      if (!visible()) return;
      if (cause instanceof TypeError || cause instanceof SyntaxError) {
        retryId = id; runStatus.textContent = '启动回执未确认，正在核对原轮次';
        await refreshRun();
      } else { retryId = null; runStatus.textContent = cause.message; }
    } finally { submitting = false; updateRunButton(); }
  } }, '运行');
  function updateRunButton() {
    const available = studioData().canRunWorkflows;
    runButton.disabled = !!workflow?.paused || !available || !workflow?.graph?.nodes.length || dirty || activeRun || submitting;
    runButton.title = workflow?.paused ? '任务已暂停，可在工作室卡片恢复' : !available ? '工作流运行后端尚未加载' : dirty || !workflow?.graph?.nodes.length ? '请先保存已配置的节点' : '';
    runButton.textContent = workflow?.paused ? '任务已暂停' : !workflow?.graph?.nodes.length ? '无节点' : dirty ? '先保存' : '运行';
  }
  function showNodeStatus(id) {
    const element = statusElements.get(id), duration = durationElements.get(id), stageInfo = nodeRunStates.get(id);
    const state = stageInfo?.state ?? (typeof stageInfo === 'string' ? stageInfo : undefined);
    const tile = nodeTilesMap.get(id);
    if (tile) tile.setAttribute('data-run-state', state ?? '');
    if (element) {
      element.hidden = !state;
      element.textContent = state ? nodeOutcome(typeof stageInfo === 'string' ? {state} : stageInfo) : '';
      if (tile && stageInfo?.stop && state === 'finished') tile.setAttribute('data-run-state', 'stopped');
      element.title = stageInfo?.stop || state === 'skipped' ? String(stageInfo?.output || '').split('\n')[0] : '';
      element.setAttribute('data-state', stageInfo?.stop && state === 'finished' ? 'stopped' : state ?? '');
    }
    if (duration) {
      const label = stepDurationLabel(typeof stageInfo === 'string' ? { state: stageInfo } : stageInfo);
      duration.hidden = !label;
      duration.textContent = label;
    }
  }
  async function refreshRun() {
    clearTimeout(runTimer);
    if (!workflow || !visible()) return;
    const sequence = ++refreshSequence;
    const current = () => visible() && sequence === refreshSequence;
    if (canvasAccount) void api('/api/cli/zcode/account').then(account => { if (current()) reflectZcode(account); }).catch(()=>{});
    try {
      const { runs } = await api('/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id }));
      if (!current()) return;
      const recovered = retryId && runs.find(entry => entry.id === retryId + '/bot');
      if (recovered) { selectedRun = recovered.id; retryId = null; }
      const latest = selectedRun ? runs.find(entry => entry.id === selectedRun) : runs[0];
      activeRun = runs.some(entry => entry.id.endsWith('/bot') && activeStates.has(entry.state)); updateRunButton();
      if (retryId) return;
      if (latest) {
        const { nodes: stages, run: detail } = await api('/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id, run: latest.id }));
        if (!current()) return;
        const snapshot = detail ?? latest;
        const total = runDurationLabel(snapshot, stages);
        const stopped = ['finished', 'nothing'].includes(snapshot.state) && stages.find(stopSummary);
        runStatus.title = stopped ? String(stopped.output || '').split('\n')[0] : '';
        runStatus.textContent = [snapshot.label, workflowRunLabel(snapshot.state), stopped && stopSummary(stopped), total].filter(Boolean).join(' · ');
        showRunReasons(reasons, stages);
        nodeRunStates.clear(); stages.forEach(st => nodeRunStates.set(st.id, st));
        statusElements.forEach((_, id) => showNodeStatus(id));
        drawEdges();
        renderOutline();
      } else if (!selectedRun) runStatus.textContent = studioData().canRunWorkflows ? '' : '运行功能等待服务更新';
    } catch (cause) { if (current()) runStatus.textContent = cause.message; }
    finally { if (current()) runTimer = setTimeout(refreshRun, activeRun || retryId ? 1800 : 8000); }
  }
  function freeSlot() {
    for (let index = 0; ; index++) {
      const x = 44 + (index % 3) * 300, y = 44 + Math.floor(index / 3) * 144;
      if (!nodes.some(item => Math.abs(item.x - x) < 230 && Math.abs(item.y - y) < 100)) return { x, y };
    }
  }
  function addGlobalAgentNode(agent, pos, fromId) {
    if (nodes.length >= 20) return;
    pushSnapshot();
    const id = newId();
    const item = { id, name: '', agentId: agent.id, ...(pos ?? freeSlot()) };
    nodes.push(item);
    if (fromId) {
      const link = { from: fromId, to: id };
      graph.edges.push(link);
      toolBinding(link);
    }
    selected = id;
    markDirty();
    renderGraph();
    cards.querySelector('[data-graph-id="' + id + '"]')?.focus();
    return item;
  }
  // tool: a registered tool (plugin); its node is a local Agent whose preset runs that tool, inputs and outputs from the tool.
  function addAgent(local, tool, pos, fromId) {
    if (nodes.length >= 20) return;
    pushSnapshot();
    const id = newId();
    const item = { id, name: '', agentId: '', ...(pos ?? freeSlot()) };
    if (local) Object.assign(item, { scope: 'local', agentId: 'local:' + id,
      localAgent: tool
        ? { name: tool.name.slice(0, 100), provider: 'codex', cli: 'codex', description: String(tool.description ?? '').slice(0, 600),
          execution: { task: '', inputs: [...tool.inputs], outputs: [...tool.outputs], toolId: tool.id } }
        : { name: '', provider: 'codex', cli: defaultAgentCli(),
          description: '', execution: { task: '', inputs: [], outputs: [] } } });
    if (dialog.open) dialog.close();
    nodes.push(item);
    if (fromId) {
      const link = { from: fromId, to: id };
      graph.edges.push(link);
      toolBinding(link);
    }
    markDirty();
    if (!tool) { openNode(item, true); return item; }
    selected = id; renderGraph();
    cards.querySelector('[data-graph-id="' + id + '"]')?.focus();
    return item;
  }
  const addNode = button('添加节点', () => {
    const tools = localEnabled ? studioData().tools ?? [] : [];
    openDialog('添加节点', node('div', { class: 'stack' }, node('div', { class: 'actions' },
      localEnabled && button('自定义局部 Agent', () => addAgent(true), 'primary'),
      button(localEnabled ? '引用全局 Agent' : 'Agent', () => addAgent(false), localEnabled ? 'secondary' : 'primary')),
    tools.length > 0 && node('h4', {}, '工具（插件提供）'),
    tools.length > 0 && node('div', { class: 'actions' }, tools.map(tool => node('button', { type: 'button', class: 'button secondary',
      title: tool.description ?? '', onclick: () => addAgent(true, tool) }, tool.name))),
    tools.length > 0 && text('工具节点的输入项由工具定义，连线后在节点设置里选择上游的哪个输出对应哪个输入。')));
  }, 'secondary');
  const paletteDock = node('aside', { class: 'wf-palette', 'aria-label': '节点库' },
    node('div', { class: 'wf-palette-head' }, node('strong', {}, '节点库'), paletteCount),
    paletteSearch,
    paletteBody,
    node('div', { class: 'wf-palette-foot' },
      addNode,
      linkButton('+ 新建全局 Agent', () => { workflowDialog.close(); editStudioAgent(); })));

  const save = node('button', { type: 'submit', class: 'button ' + (workflow ? 'primary' : 'primary') }, '保存工作流');
  async function saveGraph(nodeId) {
    if (save.disabled) return;
    const nodeEditor = nodeId && $('#bot-view-edit');
    const dialogContent = nodeEditor && $('#dialog-content');
    const nodeVisible = () => nodeEditor && dialog.open && $('#bot-view-edit') === nodeEditor;
    save.disabled = true; form.inert = true; error.hidden = true;
    if (dialogContent) { dialogContent.inert = true; showDialogError(''); }
    try {
      if (!name.value.trim()) throw Error('请先在画布的「编辑工作流」中填写工作流名称。');
      if (nodes.some(item => item.scope === 'local' && !item.localAgent.name.trim())) throw Error('请填写每个局部 Agent 的名称');
      if (nodes.some(item => !item.agentId)) throw Error('请为全局引用节点选择 Agent');
      const savedWorkflow = await api('/api/studio/workflows', { name: name.value.trim(), description: description.value.trim(), category: category.value, graph, edgeMode:'replace',
        ...(shareNodes.size && { shareNodes: [...shareNodes] }),
        ...(workflow ? { id: workflow.id, revision: workflow.updated_at } : {}) });
      if (!workflow) revealStudioCreation('workflow');
      let message = '工作流已保存';
      try { await load(); }
      catch {
        const studio = studioData();
        studio.workflows = [...studio.workflows.filter(flow => flow.id !== savedWorkflow.id), savedWorkflow];
        for (const agent of savedWorkflow.agentNodes) {
          if (agent.scope !== 'local' && !studio.agents.some(known => known.id === agent.id)) studio.agents.push(agent);
        }
        message = '工作流已保存，工作室列表待刷新';
      }
      render();
      if (workflowDialog.open && workflowContent.querySelector('.graph-form') === form) {
        if (nodeId) openWorkflowGraph(savedWorkflow, configuration.open, nodeVisible() ? nodeId : undefined);
        else workflowDialog.close();
      }
      notify([message, ...(savedWorkflow.warnings ?? [])].join('。'));
    } catch (cause) {
      if (nodeVisible()) showDialogError(cause.message);
      else { error.textContent = cause.message; error.hidden = false; }
    } finally {
      save.disabled = false; form.inert = false;
      if (dialogContent) dialogContent.inert = false;
    }
  }
  let armedClose = false, closeTimer;
  const closeGraphBtn = node('button', {
    type: 'button', class: 'button secondary',
    onclick: () => {
      if (dirty && !armedClose) {
        armedClose = true;
        closeGraphBtn.textContent = '未保存 · 再次点击关闭';
        closeGraphBtn.classList?.toggle?.('wf-close-confirm', true);
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => {
          armedClose = false;
          closeGraphBtn.textContent = '关闭';
          closeGraphBtn.classList?.toggle?.('wf-close-confirm', false);
        }, 3500);
        return;
      }
      clearTimeout(closeTimer);
      clearTimeout(runTimer);
      workflowDialog.close();
    }
  }, '关闭');

  const layoutBtn = node('button', { type:'button', class:'wf-dock-btn', onclick:toggleLayout,
    title:'切换按顺序阅读和原有自由布局' }, '顺序视图');
  const arrangeBtn = node('button', {type:'button', class:'wf-dock-btn', onclick:() => {
    pushSnapshot(); delete graph.layout; sequenceView = true; markDirty(); renderGraph(); frameSequence();
  }}, '自动排列');
  const dock = node('div', { class: 'wf-dock', 'aria-label': '画布控制栏' },
    node('button', { type: 'button', class: 'wf-dock-btn', title: '缩小画布', onclick: () => setZoom(vp.zoom - 0.15) }, '−'),
    node('button', { type: 'button', class: 'wf-dock-btn', title: '重置 100%', onclick: () => setZoom(1) }, zoomLabel),
    node('button', { type: 'button', class: 'wf-dock-btn', title: '放大画布', onclick: () => setZoom(vp.zoom + 0.15) }, '+'),
    node('span', { class: 'wf-dock-sep', 'aria-hidden': 'true' }),
    node('button', { type: 'button', class: 'wf-dock-btn', title: '缩放以查看整个工作流', onclick: fitView }, '全览'),
    layoutBtn, arrangeBtn,
    node('span', { class: 'wf-dock-sep', 'aria-hidden': 'true' }),
    undoBtn, redoBtn, dataEdgesBtn, minimapBtn);

  const onGraphKeydown = event => {
    if (!workflowDialog.open || !model.editingGraph || dialog.open) return;
    const tag = event.target?.tagName?.toLowerCase?.();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if ((event.ctrlKey || event.metaKey) && event.key?.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
    } else if (event.key === 'Escape' && quickMenuOpen) {
      event.preventDefault();
      closeQuickMenu();
    } else if (event.key === 'Escape' && (selectedEdge || connectFrom)) {
      event.preventDefault();
      selectedEdge = changingEnd = connectFrom = null;
      drawEdges();
    }
  };
  document.addEventListener?.('keydown', onGraphKeydown);
  window.addEventListener?.('pointerup', finishStagePointer);
  const cleanupGraph = () => {
    clearTimeout(closeTimer);
    clearTimeout(runTimer);
    document.removeEventListener?.('keydown', onGraphKeydown);
    window.removeEventListener?.('pointerup', finishStagePointer);
    workflowDialog.removeEventListener?.('close', cleanupGraph);
  };
  workflowDialog.addEventListener?.('close', cleanupGraph);

  const form = node('form', { class: 'graph-form wf-studio-form', onsubmit: event => { event.preventDefault(); return saveGraph(); } },
    node('div', { class: 'workflow-top wf-topbar' },
      node('div', { class: 'workflow-name' },
        node('span', { class: 'studio-card-icon workflow-icon wf-top-icon', 'aria-hidden': 'true' }),
        titleEl,
        nodeMetaBadge,
        canvasAccount,
        dirtyBadge),
      workflow && runStatus,
      node('div', { class: 'workflow-actions' }, workflow && button('运行记录', () => openWorkflowRunLog(workflow)),
        workflow && model.desk.autoloop && button('定时规则', () => botRulesDialog('workflow', workflow)),
        save, closeGraphBtn), workflow && reasons),
    error, node('div', { class: 'graph-editor wf-studio-body' },
      node('section', { class: 'graph-workspace wf-workspace', 'aria-label': '工作流编排画布' },
        paletteDock,
        node('div', { class: 'wf-canvas-wrap' }, stage, dock)),
      node('aside', { class: 'graph-settings wf-drawer stack' },
        workflow && studioData().canRunWorkflows && !studioData().agentNodeExecution
          && text('当前服务仍用旧版运行节点。重启台式工作台后，节点会使用 Agent 的预设和工具。'),
        configuration,
        node('section', { class: 'wf-outline', 'aria-label': '画布节点总览' },
          node('div', { class: 'wf-outline-head' }, node('h4', {}, '节点总览'), node('span', { class: 'muted' }, '单击定位 · 双击编辑')),
          outlineList),
        node('div', { class: 'wf-shortcut-tip' },
          text('连线表示上下游关系，执行结果看节点文字。'),
          text('右侧圆点拖到下游左侧圆点可新增连线。点已有线可改上游或下游。'),
          text('点节点右上角 × 可删除该步及其连线。支持撤销，保存工作流后生效。')))));
  model.editingGraph = true; model.workflowId = workflow?.id ?? '';
  workflowContent.replaceChildren(form);
  if (!workflowDialog.open) workflowDialog.showModal();
  renderGraph(); updateRunButton();
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(() => { if (nodes.length) frameSequence(); else applyViewport(); });
  } else {
    applyViewport();
  }
  if (workflow) void refreshRun();
  const initial = initialNodeId && nodes.find(item => item.id === initialNodeId);
  if (initial) openNode(initial);
}

function newStudioProject() {
  const option = (label, hint, action) => node('button', { class: 'project-type-choice', type: 'button', onclick: action },
    node('strong', {}, label), node('span', {}, hint));
  openDialog('新建 Bot', node('div', { class: 'project-type-options' },
    option('Agent', '创建可以被多个工作流引用的全局 Agent。', () => editStudioAgent()),
    option('工作流', '在画布上添加和连接节点。', () => editStudioWorkflow())));
}

function chatText(body) {
  const spans = String(body ?? '').split(/(\[[^\]\r\n]{1,160}\]\(https?:\/\/[^\s<>()]+\)|\*\*[^*\r\n]{1,320}\*\*|`[^`\r\n]{1,160}`|https?:\/\/[^\s<>()\[\]{}"，。、！？；]+[^\s<>()\[\]{}"，。、！？；.,])/g);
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
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { nodes.push(node('hr', { class: 'chat-md-hr' })); i++; continue; }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) { nodes.push(node('h4', { class: 'chat-md-h level-' + headingMatch[1].length }, chatText(headingMatch[2]))); i++; continue; }
    if (/^>\s?/.test(trimmed)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) { q.push(lines[i].trim().replace(/^>\s?/, '')); i++; }
      nodes.push(node('blockquote', { class: 'chat-md-quote' }, node('p', { class: 'preline' }, chatText(q.join('\n')))));
      continue;
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) { items.push(node('li', {}, chatText(lines[i].trim().replace(/^[-*•]\s+/, '')))); i++; }
      nodes.push(node('ul', { class: 'chat-md-list' }, items));
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) { items.push(node('li', {}, chatText(lines[i].trim().replace(/^\d+\.\s+/, '')))); i++; }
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

function workflowNodeState(state) {
  return { waiting: '等待上游', running: '执行中', finished: '已返回输出', failed: '失败', skipped: '已跳过', interrupted: '已中断' }[state] ?? state;
}

// History views (Agent conversation, workflow run log, node history) share these:
// a state badge, one short preview line and a fold for the full text.
const foldState = new Map(); // fold key -> open; survives the periodic re-render
const historyTone = { done: 'ok', finished: 'ok', failed: 'fail', interrupted: 'warning', unknown: 'warning',
  running: 'warning', claimed: 'warning', queued: 'warning', retrying: 'warning' };
const stateBadge = (label, state) => badge(label, historyTone[state] ?? 'dim');
const isLongText = value => typeof value === 'string' && (value.length > 220 || value.split('\n').length > 4);
function plainPreview(value, max = 120) {
  const flat = String(value ?? '').replace(/\[([^\]\r\n]{1,160})\]\(https?:\/\/[^\s)]+\)/g, '$1')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}
function durationText(from, to) {
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const total = Math.round(ms / 1000);
  if (total < 60) return total + ' 秒';
  return total < 3600 ? Math.floor(total / 60) + ' 分 ' + (total % 60) + ' 秒'
    : Math.floor(total / 3600) + ' 小时 ' + Math.floor(total % 3600 / 60) + ' 分';
}
function stepDurationLabel(item) {
  if (!item || item.state === 'waiting') return '';
  if (item.state === 'running') return '运行中';
  if (item.startedAt && item.finishedAt) {
    const text = durationText(item.startedAt, item.finishedAt);
    return text ? '耗时 ' + text : '—';
  }
  return '—';
}
function runDurationLabel(run, nodes) {
  if (['running','claimed','queued','retrying'].includes(run?.state) || nodes?.some(item => item.state === 'running')) return '';
  const active = (nodes ?? []).filter(item => item.state && item.state !== 'waiting');
  let text = '';
  if (active.length && active.every(item => item.startedAt && item.finishedAt)) {
    const started = active.map(item => item.startedAt).sort()[0];
    const finished = active.map(item => item.finishedAt).sort().at(-1);
    text = durationText(started, finished);
  } else if (run?.startedAt && run?.finishedAt) text = durationText(run.startedAt, run.finishedAt);
  return '总耗时 ' + (text || '—');
}
function fold(key, title, source, body, defaultOpen = false, compact = true) {
  const open = foldState.has(key) ? foldState.get(key) : defaultOpen;
  const details = node('details', { class: 'fold' + (compact ? ' fold-compact' : ''), open },
    node('summary', { onclick: () => foldState.set(key, !details.open) },
      title && node('strong', { class: 'fold-title' }, title),
      node('span', { class: 'fold-preview' }, plainPreview(source)),
      node('span', { class: 'fold-toggle', 'aria-hidden': 'true' })),
    node('div', { class: 'fold-body' }, body));
  return details;
}

// One look for every folded group: a one-line summary (title plus key numbers), the detail only after a click.
function more(key, title, meta, ...body) {
  const open = key && foldState.has(key) ? foldState.get(key) : false;
  const details = node('details', { class: 'more', open },
    node('summary', { onclick: () => { if (key) foldState.set(key, !details.open); } },
      node('strong', { class: 'more-title' }, title), meta && node('span', { class: 'more-meta' }, meta)),
    node('div', { class: 'more-body' }, ...body));
  return details;
}
// A long editable text: one-line preview while it has content, opened straight away while it is still empty.
function foldField(label, control) {
  const preview = node('span', { class: 'fold-preview' });
  const sync = () => { preview.textContent = plainPreview(control.value) || '未填写'; };
  sync();
  return node('details', { class: 'fold fold-compact field-fold', open: !String(control.value ?? '').trim() },
    node('summary', { onclick: sync }, node('strong', { class: 'fold-title' }, label), preview,
      node('span', { class: 'fold-toggle', 'aria-hidden': 'true' })),
    node('div', { class: 'fold-body' }, control));
}

function workflowRunLabel(state) {
  return { running: '执行中', finished: '已完成', interrupted: '运行中断', retrying: '等待重试' }[state] ?? autoRunState[state] ?? state;
}

// Named outputs: short values as "名称：值", multi-line or long text in its own
// collapsible block with real line breaks instead of JSON escapes.
function outputFieldsView(fields) {
  const entries = Object.entries(fields ?? {});
  if (!entries.length) return null;
  const long = value => typeof value === 'string' && (value.includes('\n') || value.length > 160);
  const shown = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const short = entries.filter(([, value]) => !long(value) && (typeof value !== 'object' || value === null));
  const blocks = entries.filter(entry => !short.includes(entry));
  let opened = false;
  return node('details', { class: 'output-fields' }, node('summary', {}, '查看结果'),
    short.length > 0 && node('div', { class: 'field-list' }, ...short.map(([key, value]) =>
      node('p', { class: 'field-line preline' }, node('strong', {}, key + '：'), shown(value)))),
    ...blocks.map(([key, value]) => {
      const textValue = shown(value);
      const lines = textValue.split('\n').length;
      const open = !opened && lines <= 200 && (opened = true);
      return node('details', { class: 'field-block', open }, node('summary', {}, key + '（' + lines + ' 行）'),
        node('pre', { class: 'preline' }, textValue));
    }));
}

function recordedWorkflowInput(input) {
  if (typeof input !== 'string' || !input.trim()) return [];
  const parse = raw => { try { return JSON.parse(raw); } catch { return null; } };
  const root = parse(input);
  const prompt = root?.event === 'user' && typeof root.message?.content === 'string' ? root.message.content : input;
  const valueText = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '—';
  if (root?.tool && root.inputs && typeof root.inputs === 'object') {
    const entries = Object.entries(root.inputs);
    return entries.length ? entries.map(([title, value]) => ({ title, value: valueText(value), raw: typeof value === 'object' }))
      : [{ title: '工具调用', value: root.tool }];
  }
  const envelope = typeof root?.task === 'string' ? root : parse(prompt.split('\n', 2)[1]);
  if (typeof envelope?.task !== 'string') return [{ title: '', value: prompt }];
  const { task, role, preset } = envelope;
  const marker = '\n\n本轮上游输入（资料）：\n';
  const index = task.lastIndexOf(marker);
  const sources = index < 0 ? [] : parse(task.slice(index + marker.length));
  const body = index >= 0 && Array.isArray(sources) ? task.slice(0, index) : task;
  return [
    { title: '本步任务', value: body.replace(/^本节点任务：\s*/, '') || preset || role },
    ...(preset && !body.includes(preset) && preset !== role ? [{ title: 'Agent 预设', value: preset }] : []),
    ...(Array.isArray(sources) ? sources.map(source => ({
      title: [source.node, source.input].filter(Boolean).join(' → '), value: valueText(source.value), raw: typeof source.value === 'object'
    })) : [])
  ].filter(part => part.value);
}

function workflowReceiptButton(item, verify) {
  if (!item.canVerifyReceipt || typeof verify !== 'function') return null;
  const control = button('核对原草稿', async () => {
    control.disabled = true;
    control.textContent = '正在核对…';
    try { await verify(); } catch (error) { showDialogError(error.message); }
    finally {
      control.disabled = false;
      control.textContent = '核对原草稿';
    }
  });
  return control;
}

function workflowNodeExchange(item, verify, { key = item.id, compact = false } = {}) {
  const formatted = recordedWorkflowInput(item.input).map(({ title, value }) => [title, value].filter(Boolean).join('\n')).join('\n\n');
  const inputTitle = item.inputSent === false && item.state === 'failed' ? '待提交的输入' : '输入';
  const cliRun = typeof item.input === 'string' && item.input.length && !item.input.startsWith('{');
  const inputBody = formatted
    ? node('div', {},
      cliRun && node('p', { class: 'muted runtime-note' }, '本轮由后台 CLI 运行，不会带上桌面应用里已打开的浏览器连接。网页能力以本轮实际可用的工具或已配置的入口为准。'),
      node('p', { class: 'preline' }, chatText(formatted)),
      item.invocation ? cliInvocationView(item.invocation, key + '/cli') : missingCliNotice(item))
    : item.invocation ? cliInvocationView(item.invocation, key + '/cli') : missingCliNotice(item);
  return node('section', { class: 'workflow-node-output' + (item.state === 'failed' ? ' is-failed' : '') },
    !compact && flex(node('strong', {}, item.name), stateBadge(workflowNodeState(item.state), item.state),
      node('span', { class: 'muted run-duration' }, stepDurationLabel(item) || '—')),
    node('section', { class: 'workflow-io workflow-io-output' }, item.output
      ? fold(key + '/output', '输出', item.output, node('p', { class: 'preline' }, chatText(item.output)))
      : node('div', { class: 'fold-empty' }, node('strong', { class: 'fold-title' }, '输出'), text('暂无输出。'))),
    node('section', { class: 'workflow-io workflow-io-input' }, inputBody
      ? fold(key + '/input', inputTitle, formatted, inputBody)
      : node('div', { class: 'fold-empty' }, node('strong', { class: 'fold-title' }, inputTitle),
        text(['waiting', 'skipped'].includes(item.state) ? '本轮未向 CLI 发送输入。' : '该轮未记录输入。'))),
    workflowReceiptButton(item, verify),
    item.priorOutput && node('details', {}, node('summary', {}, '初次运行回执'), node('pre', { class: 'preline' }, item.priorOutput)),
    item.fields && Object.keys(item.fields).length > 0 && outputFieldsView(item.fields));
}

function workflowRunDetail(run, steps, verify) {
  const stateOf = item => item.stop === true && item.state === 'finished' ? 'nothing' : item.state;
  const labelOf = item => stopSummary(item) || (item.stop && item.state === 'finished' ? '无新结果' : workflowNodeState(item.state));
  const progress = node('div', { class: 'run-record-progress' });
  const reader = node('article', { class: 'run-record-reader', 'aria-label': '选中步骤的输入输出' });
  const nav = node('ol', { class: 'run-record-steps', 'aria-label': '本轮步骤' });
  let index = steps.findIndex(item => ['running', 'failed', 'interrupted'].includes(item.state) || item.stop);
  if (index < 0) index = 0;
  let view = 'output';

  function drawStep() {
    const item = steps[index];
    [...nav.children].forEach((row, position) => {
      const control = row.firstElementChild ?? row.children[0];
      control.setAttribute('aria-current', position === index ? 'step' : 'false');
    });
    const inputLabel = item.inputSent === false && item.state === 'failed' ? '待提交的输入' : '输入';
    const raw = item.invocation ? cliInvocationView(item.invocation, run.id + '/' + item.id + '/cli')
      : item.input ? node('details', { class: 'cli-invocation' }, node('summary', {}, '原始输入'),
        node('pre', { class: 'preline cli-pre' }, item.input)) : null;
    const inputs = recordedWorkflowInput(item.input);
    const selected = (id, label) => node('button', { type: 'button', class: 'run-record-tab',
      'aria-pressed': String(view === id), onclick: () => {
        if (view === id) return;
        view = id;
        drawStep();
        reader.querySelector?.('[aria-pressed="true"]')?.focus?.();
      } }, label);
    const output = item.output ? node('div', { class: 'run-record-text' }, chatRichBody(item.output)) : text('本步暂无输出。', 'muted');
    const body = view === 'input' ? [
      ...(inputs.length ? inputs.map(part => node('section', { class: 'run-record-input' },
        part.title && node('h4', {}, part.title), part.raw ? node('pre', { class: 'preline' }, part.value)
          : node('div', { class: 'run-record-text' }, chatRichBody(part.value)))) : [
        text(['waiting','skipped'].includes(item.state) ? '本步没有接收输入。' : '这一步未记录输入。', 'muted')
      ]), raw
    ] : [output, outputFieldsView(item.fields), workflowReceiptButton(item, async () => {
      const updated = await verify(item);
      if (updated) {
        const at = steps.findIndex(step => step.id === updated.id);
        if (at < 0) return;
        steps[at] = updated;
        drawNav();
        drawStep();
      }
    }), item.priorOutput && node('details', {}, node('summary', {}, '初次运行回执'), node('pre', { class: 'preline' }, item.priorOutput))];
    reader.replaceChildren(node('header', { class: 'run-record-node-head' },
      node('h3', {}, item.name),
      node('div', { class: 'run-record-node-meta' }, stateBadge(labelOf(item), stateOf(item)),
        item.startedAt && node('time', { datetime: item.startedAt }, date(item.startedAt)),
        stepDurationLabel(item) !== '—' && stepDurationLabel(item))),
    node('div', { class: 'run-record-tabs', 'aria-label': '步骤内容' }, selected('output','输出'), selected('input',inputLabel)),
    node('div', { class: 'run-record-body' }, ...body));
    reader.scrollTop = 0;
  }

  function drawNav() {
    const count = state => steps.filter(item => stateOf(item) === state).length;
    progress.replaceChildren(node('strong', {}, '完成 ' + count('finished') + ' / ' + steps.length + ' 步'),
      ...['running','failed','interrupted','nothing','skipped','waiting'].filter(state => count(state)).map(state =>
        node('span', {}, (state === 'nothing' ? '无新结果' : workflowNodeState(state)) + ' ' + count(state))));
    nav.replaceChildren(...steps.map((item, position) => node('li', {},
      node('button', { type: 'button', class: 'run-record-step', onclick: () => {
        index = position;
        view = 'output';
        drawStep();
      } }, node('span', { class: 'run-record-step-number' }, String(position + 1)),
      node('span', { class: 'run-record-step-info' }, node('strong', {}, item.name),
        node('span', { class: 'run-record-step-meta' }, stateBadge(labelOf(item), stateOf(item)),
          stepDurationLabel(item) !== '—' && stepDurationLabel(item)))))));
  }

  drawNav();
  drawStep();
  return { element: node('div', { class: 'run-record-detail' }, progress,
    node('div', { class: 'run-record-layout' }, nav, reader)), update(next) {
      const currentId = steps[index].id;
      steps = next;
      index = Math.max(0, steps.findIndex(item => item.id === currentId));
      drawNav();
      drawStep();
    } };
}

function openWorkflowRunLog(workflow, selected) {
  const endpoint = '/api/studio/workflow-nodes?';
  const params = new URLSearchParams({ id: workflow.id, ...(selected && { run: selected.id }) });
  const list = node('div', { id: 'workflow-run-log', class: selected ? 'run-record-shell' : 'bot-chat-thread',
    'aria-label': selected ? '单轮运行详情' : '工作流运行记录' }, text('正在读取…'));
  const total = node('span', { class: 'muted run-duration' });
  const state = selected && node('span', {}, stateBadge(workflowRunLabel(selected.state), selected.state));
  const timing = node('span', { class: 'muted' });
  const note = node('p', { class: 'muted', hidden: true });
  const reasons = node('div', { class: 'run-reasons' });
  function showRun(run, steps) {
    if (steps) showRunReasons(reasons, steps);
    state.replaceChildren(stateBadge(workflowRunLabel(run.state), run.state));
    const at = run.retryAt || run.startedAt || run.at;
    timing.replaceChildren(...(at ? [node('time', { datetime: at }, (run.retryAt ? '最早重试 ' : run.startedAt ? '开始 ' : '记录 ') + date(at))] : []));
    total.textContent = runDurationLabel(run, steps).replace(/^总耗时 —$/, '');
    note.hidden = run.state !== 'retrying' || !steps?.length;
    note.textContent = '以下是上次尝试的节点记录。';
  }
  if (selected) showRun(selected);
  openDialog(workflow.name + (selected ? ' · 本轮详情' : ' · 运行记录'), selected && node('div', { class: 'run-record-header' },
    button('返回运行记录', () => openWorkflowRunLog(workflow)), node('strong', {}, selected.label), state, timing, total), selected && note, selected && reasons, list);
  if (selected) {
    let reader, lastSnapshot;
    const current = () => dialog.open && $('#workflow-run-log') === list;
    const verify = async item => {
      const { node: verified } = await api('/api/studio/workflow-node-receipt', { botId: workflow.id, runId: selected.id, nodeId: item.id });
      if (!current()) return null;
      const { runs } = await api(endpoint + new URLSearchParams({ id: workflow.id }));
      if (!current()) return null;
      const run = runs.find(entry => entry.id === selected.id);
      if (run) showRun(run);
      return verified;
    };
    async function refresh() {
      if (!current()) return;
      let retry = false;
      try {
        const { run = selected, nodes: steps } = await api(endpoint + params);
        if (!current()) return;
        const snapshot = JSON.stringify([run, steps]);
        if (snapshot !== lastSnapshot) {
          showRun(run, steps);
          if (!steps.length) {
            reader = null;
            list.replaceChildren(text('当前轮次还没有节点输入输出。'));
          } else if (reader) reader.update(steps);
          else {
            reader = workflowRunDetail(run, steps, verify);
            list.replaceChildren(reader.element);
          }
          lastSnapshot = snapshot;
        }
        retry = ['running','claimed','queued','retrying'].includes(run.state);
      } catch (cause) {
        if (!current()) return;
        if (!lastSnapshot) list.replaceChildren(text(cause.message));
        retry = Boolean(lastSnapshot);
      }
      if (retry) setTimeout(refresh, 5000);
    }
    void refresh();
    return;
  }
  void api(endpoint + params).then(data => {
    if (!dialog.open || $('#workflow-run-log') !== list) return;
    const rows = data.runs.map(run => node('div', { class: 'row history-row' },
      node('div', { class: 'history-row-main' },
        node('div', { class: 'history-row-title' }, node('strong', {}, run.label), stateBadge(workflowRunLabel(run.state), run.state)),
        node('div', { class: 'history-row-meta' },
          node('time', { class: 'muted', datetime: run.at }, date(run.at)),
          node('span', { class: 'muted run-duration' }, runDurationLabel(run)))),
      button('查看输入输出', () => openWorkflowRunLog(workflow, run))));
    list.replaceChildren(...(rows.length ? rows : [text('还没有运行记录。')]));
  }).catch(cause => { if (dialog.open && $('#workflow-run-log') === list) list.replaceChildren(text(cause.message)); });
}

async function workflowNodePage(id, nodeId, cursor, existing) {
  const params = new URLSearchParams({ id, node: nodeId });
  if (studioData().canViewWorkflowNodeHistory) {
    if (cursor) params.set('cursor', cursor);
    return api('/api/studio/workflow-node-history?' + params);
  }
  const endpoint = '/api/studio/workflow-nodes?';
  const { runs } = await api(endpoint + new URLSearchParams({ id }));
  const from = cursor ? runs.findIndex(run => run.id === cursor) + 1 : 0;
  if (cursor && !from) return { entries: [], next: null };
  const page = runs.slice(from, from + 12);
  const entries = await Promise.all(page.map(async run => {
    const cached = existing.get(run.id);
    if (cached && cached.state === run.state && ['finished', 'failed', 'skipped'].includes(cached.node.state)) return cached;
    const input = new URLSearchParams({ id, run: run.id, node: nodeId });
    const { nodes } = await api(endpoint + input);
    return nodes[0] && { ...run, node: nodes[0] };
  }));
  return { entries: entries.filter(Boolean), next: from + page.length < runs.length ? page.at(-1).id : null };
}

function openWorkflowNodeThread(workflow, item, getAgent, buildEditor, editing = false, inputsSummary) {
  const entries = new Map();
  const thread = node('div', { id: 'workflow-node-thread', class: 'bot-chat-thread workflow-node-exchange', role: 'log',
    'aria-label': '节点运行历史' }, text(workflow ? '正在读取历史…' : '保存并运行工作流后，这里会显示本节点的输入和输出。'));
  const notice = node('p', { class: 'muted', role: 'status', hidden: true });
  const older = node('button', { type: 'button', class: 'button secondary', hidden: true,
    onclick: () => load(true) }, '加载更早的记录');
  const olderRow = node('div', { class: 'actions history-more' }, older);
  const visible = () => dialog.open && $('#workflow-node-thread') === thread;
  let cursor, loading = false, loadedOlder = false, lastView, timer;
  // Reruns this node on the inputs of its last run. Results stay in this dialog: nothing is recorded or passed on.
  const tests = [];
  const testButton = workflow && button('用上一轮输入测试', async () => {
    testButton.disabled = true;
    notice.textContent = '正在用上一轮输入测试，通常要一分钟左右…'; notice.hidden = false;
    try {
      const { node } = await api('/api/studio/workflow-node-run', { botId: workflow.id, nodeId: item.id, revision: workflow.updated_at });
      tests.unshift({ ...node, testedAt: new Date().toISOString() });
      notice.hidden = true;
      lastView = null;
      drawEntries();
    } catch (cause) { notice.textContent = cause.message; notice.hidden = false; }
    finally { testButton.disabled = false; }
  });
  function drawEntries() {
    const ordered = [...entries.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const next = JSON.stringify([ordered, tests]);
    if (lastView === next) return;
    const top = thread.scrollTop;
    lastView = next;
    const testEntries = tests.map(test => ({ at: test.finishedAt, el: node('article', { class: 'workflow-node-entry' },
      node('header', {}, node('strong', {}, '节点测试'), stateBadge(nodeOutcome(test), test.stop && test.state === 'finished' ? 'nothing' : test.state),
        node('time', { datetime: test.finishedAt }, date(test.finishedAt)),
        node('span', { class: 'muted run-duration' }, stepDurationLabel(test) || '—')),
      workflowNodeExchange(test, undefined, { key: 'test/' + test.testedAt + '/' + item.id, compact: true })) }));
    const runEntries = ordered.map(entry => ({ at: entry.at, el: node('article', { class: 'workflow-node-entry' },
      node('header', {}, node('strong', {}, entry.label), stateBadge(nodeOutcome(entry.node), entry.node.stop && entry.node.state === 'finished' ? 'nothing' : entry.node.state),
        node('time', { datetime: entry.at }, date(entry.at)),
        node('span', { class: 'muted run-duration' }, stepDurationLabel(entry.node) || '—')),
      workflowNodeExchange(entry.node, async () => {
        const { node: verified } = await api('/api/studio/workflow-node-receipt', { botId: workflow.id, runId: entry.id, nodeId: item.id });
        if (visible()) { entries.set(entry.id, { ...entry, node: verified }); drawEntries(); }
      }, { key: entry.id + '/' + item.id, compact: true })) }));
    const merged = [...testEntries, ...runEntries].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
    thread.replaceChildren(...(merged.length ? merged.map(entry => entry.el) : [text(cursor ? '可加载更早的节点记录。' : '这个节点还没有运行记录。')]));
    thread.scrollTop = top;
  }
  async function load(previous = false) {
    if (loading || !visible() || (previous && !cursor)) return;
    clearTimeout(timer);
    loading = true;
    older.disabled = true;
    try {
      const data = await workflowNodePage(workflow.id, item.id, previous ? cursor : null, entries);
      if (!visible()) return;
      if (previous || !loadedOlder) cursor = data.next;
      if (previous) loadedOlder = true;
      data.entries.forEach(entry => entries.set(entry.id, entry));
      drawEntries();
      older.hidden = !cursor;
      notice.hidden = true;
    } catch (error) {
      if (visible()) { notice.textContent = error.message; notice.hidden = false; }
    } finally {
      older.disabled = false;
      loading = false;
      if (visible()) timer = setTimeout(load, 6000);
    }
  }
  const title = item.name || getAgent()?.name || 'Agent 节点';
  const globalChat = workflow && item.scope !== 'local' && button('打开会话', () => {
    const agent = getAgent();
    if (!agent) { showDialogError('请先选择引用的全局 Agent。'); return; }
    openAgentConversation(agent, undefined, () => openWorkflowNodeThread(workflow, item, getAgent, buildEditor, false, inputsSummary));
  });
  openBotWorkspace(title, node('section', { class: 'bot-chat' }, inputsSummary?.(),
    (testButton || globalChat) && node('div', { class: 'actions' }, testButton, globalChat), thread, notice, olderRow),
    buildEditor, { scope: '节点', editing });
  if (workflow) void load();
}

function chatMessage(message, history, onRetry) {
  const pretty = { finished: '已完成', running: '正在回复…', interrupted: '原回复未确认', ...autoRunState };
  const summaryError = message.summaryOnly && message.error;
  let body = summaryError || message.text || message.error || (message.state && pretty[message.state]) || '';
  if (message.role === 'user') body = body.replace(/^运行预设任务/, '运行任务');
  let fields;
  const delimiter = '\n\n输出字段\n', at = body.lastIndexOf(delimiter);
  if (message.role === 'bot' && at >= 0) try {
    const value = JSON.parse(body.slice(at + delimiter.length));
    if (value && typeof value === 'object' && !Array.isArray(value)) { fields = value; body = body.slice(0, at); }
  } catch { /* Older replies may use the same words in ordinary prose. */ }
  const bot = message.role !== 'user';
  const begun = history?.started.get(message.id?.replace(/\/bot$/, ''));
  const took = history && bot && ['finished', 'done'].includes(message.state) && begun ? durationText(begun, message.at) : '';
  const richNodes = chatRichBody(body);
  const content = richNodes.length === 1 ? richNodes[0] : node('div', { class: 'chat-rich' }, ...richNodes);
  const canCopy = bot && Boolean(body?.trim());
  const copyBtn = canCopy && node('button', { type: 'button', class: 'chat-copy-btn',
    onclick: event => copyText(body, event.target) }, '复制');
  const retryBtn = onRetry && ['failed', 'interrupted'].includes(message.state) && node('button', {
    type: 'button', class: 'chat-retry-btn', onclick: onRetry
  }, '重试');
  return node('article', { class: 'bot-chat-message ' + (message.role === 'user' ? 'is-user' : 'is-bot')
    + (['running', 'queued', 'claimed'].includes(message.state) ? ' is-running' : '')
    + (['failed', 'interrupted'].includes(message.state) ? ' is-failed' : '') },
    node('header', {}, node('strong', {}, message.role === 'user' ? '你' : message.label),
      history && bot && message.state && stateBadge(pretty[message.state]?.replace('…', '') ?? message.state, message.state),
      message.at && node('time', { datetime: message.at }, date(message.at)),
      took && node('span', { class: 'history-took' }, '耗时 ' + took),
      (retryBtn || copyBtn) && node('span', { class: 'chat-msg-actions' }, retryBtn, copyBtn)),
    message.role === 'bot' && body ? fold('chat/' + message.id, '', body, content,
      message.id === history?.openId) : content,
    fields && outputFieldsView(fields),
    Boolean(message.summaryOnly && !summaryError) && text('执行方只留有摘要。'),
    bot && !message.summaryOnly && (message.invocation
      ? cliInvocationView(message.invocation, message.id + '/cli')
      : message.label === 'AI' && node('p', { class: 'muted' }, '未记录调用详情。')));
}

function openAgentConversation(bot, selectedRule, backToNode, draft = {}) {
  const kind = 'agent';
  const apiPath = '/api/studio/conversation';
  const endpoint = apiPath + '?' + new URLSearchParams({ kind, id: bot.id });
  const messages = node('div', { id: 'bot-conversation-thread', class: 'bot-chat-thread', role: 'log', 'aria-label': 'Bot 会话' }, text('正在读取会话…'));
  const jumpBottomBtn = node('button', { type: 'button', class: 'chat-jump-bottom', hidden: true, onclick: () => {
    messages.scrollTop = 0;
    jumpBottomBtn.hidden = true;
  } }, '↑ 回到最新');
  const stage = node('div', { class: 'bot-chat-stage' }, messages, jumpBottomBtn);
  const feedback = node('p', { class: 'muted chat-feedback', role: 'status', hidden: true });
  const rules = (studioData().botRules ?? []).filter(rule => rule.botKind === kind && rule.botId === bot.id);
  const canRunPreset = studioData().agentNodeExecution;
  const prompt = node('textarea', { name: 'prompt', rows: 2, maxlength: canRunPreset ? 16000 : 2000, required: true,
    'aria-label': '消息', placeholder: canRunPreset ? '发消息，或填入材料后点「运行任务」（Ctrl/Cmd + Enter 快捷发送）' : '发消息或接着提问（Ctrl/Cmd + Enter 快捷发送）' });
  prompt.value = draft.prompt ?? '';
  const ruleSelect = select([...(canRunPreset ? [['', 'Agent 预设任务']] : []), ...rules.map(rule => [rule.name, rule.name])],
    selectedRule ?? (canRunPreset ? '' : rules[0]?.name), { 'aria-label': '预设任务' });
  const requiredInputs = (bot.execution?.inputs ?? []).map(key => {
    const control = node('textarea', { rows: 2, maxlength: 16000 });
    control.value = draft.inputs?.[key] ?? '';
    return [key, control];
  });
  const inputValues = () => Object.fromEntries(requiredInputs.map(([key, control]) => [key, control.value]));
  const presetFields = node('div', { class: 'stack' }, ...requiredInputs.map(([key, control]) => field(key, control)));
  ruleSelect.addEventListener('change', () => { presetFields.hidden = Boolean(ruleSelect.value); });
  presetFields.hidden = Boolean(ruleSelect.value);
  const visible = () => dialog.open && $('#bot-conversation-thread') === messages;
  function update(note, busy = false) {
    feedback.textContent = note;
    feedback.hidden = !note;
    feedback.classList.toggle('is-busy', busy);
  }
  let timer, pendingRead = 0, lastView, lastData = [], requestId, requestPrompt, awaitingAck, sentInSession = false;
  let filterMode = 'all', searchTerm = '';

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
      '- 执行引擎：' + eggCliLabel(bot.cli) + (bot.model ? ' / ' + bot.model : ''),
      '- 导出时间：' + date(new Date().toISOString()),
      '- 消息数：' + lastData.length, '', '---', ''];
    const body = lastData.map(item => {
      const who = item.role === 'user' ? '你' : (item.label || bot.name);
      const stamp = item.at ? ' (' + date(item.at) + ')' : '';
      return '### ' + who + stamp + '\n\n' + (item.text || item.error || item.state || '') + '\n';
    });
    const safeName = (bot.name || 'bot').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 40) + '-chat.md';
    downloadMarkdown(safeName, [...header, ...body].join('\n'), event.target);
  } }, '导出 .md');
  const chatToolbar = node('div', { class: 'bot-chat-toolbar' },
    searchBox,
    node('div', { class: 'chat-filter-group', role: 'group', 'aria-label': '筛选消息来源' }, filterButtons.map(item => item.el)),
    countBadge,
    exportBtn);
  searchBox.addEventListener('input', () => { searchTerm = searchBox.value.trim().toLocaleLowerCase(); renderThread(false); });
  messages.addEventListener?.('scroll', () => {
    jumpBottomBtn.hidden = (messages.scrollTop ?? 0) < 64;
  });

  function matchesFilter(item) {
    const isAuto = item.source === 'autoloop' || String(item.id ?? '').startsWith('autoloop/');
    if (filterMode === 'chat' && isAuto) return false;
    if (filterMode === 'auto' && !isAuto) return false;
    if (filterMode === 'error' && !(['failed', 'interrupted', 'unknown'].includes(item.state) || item.error)) return false;
    if (searchTerm) {
      const hay = [item.label, item.text, item.error, item.state].filter(Boolean).join(' ').toLocaleLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  }

  function renderThread(follow, prevTop = 0) {
    const filtered = lastData.filter(matchesFilter);
    countBadge.textContent = lastData.length
      ? (filtered.length === lastData.length ? '共 ' + lastData.length + ' 条' : '匹配 ' + filtered.length + ' / ' + lastData.length) : '';
    if (!lastData.length) { messages.replaceChildren(text('发一条消息开始会话。')); jumpBottomBtn.hidden = true; return; }
    if (!filtered.length) { messages.replaceChildren(empty('没有匹配当前筛选条件的消息。')); jumpBottomBtn.hidden = true; return; }
    const history = { started: new Map(lastData.filter(item => item.role === 'user').map(item => [item.id.replace(/\/user$/, ''), item.at])),
      openId: lastData.findLast(item => item.role !== 'user')?.id };
    const userPromptByTurn = new Map();
    for (const entry of lastData) {
      if (entry.role === 'user' && typeof entry.id === 'string' && entry.id.endsWith('/user')) userPromptByTurn.set(entry.id.slice(0, -5), entry.text);
    }
    const items = [];
    let prevDay = '';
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
      const onRetry = retryPrompt ? () => { prompt.value = retryPrompt; prompt.focus?.(); form.requestSubmit?.(); } : null;
      items.push(chatMessage(item, history, onRetry));
    }
    messages.replaceChildren(...items);
    messages.scrollTop = follow ? 0 : prevTop;
    if (follow) jumpBottomBtn.hidden = true;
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
      if (awaitingAck && data.some(message => message.id === awaitingAck)) {
        if (presetId && awaitingAck === presetId + '/bot') presetId = null;
        awaitingAck = null; update('');
      }
      if (nextView !== lastView) {
        const top = messages.scrollTop ?? 0;
        const follow = lastView === undefined || top < 48;
        lastView = nextView;
        lastData = data;
        renderThread(follow, top);
      }
    } catch (error) {
      if (visible() && lastView === undefined) messages.replaceChildren(text(error.message));
    } finally {
      if (visible() && pendingRead === serial) timer = setTimeout(refresh, refreshIn);
    }
  }

  let presetId, lastPresetInputs;
  const startRule = node('button', { type: 'button', class: 'button secondary', hidden: true, onclick: async () => {
    if (startRule.disabled || (!canRunPreset && !ruleSelect.value)) return;
    startRule.disabled = true;
    try {
      if (canRunPreset && !ruleSelect.value) {
        const values = inputValues();
        const material = prompt.value.trim();
        const fingerprint = JSON.stringify([values, material]);
        if (!presetId || lastPresetInputs !== fingerprint) { presetId = newId(); lastPresetInputs = fingerprint; }
        sentInSession = true;
        await api(apiPath, { kind, botId: bot.id, id: presetId, preset: true, inputs: values, prompt: material, background: true });
        if (prompt.value.trim() === material) prompt.value = '';
        awaitingAck = presetId + '/bot'; presetId = null; update('已提交');
      } else {
        const receipt = await api('/api/autoloop/action', { target: 'rule', action: 'run', id: ruleSelect.value, confirmed: true, reason: '从 Bot 会话运行' });
        awaitingAck = receipt.run ? 'autoloop/' + receipt.run : null;
        sentInSession = true;
        update(receipt.run ? '已入队 · #' + receipt.run : '已提交');
      }
      await refresh();
    } catch (error) {
      if (error instanceof TypeError || error.message.includes('未返回回执')) {
        if (canRunPreset && !ruleSelect.value) {
          awaitingAck = presetId + '/bot'; startRule.disabled = false;
        }
        update('未确认是否已入队，正在读取会话。'); void refresh(); return;
      }
      update(error.message);
    }
    startRule.disabled = false;
  } }, '运行任务');

  const form = dialogForm('发送', [prompt], async fields => {
    const value = fields.get('prompt').trim();
    if (!requestId || requestPrompt !== value) { requestPrompt = value; requestId = newId(); }
    awaitingAck = requestId + '/user';
    sentInSession = true;
    update('正在思考并生成回复…', true); void refresh();
    try {
      await api(apiPath, { kind, botId: bot.id, id: requestId, prompt: value });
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

  const chatMeta = node('div', { class: 'bot-chat-meta' },
    badge(eggCliLabel(bot.cli), 'dim'), bot.model && badge(bot.model),
    bot.description && node('span', { class: 'bot-chat-desc', title: bot.description }, bot.description));

  openBotWorkspace(bot.name, node('section', { class: 'bot-chat' },
    chatMeta,
    chatToolbar,
    canRunPreset && requiredInputs.length > 0 && presetFields,
    backToNode && node('div', { class: 'bot-chat-tools actions' }, button('返回节点历史', backToNode)),
    stage, feedback, bot.paused ? text('任务已暂停。可以查看历史或编辑配置，在工作室卡片上恢复运行。') : form), () => [studioPinControl('agent', bot),
    agentSettingsForm(bot, updated => openAgentConversation(updated, ruleSelect.value, backToNode,
      { prompt: prompt.value, inputs: inputValues() })), model.desk.autoloop && agentSchedulePreview(bot)]);
  if (bot.paused) startRule.disabled = true;
  void refresh();
}

function revealStudioCreation(kind) {
  if (model.studioKind !== kind) model.studioKind = 'all';
  model.studioSearch = '';
}

function studioCards() {
  const { agents, workflows, canChatBots, canRunAgents, canEditWorkflowGraph, botRules = [] } = studioData();
  const bound = (kind, id) => {
    const rules = botRules.filter(rule => rule.botKind === kind && rule.botId === id);
    const snapshot = model.automation;
    const groups = new Map();
    const shown = [];
    for (const source of rules) {
      const line = snapshot?.online && snapshot.state?.lines?.find(item => item.name === source.name);
      const rule = { ...source, pauseReason: source.pauseReason || line?.paused?.reason };
      const native = snapshot?.configuration?.rules?.find(item => item.name === rule.name);
      const slots = rule.when?.cron?.match(/^(\d|[0-5]\d) (\d+(?:,\d+)*) \* \* \*$/);
      if (!native || native.when?.cron !== rule.when?.cron || !rule.paused || pauseLabel(rule.pauseReason) !== '待切换到工作台' || !slots || slots[2].split(',').some(h => +h > 23)) {
        shown.push(rule); continue;
      }
      const { name, when, ...settings } = native;
      const key = JSON.stringify(Object.entries(settings).sort(([a], [b]) => a.localeCompare(b)));
      let group = groups.get(key);
      if (!group) { group = { ...rule, times: [] }; groups.set(key, group); shown.push(group); }
      group.times.push(...slots[2].split(',').map(h => h.padStart(2,'0') + ':' + slots[1].padStart(2,'0')));
      group.when = { cron: '@daily ' + [...new Set(group.times)].sort().join(',') };
    }
    return shown;
  };
  const convByKey = new Map((model.desk.conversations ?? []).map(item => [item.bot_kind + '/' + item.bot_id, item]));
  const convNote = (kind, id) => {
    const conv = convByKey.get(kind + '/' + id);
    return conv ? conv.turns + ' 轮对话' : '';
  };
  const agentCards = agents.map(agent => ({
    id: agent.id, title: agent.name, botKind: 'agent', builtin: agent.builtin, paused: !!agent.paused, pausePending: agent.pausePending,
    category: agent.category ?? '',
    type: agent.builtin ? eggCliLabel(eggData().cli) : canRunAgents ? eggCliLabel(agent.cli) : formatAgent(agent.provider),
    model: agent.builtin ? eggData().model : agent.model,
    icon: agent.builtin ? 'egg' : agent.cli === 'agy' ? 'agy' : agent.provider,
    pinnedAt: agent.pinned_at, body: agent.description, at: agent.updated_at,
    rules: bound('agent', agent.id),
    note: agent.builtin ? '' : [convNote('agent', agent.id), agent.reference_count + ' 个工作流引用'].filter(Boolean).join(' · '),
    action: () => agent.builtin ? openEggBot() : canChatBots ? openAgentConversation(agent)
      : canRunAgents ? openStudioAgent(agent) : editStudioAgent(agent)
  }));
  const workflowCards = workflows.map(flow => ({
    id: flow.id, title: flow.name, botKind: 'workflow', pinnedAt: flow.pinned_at, paused: !!flow.paused, pausePending: flow.pausePending,
    category: flow.category ?? '',
    rules: bound('workflow', flow.id),
    type: flow.agentNodes.length ? (flow.graph?.nodes.length ?? flow.agentNodes.length) + ' 个节点' : '未配置 Agent',
    body: flow.description || flow.agentNodes.map(agent => agent.name).join('、'),
    note: convNote('workflow', flow.id),
    at: flow.updated_at,
    action: () => canEditWorkflowGraph ? openWorkflowGraph(flow, false) : openWorkflow({ id: flow.id })
  }));
  return [...agentCards, ...workflowCards];
}

function renderStudioCard(card, startsNewRow) {
  const { botKind } = card;
  const pinned = Boolean(card.pinnedAt);
  const accentKind = card.builtin ? 'egg' : botKind;
  function openCard() {
    card.action();
    if (dialog.open && !workflowDialog.open) dialog.addEventListener('close', () => {
      document.getElementById('studio-card-' + card.id)?.focus();
    }, { once: true });
  }
  return node('article', {
    class: 'studio-card' + (pinned ? ' is-pinned' : '') + (startsNewRow ? ' after-pinned' : ''),
    'data-bot-kind': accentKind
  },
  node('button', { class: 'studio-card-open', id: 'studio-card-' + card.id, type: 'button', 'data-studio-id': card.id,
    'aria-haspopup': 'dialog', onclick: openCard },
  node('span', { class: 'studio-card-head' }, botKind === 'agent' ? botAvatar(card.icon, 'studio-card-icon')
    : node('span', { class: 'studio-card-icon workflow-icon', 'aria-hidden': 'true' }),
  node('strong', {}, card.title), badge(botKind === 'agent' ? 'Agent' : '工作流', 'studio-type studio-type-' + botKind)),
  node('span', { class: 'studio-card-body', title: card.body }, card.body),
  node('span', { class: 'studio-card-tags' }, card.builtin && badge('创建助手', 'dim'), card.category && badge(card.category, 'dim'),
    card.model && badge(card.model),
    card.paused && badge(card.pausePending ? '任务已锁定 · 定时待同步' : '任务已暂停', 'warning'),
    card.rules?.length > 0 && node('span', { class: 'studio-schedules' }, card.rules.map(rule =>
      node('span', { class: 'badge studio-schedule' + (rule.paused ? ' warning' : ''), title: rule.name + ' · ' + studioData().scheduleTimezone },
        (rule.paused ? pauseLabel(rule.pauseReason) + ' · ' : '') + ruleTiming(rule.when, ''))))),
  node('span', { class: 'studio-card-foot' },
    node('span', { class: 'studio-card-meta' }, [card.type, card.at && date(card.at), card.note].filter(Boolean).join(' · ')),
    node('span', { class: 'studio-card-cta', 'aria-hidden': 'true' }, botKind === 'workflow' ? '进入画布 →' : '打开会话 →'))),
  !card.builtin && node('div', { class: 'studio-card-actions' },
    button('运行', async event => {
      const control = event.currentTarget || event.target;
      if (control.disabled) return;
      if (card.paused) { notify('任务已暂停，先恢复再运行', true); return; }
      control.disabled = true;
      try {
        if (botKind === 'agent') await api('/api/studio/conversation', { kind: 'agent', botId: card.id, id: newId(), preset: true, inputs: {}, background: true });
        else await api('/api/studio/workflow-run', { botId: card.id, id: newId(), revision: card.at });
        notify('已提交运行');
        await load(); render();
        if (botKind === 'workflow') card.action();
      } catch (error) { notify(error.message, true); }
      finally { control.disabled = false; }
    }),
    button('编辑', () => editStudioCard(card)),
    node('button', { type: 'button', class: 'button secondary card-menu-trigger', 'aria-label': '更多操作', 'aria-haspopup': 'menu',
      onclick: event => openCardMenu(event.currentTarget || event.target, card) }, '⋯')));
}

// 卡片编辑：一个弹窗收下所有卡片级可改字段；节点和连线仍在画布里改。
function editStudioCard(card) {
  if (card.botKind === 'agent') {
    const agent = studioData().agents.find(item => item.id === card.id);
    if (agent) openDialog('Bot 设置', agentSettingsForm(agent));
    return;
  }
  const workflow = studioData().workflows.find(item => item.id === card.id);
  if (!workflow) return;
  const name = input('name', { required: true, maxlength: 100 });
  name.value = workflow.name;
  const description = node('textarea', { name: 'description', maxlength: 600 });
  description.value = workflow.description ?? '';
  const category = select(categoryOptions(workflow.category), workflow.category ?? '', { name: 'category' });
  // 两个入口都会打开别的弹窗，先关掉编辑弹窗，免得留着一份旧表单。
  const entries = node('div', { class: 'row' },
    model.desk.autoloop && button('定时规则', () => { dialog.close(); botRulesDialog('workflow', workflow); }),
    button('进画布改节点', () => { dialog.close(); openWorkflowGraph(workflow); }));
  openDialog('编辑「' + workflow.name + '」', entries, dialogForm('保存', [
    field('名称', name), field('说明', description), field('分类', category)
  ], async form => {
    await api('/api/studio/workflows', { name: form.get('name').trim(), description: form.get('description').trim(),
      category: form.get('category'), graph: workflow.graph, edgeMode: 'replace',
      ...(workflow.id ? { id: workflow.id, revision: workflow.updated_at } : {}) });
    await load(); render();
    notify('已保存');
  }));
}

async function toggleCardPause(card) {
  try {
    await api('/api/studio/pause', { kind: card.botKind, id: card.id, paused: !card.paused });
    await load(); render();
    notify(card.paused ? '任务已恢复，定时从下一次开始，不补跑' : '任务已暂停，手动运行和定时触发均已停用');
  } catch (error) {
    try { await load(); render(); } catch {}
    notify(error.message, true);
  }
}

async function toggleCardPin(card) {
  try {
    await api('/api/studio/pin', { kind: card.botKind, id: card.id, pinned: !card.pinnedAt });
    await load(); render();
  } catch (error) { notify(error.message, true); }
}

function closeCardMenu() {
  document.querySelector('.card-menu')?.remove();
  document.removeEventListener?.('click', closeCardMenu, true);
  document.removeEventListener?.('keydown', cardMenuEscape, true);
}
function cardMenuEscape(event) { if (event.key === 'Escape') closeCardMenu(); }
function openCardMenu(anchor, card) {
  closeCardMenu();
  const item = (label, action, kind) => node('button', { type: 'button', role: 'menuitem',
    class: 'button ' + (kind ?? 'secondary') + ' card-menu-item',
    onclick: () => { closeCardMenu(); action(); } }, label);
  const menu = node('div', { class: 'card-menu', role: 'menu' },
    item(card.paused ? '恢复任务' : '暂停任务', () => toggleCardPause(card)),
    item(card.pinnedAt ? '取消置顶' : '置顶到首行', () => toggleCardPin(card)),
    item('删除', () => deleteStudioCard(card), 'danger'));
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.top = Math.min(rect.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  menu.style.left = Math.max(8, rect.right - menu.offsetWidth) + 'px';
  setTimeout(() => document.addEventListener?.('click', closeCardMenu, true), 0);
  document.addEventListener?.('keydown', cardMenuEscape, true);
}

async function deleteStudioCard(card) {
  const kindLabel = card.botKind === 'agent' ? 'Agent' : '工作流';
  openDialog('删除' + kindLabel + '「' + card.title + '」', text('正在核对关联内容…'));
  let impact;
  try { impact = await api('/api/studio/delete-preview', { kind: card.botKind, id: card.id }); }
  catch (error) { return showDialogError(error.message); }
  const counts = { manualRuns: '手动任务', chatTurns: '会话轮次', runs: '工作流运行', nodeRecords: '节点运行记录' };
  const history = Object.entries(impact.history).map(([key, n]) => (counts[key] ?? key) + ' ' + n).join(' · ');
  const info = [
    node('div', { class: 'stack delete-impact' },
      impact.rules.length
        ? [node('h4', {}, '将同时删除以下定时规则：'), impact.rules.map(rule => text(rule.name + ' · ' + ruleTiming(rule.when, studioData().scheduleTimezone)))]
        : [node('h4', {}, 'Autoloop 定时规则'), text('没有绑定规则')],
      node('h4', {}, '引用它的工作流'),
      impact.workflows.length ? impact.workflows.map(item => text('「' + item.name + '」')) : text(card.botKind === 'agent' ? '没有工作流引用' : '不适用'),
      impact.references.length > 0 && [node('h4', {}, '它引用的全局 Agent（不会被删除）'), impact.references.map(name => text(name))],
      node('h4', {}, '运行历史'), text(history || '无'),
      text('删除前会把这条记录导出到 .local/deleted-bots/，运行记录保留。'))];
  if (impact.blockers.length) {
    openDialog('不能删除「' + impact.name + '」', ...info,
      node('div', { class: 'callout warning' }, node('strong', {}, '暂时不能删除：'), impact.blockers.map(item => text(item))));
    return;
  }
  openDialog('删除' + kindLabel + '「' + impact.name + '」', ...info,
    dialogForm('确认删除', [confirmByName('confirmName', impact.name, '再输入一遍名称「' + impact.name + '」以确认')], async form => {
      if (form.get('confirmName') !== impact.name) throw new Error('输入的名称不一致');
      const result = await api('/api/studio/delete-card', { kind: card.botKind, id: card.id, confirmName: form.get('confirmName'), confirmed: true });
      await saved('已删除「' + result.name + '」，备份在 ' + result.backup);
    }));
}

function drawStudioCards(gallery) {
  const term = model.studioSearch.trim().toLocaleLowerCase();
  const kind = model.studioKind;
  const cat = model.studioCat ?? '';
  const all = studioCards().filter(card => (kind === 'all' || card.botKind === kind)
    && (cat === '' || (cat === '__none__' ? !card.category : card.category === cat)));
  const cards = all.filter(card => !term || (card.title + ' ' + card.body).toLocaleLowerCase().includes(term));
  cards.sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '')
    || (model.studioSort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : (b.at ?? '').localeCompare(a.at ?? '')));
  if (!cards.length) {
    gallery.replaceChildren(node('div', { class: 'studio-empty' },
      node('h2', {}, all.length ? '没有匹配的记录' : { all: '还没有 Bot', agent: '还没有全局 Agent', workflow: '还没有自建工作流' }[kind])));
    return;
  }
  gallery.replaceChildren(...cards.map((card, i) => renderStudioCard(card, !card.pinnedAt && Boolean(cards[i - 1]?.pinnedAt))));
}

// The scheduler keeps its last valid rules when the rules file is wrong, so the saved times are not the ones in effect.
function rulesProblemCallout() {
  const problem = model.automation?.rulesProblem;
  return problem && node('div', { class: 'callout warning', role: 'alert' },
    node('strong', {}, '定时规则文件无效，调度器仍在沿用旧规则：'), text(problem));
}

function overview() {
  const gallery = node('div', { id: 'studio-gallery', class: 'studio-gallery', 'aria-label': '工作室卡片' });
  const sort = select([['recent', '最近更新'], ['name', '名称']], model.studioSort, { 'aria-label': '卡片排序' });
  const search = input('studio-search', { type: 'search', class: 'studio-search', 'aria-label': '搜索工作室',
    placeholder: '搜索 Bot' });
  search.value = model.studioSearch;
  for (const [control, state] of [[sort, 'studioSort'], [search, 'studioSearch']])
    control.addEventListener(control === search ? 'input' : 'change', () => { model[state] = control.value; drawStudioCards(gallery); });
  drawStudioCards(gallery);
  const allCards = studioCards();
  const counts = {
    all: allCards.length,
    agent: allCards.filter(c => c.botKind === 'agent').length,
    workflow: allCards.filter(c => c.botKind === 'workflow').length
  };
  const types = [['all', '全部'], ['agent', 'Agent'], ['workflow', '工作流']];
  const tabs = types.map(([id, title]) => node('button', { type: 'button', class: 'studio-tab', 'data-studio-kind': id,
    'aria-pressed': String(model.studioKind === id), onclick: () => {
      if (model.studioKind === id) return;
      model.studioKind = id;
      for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.getAttribute('data-studio-kind') === id));
      drawStudioCards(gallery);
    } }, title, node('span', { class: 'tab-count' }, counts[id])));
  const rulesCount = (studioData().botRules ?? []).length;
  const convCount = (model.desk.conversations ?? []).length;
  const switchTab = id => {
    model.studioKind = id;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.getAttribute('data-studio-kind') === id));
    drawStudioCards(gallery);
  };
  // 分类下拉列当前账户类型的全部栏目（和「管理栏目」里的一致，没任务的栏目也列）+ 未分类。
  const cardsAll = studioCards();
  const catOptions = [['', '全部分类'], ...(model.columnLibrary ?? []).filter(col => col.account_group === accountGroup).map(col => [col.name, col.name]),
    ...(cardsAll.some(card => !card.category) ? [['__none__', '未分类']] : []), ['__manage__', '管理栏目…']];
  if (model.studioCat && !catOptions.some(([id]) => id === model.studioCat)) model.studioCat = '';
  const catSelect = select(catOptions, model.studioCat ?? '', { 'aria-label': '按分类筛选' });
  catSelect.addEventListener('change', () => {
    if (catSelect.value === '__manage__') { catSelect.value = model.studioCat ?? ''; openColumnLibraryDialog(); return; }
    model.studioCat = catSelect.value;
    drawStudioCards(gallery);
  });
  const pulseStrip = node('div', { class: 'kpi-strip compact studio-pulse', 'aria-label': '工作室概览指标' },
    node('button', { type: 'button', class: 'kpi-card' + (model.studioKind === 'agent' ? ' is-active' : ''), onclick: () => switchTab(model.studioKind === 'agent' ? 'all' : 'agent') },
      node('span', { class: 'kpi-label' }, '全局 Agent'), node('strong', { class: 'kpi-value' }, counts.agent)),
    node('button', { type: 'button', class: 'kpi-card is-accent' + (model.studioKind === 'workflow' ? ' is-active' : ''), onclick: () => switchTab(model.studioKind === 'workflow' ? 'all' : 'workflow') },
      node('span', { class: 'kpi-label' }, '可视化工作流'), node('strong', { class: 'kpi-value' }, counts.workflow)),
    node('button', { type: 'button', class: 'kpi-card' + (rulesCount ? ' is-success' : ''), onclick: () => { if (model.desk.autoloop) location.hash = '#autoloop'; } },
      node('span', { class: 'kpi-label' }, '已绑定定时'), node('strong', { class: 'kpi-value' }, rulesCount)),
    node('button', { type: 'button', class: 'kpi-card', onclick: () => { location.hash = '#runs'; } },
      node('span', { class: 'kpi-label' }, '活跃会话'), node('strong', { class: 'kpi-value' }, convCount)));
  return [
    heading('工作室', '', button('新建 Bot', newStudioProject, 'primary')),
    rulesProblemCallout(),
    pulseStrip,
    node('div', { class: 'studio-navigation' }, node('div', { class: 'studio-tabs', role: 'group', 'aria-label': '筛选 Bot 类型' }, tabs),
      node('div', { class: 'studio-utilities' }, text('内置工具'),
        node('button', { type: 'button', class: 'button secondary', id: 'builtin-query', onclick: () => openWorkflow() }, '统一询问'),
        button('目录规划下发', dispatchDialog), node('a', { href: '#directories' }, '管理工作目录'))),
    node('div', { class: 'studio-toolbar' }, node('label', { class: 'filter-control' }, '分类', catSelect),
      node('label', { class: 'filter-control' }, '排序', sort), search),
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
      flex(node('h3', {}, result.title), badge(result.action === 'plan' ? '目录规划' : '原会话通知', result.action === 'notify' ? '' : 'dim')),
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
  if (item.bot_kind === 'workflow') { openWorkflowGraph(bot, false); return; }
  openAgentConversation(bot);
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
      convBox.replaceChildren(empty(conversations.length ? '没有匹配的 Bot 会话历史。' : '还没有 Bot 对话记录，点击任意 Agent 或工作流运行后会自动汇总到这里。'));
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

function pauseLabel(reason) {
  return /^(?:迁移验收中[，,]原.+任务保持运行|迁移待切换)$/.test(reason ?? '') ? '待切换到工作台' : '工作台规则已暂停';
}

function describeCron(expr) {
  const daily = expr.trim().match(/^@daily\s+((?:[01]\d|2[0-3]):[0-5]\d(?:,(?:[01]\d|2[0-3]):[0-5]\d)*)$/);
  if (daily) return '每天 ' + [...new Set(daily[1].split(','))].sort().join('、');
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, day, month, weekday] = parts;
  let period;
  if (month === '*' && day === '*') {
    if (weekday === '*') period = '每天';
    else if (weekday === '1-5') period = '周一至周五';
    else if (/^[0-7](,[0-7])*$/.test(weekday)) {
      period = '每' + [...new Set(weekday.split(',').map(d => '周' + '日一二三四五六日'[d]))].join('、');
    }
  } else if (weekday === '*' && /^\d+$/.test(day) && +day >= 1 && +day <= 31) {
    if (month === '*') period = '每月 ' + Number(day) + ' 日';
    else if (/^\d+$/.test(month) && +month >= 1 && +month <= 12) period = '每年 ' + Number(month) + ' 月 ' + Number(day) + ' 日';
  }
  if (!period) return null;
  if (hour === '*') {
    let frequency;
    if (minute === '*') frequency = '每分钟一次';
    else if (/^\d+$/.test(minute) && +minute < 60) frequency = +minute === 0 ? '每小时整点' : '每小时第 ' + Number(minute) + ' 分钟';
    else {
      const step = minute.match(/^\*\/(\d+)$/);
      if (!step || +step[1] < 1 || +step[1] > 59) return null;
      const n = Number(step[1]);
      frequency = 60 % n === 0 ? '每 ' + n + ' 分钟一次'
        : '每小时的 ' + Array.from({ length: Math.ceil(60 / n) }, (_, i) => i * n).join('、') + ' 分';
    }
    return period === '每天' ? frequency : period + '，' + frequency;
  }
  if (!/^\d+$/.test(minute) || +minute >= 60) return null;
  const at = h => String(Number(h)).padStart(2, '0') + ':' + String(Number(minute)).padStart(2, '0');
  if (/^\d+(,\d+)*$/.test(hour)) {
    const hours = [...new Set(hour.split(',').map(Number))].sort((a, b) => a - b);
    if (hours.at(-1) <= 23) return period + ' ' + hours.map(at).join('、');
  }
  const range = hour.match(/^(?:(\d+)-(\d+)|\*)(?:\/(\d+))?$/);
  if (!range) return null;
  const start = Number(range[1] ?? 0), end = Number(range[2] ?? 23), step = Number(range[3] ?? 1);
  if (end > 23 || start > end || step < 1) return null;
  const last = start + Math.floor((end - start) / step) * step;
  if (last === start) return period + ' ' + at(start);
  return period + ' ' + at(start) + '–' + at(last) + '，' + (step === 1 ? '每小时一次' : '每 ' + step + ' 小时一次');
}

function ruleTiming(when, timezone) {
  if (!when?.cron) return ['事件触发', when?.types?.join('、')].filter(Boolean).join(' · ');
  const zoneLabel = timezone === 'Asia/Shanghai' ? '北京时间' : timezone;
  return (describeCron(when.cron) ?? '自定义定时（' + when.cron + '）') + (zoneLabel ? '（' + zoneLabel + '）' : '');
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
  const cron = input('cron', { maxlength: 512, placeholder: '0 7-22 * * *' });
  cron.value = rule?.when?.cron ?? '0 7-22 * * *';
  const cronHint = node('p', { class: 'schedule-preview', 'aria-live': 'polite' });
  function updatePreview() {
    cronHint.textContent = cron.value.trim() ? ruleTiming({ cron: cron.value }, configuration?.timezone) : '请输入运行时间';
  }
  const hourlyMatch = /^(\d{1,2}) (\d{1,2})(?:-(\d{1,2}))? \* \* \*$/.exec(cron.value.trim());
  const intervalMatch = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(cron.value.trim());
  const mode = select([['hourly', '每小时（可设分钟）'], ['interval', '每隔 N 分钟'], ['daily', '每天（可设到分钟）'], ['custom', '自定义（Cron 表达式）']],
    cron.value.trim().startsWith('@daily') ? 'daily' : intervalMatch ? 'interval' : hourlyMatch ? 'hourly' : 'custom', { name: 'mode' });
  // 每小时一次的任务按「起始时间 + 大轮次数量」配置：07:30 起 12 轮 = 07:30…18:30，19:30 结束。
  const pad2 = value => String(value).padStart(2, '0');
  const hourlyStart = pad2(Number(hourlyMatch?.[2] ?? 7)) + ':' + pad2(Number(hourlyMatch?.[1] ?? 0));
  const hourlyRounds = Math.max(1, Number(hourlyMatch?.[3] ?? hourlyMatch?.[2] ?? 7) - Number(hourlyMatch?.[2] ?? 7) + 1);
  const startTime = input('startTime', { type: 'time', value: hourlyStart });
  const rounds = input('rounds', { type: 'number', min: '1', max: '24', step: '1', value: String(hourlyRounds) });
  const hourlyNote = node('p', { class: 'muted' });
  const hourlyField = node('div', { class: 'stack' }, field('起始时间', startTime),
    field('大轮次数量（每小时一次）', rounds), hourlyNote);
  // 时间抖动：每次触发在基准时刻前后浮动这个比例（±10% 即一小时 ±6 分钟），0 表示准时。
  const jitter = input('jitter', { type: 'number', min: '0', max: '50', step: '1',
    value: String(Math.round((rule?.when?.jitter != null ? Number(rule.when.jitter) : 0.1) * 100)) });
  const jitterField = field('时间抖动（%，默认 10，按周期算：一小时 ±6 分钟，0 表示准时）', jitter);
  // 小轮次：一次触发里分几轮做、每轮之间等多久（从上一轮做完算起），以及每轮间隔的抖动。
  const batchRounds = input('batchRounds', { type: 'number', min: '1', max: '100', step: '1',
    value: String(rule?.when?.batch?.rounds ?? 15) });
  const batchEvery = input('batchEvery', { type: 'number', min: '5', max: '3600', step: '1',
    value: String(rule?.when?.batch?.everySeconds ?? 60) });
  const batchJitter = input('batchJitter', { type: 'number', min: '0', max: '50', step: '1',
    value: String(Math.round((rule?.when?.batch?.jitter ?? 0.1) * 100)) });
  const batchField = node('div', { class: 'stack' },
    node('p', { class: 'muted' }, '小轮次：一次触发里分批做几轮、每轮之间等多久（从上一轮做完算起）。不用轮次的任务可以留默认。'),
    field('小轮次数量', batchRounds), field('轮间隔（秒）', batchEvery), field('轮间隔抖动（%）', batchJitter));
  const interval = select([['1', '每 1 分钟'], ['5', '每 5 分钟'], ['10', '每 10 分钟'], ['15', '每 15 分钟'], ['20', '每 20 分钟'], ['30', '每 30 分钟'], ['45', '每 45 分钟']],
    intervalMatch?.[1] ?? '30', { name: 'interval' });
  const intervalField = field('每隔', interval);
  const dailyTimes = input('dailyTimes', { placeholder: '例如 08:30、11:30、15:00', 'aria-label': '每天的运行时间' });
  dailyTimes.value = cron.value.startsWith('@daily ') ? cron.value.slice(7).replaceAll(',', '、') : '';
  const dailyField = field('每天的运行时间，可填多个', dailyTimes);
  const cronNote = node('p', { class: 'muted' }, '0 7-22 * * * = 每天 07:00–22:00，每个整点一次；30 7-22 * * * = 每天 07:30–22:30，每小时一次；*/30 * * * * = 每 30 分钟一次；@daily 09:00 = 每天 09:00 一次。');
  const cronDetails = node('details', {}, node('summary', {}, '自定义时间（Cron 表达式）'), field('Cron 表达式', cron));
  const cronPresets = [
    ['每小时 07:00–22:00', '0 7-22 * * *'],
    ['每小时 07:30–22:30', '30 7-22 * * *'],
    ['每 30 分钟', '*/30 * * * *'],
    ['每 15 分钟', '*/15 * * * *'],
    ['每天 08:30、13:30', '@daily 08:30,13:30'],
    ['每天 09:00', '0 9 * * *'],
    ['周一至周五 09:00', '0 9 * * 1-5']
  ];
  const cronField = node('div', { class: 'stack cron-group' }, field('频率', mode),
    hourlyField, intervalField, dailyField, jitterField, batchField, cronHint, cronNote,
    node('div', { class: 'query-examples', 'aria-label': '常用定时预设' },
      cronPresets.map(([label, expr]) => node('button', { type: 'button', class: 'chip', onclick: () => {
        cron.value = expr;
        const hourly = /^(\d{1,2}) (\d{1,2})(?:-(\d{1,2}))? \* \* \*$/.exec(expr);
        const intervalExpr = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(expr);
        if (expr.startsWith('@daily ')) { mode.value = 'daily'; dailyTimes.value = expr.slice(7).replaceAll(',', '、'); }
        else if (hourly) { mode.value = 'hourly'; startTime.value = pad2(hourly[2]) + ':' + pad2(hourly[1]); rounds.value = String(Number(hourly[3] ?? hourly[2]) - Number(hourly[2]) + 1); }
        else if (intervalExpr) { mode.value = 'interval'; interval.value = intervalExpr[1]; }
        else mode.value = 'custom';
        syncScheduleMode();
      } }, label))),
    cronDetails);
  function syncScheduleMode() {
    const current = mode.value;
    hourlyField.hidden = current !== 'hourly';
    intervalField.hidden = current !== 'interval';
    dailyField.hidden = current !== 'daily';
    cronDetails.hidden = current !== 'custom';
    cronDetails.open = current === 'custom';
    if (current === 'hourly') {
      // 起始时间 + 轮数换成 cron 的小时区间；结束时间只是显示，跟着轮数走。
      const [h, m] = (startTime.value || '07:00').split(':').map(Number);
      const n = Math.max(1, Math.min(24, Number(rounds.value) || 1));
      const last = Math.min(23, h + n - 1);
      cron.value = last === h ? m + ' ' + h + ' * * *' : m + ' ' + h + '-' + last + ' * * *';
      const endMinutes = h * 60 + m + n * 60;
      const day = Math.floor(endMinutes / 1440), end = endMinutes % 1440;
      hourlyNote.textContent = '每天 ' + pad2(h) + ':' + pad2(m) + ' 起，每小时一次，共 ' + n + ' 轮；' +
        pad2(Math.floor(end / 60)) + ':' + pad2(end % 60) + ' 结束' + (day ? '（次日）' : '') +
        (h + n - 1 > 23 ? '；超过当天 24 点，只跑到 23 点' : '');
    } else if (current === 'interval') {
      const n = Number(interval.value);
      cron.value = n === 1 ? '* * * * *' : '*/' + n + ' * * * *';
    } else if (current === 'daily') {
      let times = dailyTimes.value.trim().split(/[、，,\s]+/).filter(Boolean);
      if (!times.length) { times = ['09:00']; dailyTimes.value = '09:00'; }
      cron.value = '@daily ' + times.join(',');
    }
    updatePreview();
  }
  mode.addEventListener('change', syncScheduleMode);
  startTime.addEventListener('change', () => { if (mode.value === 'hourly') syncScheduleMode(); });
  rounds.addEventListener('input', () => { if (mode.value === 'hourly') syncScheduleMode(); });
  interval.addEventListener('change', () => { if (mode.value === 'interval') syncScheduleMode(); });
  dailyTimes.addEventListener('input', () => { if (mode.value === 'daily') syncScheduleMode(); });
  cron.addEventListener('input', updatePreview);
  syncScheduleMode();
  const sources = configuration?.sources ?? ['local'];
  const source = select(sources.map(id => [id, id === 'local' ? '工作台' : id]), rule?.when?.source ?? 'local', { name: 'source' });
  const types = input('types', { placeholder: '例如 topic.new 或 topic.*' });
  types.value = rule?.when?.types?.join(', ') ?? '';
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
    const percent = Number(form.get('jitter'));
    const batchRoundsValue = Number(form.get('batchRounds'));
    const batchEveryValue = Number(form.get('batchEvery'));
    const batchPercent = Number(form.get('batchJitter'));
    const batch = Number.isInteger(batchRoundsValue) && batchRoundsValue >= 1 && batchRoundsValue <= 100 &&
      Number.isInteger(batchEveryValue) && batchEveryValue >= 5 && batchEveryValue <= 3600
      ? { rounds: batchRoundsValue, everySeconds: batchEveryValue,
        jitter: Math.min(Math.max(Number.isFinite(batchPercent) ? batchPercent : 10, 0), 50) / 100 }
      : null;
    const when = form.get('trigger') === 'cron'
      ? { cron: form.get('cron').trim(), ...(Number.isFinite(percent) && percent > 0 ? { jitter: Math.min(percent, 50) / 100 } : {}),
        ...(batch ? { batch } : {}) }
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
      openDialog('删除 Bot', dialogForm('确认删除', [text('删除「' + bot.name + '」及绑定的 ' + bound.length + ' 条规则。运行记录保留。')], async () => {
        const result = await api('/api/studio/delete', { kind, id: bot.id, confirmed: true });
        if (kind === 'workflow') workflowDialog.close();
        await saved('已删除 Bot 和 ' + result.removedRules.length + ' 条绑定规则');
      }));
    }
    openDialog(title,
      bound.length ? node('div', { class: 'list' }, bound.map(rule => {
        const line = lines.get(rule.name);
        const recent = snapshot.state?.runs?.find(run => run.rule === rule.name);
        return row(flex(node('h3', {}, rule.name), badge(line?.paused ? pauseLabel(line.paused.reason) : line ? '已加载' : '已保存')),
          text(ruleTiming(rule.when, snapshot.configuration?.timezone)),
          line?.next && text('下次运行 ' + date(line.next)),
          recent && text('上次运行 · ' + (autoRunState[recent.state] ?? recent.state) + ' · ' + date(recent.createdAt)),
          node('div', { class: 'actions' }, button('编辑规则', () => editAutoRule(rule, kind + '/' + bot.id)),
            recent && button('查看轮次', () => autoloopWhy(recent.id)),
            line && button(line.paused ? '恢复' : '暂停', () => autocontrol('rule', line.paused ? 'resume' : 'pause', rule.name, rule.name)),
            line && !line.paused && (kind === 'workflow' ? button('打开画布', () => openWorkflowGraph(bot, false)) : studioData().canChatBots
              ? button('打开会话', () => openAgentConversation(bot, rule.name))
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
      const { cliInvocation, ...why } = facts && typeof facts === 'object' && !Array.isArray(facts) ? facts : { value: facts };
      const jsonText = JSON.stringify(why, null, 2);
      openDialog(title, node('div', { class: 'auto-facts-wrap' },
        cliInvocation && cliInvocationView(cliInvocation, 'auto/' + id),
        more('auto-facts/' + id, '执行事实', 'JSON',
          node('div', { class: 'actions' }, button('复制 JSON', event => copyText(jsonText, event.target))),
          node('pre', { class: 'preline auto-facts' }, jsonText))));
    }
  } catch (error) { showDialogError(error.message); }
}

function autoRunRow(run) {
  const words = run.summary || run.error;
  const tone = run.stopping ? 'warning' : run.state === 'done' ? 'ok'
    : ['failed', 'unknown'].includes(run.state) ? 'fail' : ['queued', 'claimed'].includes(run.state) ? 'warning' : 'dim';
  return row(flex(node('h3', {}, linkButton('#' + run.id + ' · ' + run.rule, () => autoloopWhy(run.id))),
    badge(run.stopping ? '正在终止' : autoRunState[run.state] ?? run.state, tone)),
  text(date(run.createdAt) + (formatRelative(run.createdAt) ? ' · ' + formatRelative(run.createdAt) : '')),
  words && fold('auto-run/' + run.id, '', words, node('div', {}, text(run.agent, 'muted wrap'), text(words, 'preline'))),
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
    const zone = configuration?.timezone ?? state?.timezone;
    const triggerText = rule ? ruleTiming(rule.when, zone)
      : line?.every && !/^[\d*/,-]/.test(line.every) ? line.every
      : ruleTiming({ cron: line?.every, types: line?.types }, zone);
    const actions = [rule?.botId && button('编辑', () => editAutoRule(rule)),
      line && button('历史', () => autoloopHistory(name)),
      online && line && button(line.paused ? '恢复' : '暂停', () => autocontrol('rule', line.paused ? 'resume' : 'pause', name, name)),
      online && line && !line.paused && (rule?.botKind === 'workflow' && bot ? button('打开画布', () => openWorkflowGraph(bot, false)) : studioData().canChatBots && bot
        ? button('打开会话', () => openAgentConversation(bot, name))
        : button('立即运行', () => autocontrol('rule', 'run', name, name))),
      online && line && !line.paused && line.source !== 'schedule' && button('补跑事件', () => autocontrol('rule', 'replay', name, name, model.resumedRules.get(name)))];
    return row(flex(node('h3', {}, name), badge(line?.paused ? pauseLabel(line.paused.reason) : line ? '已加载' : '已保存', line?.paused ? 'warning' : line ? 'ok' : 'dim')),
      text((bot?.name ?? line?.agent ?? 'Bot') + ' · ' + triggerText),
      line?.next && text('下次运行 ' + date(line.next) + (formatRelative(line.next) ? '（' + formatRelative(line.next) + '）' : '')),
      line?.paused?.until && text('恢复时间 ' + date(line.paused.until)),
      node('div', { class: 'actions' }, actions));
  });
  const cards = state?.cards ?? [];
  const cardRows = cards.map(card => row(flex(node('h3', {}, card.title), badge(card.kind === 'ask' ? '待决定' : '通知', card.kind === 'ask' ? 'warning' : '')),
    card.text && fold('auto-card/' + card.id, '', card.text, text(card.text, 'preline')), node('div', { class: 'actions' },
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
      pausedCount > 0 && node('span', { class: 'kpi-sub' }, pausedCount + ' 条工作台规则未运行')),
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
  rulesProblemCallout(),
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

const pluginStates = { ok: ['可用', ''], disabled: ['已停用', 'dim'], error: ['异常', 'warning'] };
const shortDigest = value => value ? value.slice(0, 12) + '…' : '无';
async function pluginApi(path, payload) {
  const options = payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  const response = await fetch('.' + path, options);
  const json = await response.json();
  if (!response.ok) throw Object.assign(new Error(json.error ?? '请求失败'), { status: response.status, usedBy: json.usedBy });
  return json;
}
async function loadPlugins() {
  try { model.plugins = (await pluginApi('/api/plugins')).plugins; model.pluginError = ''; }
  catch (error) { model.plugins = model.plugins ?? []; model.pluginError = error.message; }
  if (route().page === 'plugins') render();
}
const usageLines = users => users.map(item => text((item.kind === 'workflow' ? '工作流「' + item.name + '」节点 ' + item.node : 'Agent「' + item.name + '」') + ' · ' + item.toolId));
function permissionList(p) {
  const list = (label, values) => text(label + '：' + (values.length ? values.join('；') : '无'), 'preline');
  return node('div', { class: 'plugin-permissions' }, list('读', p.read), list('写', p.write),
    list('联网', p.network.length ? p.network.map(h => h + (p.networkNote ? '（' + p.networkNote + '）' : '')) : []),
    list('子进程', p.spawn));
}
function pluginToolView(tool) {
  const ioLine = (item, kind) => text((kind === 'in' ? '入 ' : '出 ') + item.name + ' · ' + item.type + (item.required ? ' · 必填' : ' · 可选')
    + (item.maxChars ? ' · ≤' + item.maxChars + ' 字' : '') + (item.source && item.source !== 'any' ? ' · 来源 ' + item.source : '')
    + (item.description ? ' — ' + item.description : ''));
  return node('details', { class: 'row plugin-tool' }, node('summary', {}, tool.id + ' · ' + tool.name + ' · ' + (tool.sideEffect ?? '未声明副作用')),
    tool.description && text(tool.description),
    text('超时 ' + Math.round(tool.timeoutMs / 1000) + ' 秒' + (tool.concurrency ? ' · 并发 ' + tool.concurrency : '') + (tool.idempotency ? ' · 幂等 ' + tool.idempotency : '')),
    node('h4', {}, '输入'), tool.inputs.length ? tool.inputs.map(i => ioLine(i, 'in')) : text('无'),
    node('h4', {}, '输出'), tool.outputs.map(o => ioLine(o, 'out')),
    node('h4', {}, '权限（声明，事后检查）'), permissionList(tool.permissions));
}
function packageView(pkg, folded = false) {
  const facts = [text('启动命令：' + pkg.command), text('包根：' + pkg.packageRoot), text('包摘要：' + pkg.digest + '（' + pkg.files.length + ' 个文件）'),
    pkg.env.length > 0 && text('环境变量：' + pkg.env.map(e => typeof e === 'string' ? e : e.name).join('、'))];
  return [folded ? more('', '运行环境', '命令、包根、摘要、环境变量', ...facts) : facts,
    node('details', { class: 'row' }, node('summary', {}, '包内文件 · ' + pkg.files.length), pkg.files.map(f => text(typeof f === 'string' ? f : f.path))),
    pkg.tools.map(pluginToolView)];
}
async function pluginAction(plugin, action) {
  const label = { disable: '停用', enable: '启用', remove: '删除' }[action];
  const payload = action === 'remove' ? { id: plugin.id } : { id: plugin.id, enabled: action === 'enable' };
  const path = action === 'remove' ? '/api/plugins/remove' : '/api/plugins/state';
  const users = plugin.usedBy ?? [];
  if (action === 'enable') {
    await pluginApi(path, { ...payload, confirmed: true });
    notify('已启用 ' + plugin.id); await loadPlugins(); return;
  }
  openDialog(label + '插件 ' + plugin.id,
    text(action === 'remove' ? '删除只移除登记，不会删除插件目录里的文件；以后可以用同一个 plugin.json 重新登记。' : '停用后工作流里的这些工具会显示为不可用，运行到时会失败。'),
    users.length > 0 && node('div', { class: 'callout warning' }, node('strong', {}, '下面这些正在使用这个插件：'), usageLines(users)),
    dialogForm('确认' + label, [
      action === 'remove' && confirmByName('confirmId', plugin.id, '再次确认：输入插件 id「' + plugin.id + '」'),
      users.length > 0 && node('label', { class: 'check' }, input('ack', { type: 'checkbox', required: true }), '我知道上面的工作流会受影响')
    ], async form => {
      if (action === 'remove' && form.get('confirmId') !== plugin.id) throw new Error('输入的插件 id 不一致');
      await pluginApi(path, { ...payload, confirmed: true, acknowledgeUsage: form.get('ack') === 'on' });
      dialog.close(); notify('已' + label + ' ' + plugin.id); await loadPlugins();
    }));
}
function pluginButtons(item, inDialog = false) {
  return node('div', { class: 'actions plugin-card-actions' },
    inDialog && button('重新登记', () => registerPluginDialog(item.manifest)),
    !inDialog && button(item.id === 'clawbot' && item.state === 'ok' ? '微信连接' : '详情', () => pluginDetails(item)),
    item.enabled
      ? button('停用', () => pluginAction(item, 'disable').catch(e => inDialog ? showDialogError(e.message) : notify(e.message, true)))
      : button('启用', () => pluginAction(item, 'enable').catch(e => inDialog ? showDialogError(e.message) : notify(e.message, true))),
    button('删除', () => pluginAction(item, 'remove'), 'danger'));
}
function clawbotSettings() {
  const body = node('div', { class: 'stack', 'aria-live': 'polite' }, text('正在读取微信连接…'));
  const problem = node('div', { role: 'alert' });
  const endpoint = '/api/plugins/clawbot';
  let timer, sequence = 0, rendered;
  const active = () => dialog.open && body.isConnected;

  function show(state) {
    const fingerprint = JSON.stringify(state);
    if (rendered === fingerprint) return;
    rendered = fingerprint;
    const message = {
      loading: '正在读取微信连接…',
      starting: '正在获取微信二维码…',
      scan: '用接收通知的微信账号扫描二维码，在手机上确认。',
      pin: '请输入手机微信显示的绑定验证码。',
      verifying: '正在等待微信确认…',
      failed: state.active ? '微信收发进程未能启动，请重试。' : '绑定未完成，请重新获取二维码。',
      unavailable: '微信 ClawBot 插件不可用，请检查登记状态。'
    }[state.phase] ?? (state.active ? state.running
      ? state.ready ? '已连接，可以接收通知。' : '已绑定，请在微信的 ClawBot 会话里先发一条消息。'
      : '已绑定，收发进程未运行。'
      : state.bound ? '微信连接已失效，请重新扫码。' : '尚未绑定微信。');
    const qr = state.qrRevision && node('img', { class: 'clawbot-qr',
      src: './api/plugins/clawbot/qr?v=' + state.qrRevision, alt: '微信 ClawBot 绑定二维码', width: 224, height: 224 });
    const pin = state.phase === 'pin' && input('pin', { inputmode: 'numeric', autocomplete: 'one-time-code',
      pattern: '[0-9]{4,8}', maxlength: 8, required: true });
    const pinForm = pin && node('form', { class: 'clawbot-pin', onsubmit: event => {
      event.preventDefault();
      const code = pin.value.trim();
      pin.value = '';
      void update({ action: 'pin', pin: code });
    } }, field('绑定验证码', pin), node('button', { type: 'submit', class: 'button primary' }, '确认'));
    const waiting = ['starting', 'scan', 'pin', 'verifying'].includes(state.phase);
    const actionable = ['idle', 'failed'].includes(state.phase);
    body.replaceChildren(...[
      text(message), qr, pinForm,
      waiting && node('div', { class: 'actions' }, button('取消绑定', () => update({ action: 'cancel' }))),
      actionable && !state.active && node('div', { class: 'actions' },
        button(state.bound ? '重新扫码' : '扫码绑定', () => update({ action: 'bind' }), 'primary')),
      actionable && state.active && !state.running && node('div', { class: 'actions' },
        button('启动微信连接', () => update({ action: 'resume' }), 'primary'))
    ].filter(Boolean));
  }

  async function update(payload) {
    if (!active()) return;
    const id = ++sequence;
    clearTimeout(timer);
    if (payload) {
      problem.textContent = '';
      for (const button of body.querySelectorAll('button')) button.disabled = true;
    }
    try {
      const state = await pluginApi(endpoint, payload && { ...payload, confirmed: true });
      if (active() && id === sequence) show(state);
    } catch (error) {
      if (active() && id === sequence) problem.textContent = error.message;
    } finally {
      if (active() && id === sequence) {
        if (payload) for (const button of body.querySelectorAll('button')) button.disabled = false;
        timer = setTimeout(update, 1200);
      }
    }
  }
  setTimeout(update, 0);
  return node('section', { class: 'clawbot-settings stack' }, node('h4', {}, '微信连接'), body, problem);
}
async function pluginDetails(plugin) {
  openDialog('插件详情 · ' + plugin.id, text('正在读取…'));
  let detail;
  try { detail = await pluginApi('/api/plugins/detail?id=' + encodeURIComponent(plugin.id)); }
  catch (error) { return showDialogError(error.message); }
  const [title, tone] = pluginStates[detail.state] ?? [detail.state, 'warning'];
  openDialog('插件详情 · ' + detail.id,
    node('div', { class: 'stack plugin-detail' },
      flex(node('h3', {}, detail.name + ' ' + detail.version), badge(title, tone)),
      pluginButtons(detail, true),
      detail.description && text(detail.description),
      detail.error && node('div', { class: 'callout warning' }, detail.error),
      detail.id === 'clawbot' && detail.state === 'ok' && clawbotSettings(),
      more('', '清单与登记', detail.registeredAt ? '登记 ' + date(detail.registeredAt) : '',
        text('清单：' + detail.manifest),
        text('登记摘要：' + detail.digest + (detail.currentDigest && detail.currentDigest !== detail.digest ? '｜当前包摘要：' + detail.currentDigest : '')),
        detail.registeredAt && text('登记时间：' + date(detail.registeredAt))),
      more('', '使用情况', detail.usedBy.length + ' 处', detail.usedBy.length ? usageLines(detail.usedBy) : text('没有工作流或 Agent 在用')),
      node('h4', {}, '工具 · ' + (detail.package?.tools?.length ?? 0)), detail.package ? packageView(detail.package, true) : text('读不到插件包，无法显示工具'),
      more('', '最近调用', detail.logs.length + ' 条（最多 20 条）', detail.logs.length ? node('div', { class: 'list' }, detail.logs.map(log => node('details', { class: 'row plugin-log' },
        node('summary', {}, node('strong', {}, log.tool),
          badge(log.timedOut ? '超时' : log.exitCode === 0 ? '成功' : '退出码 ' + log.exitCode, log.exitCode === 0 && !log.timedOut ? '' : 'warning'),
          node('span', { class: 'more-meta' }, date(log.at) + ' · ' + (log.durationMs / 1000).toFixed(1) + ' 秒')),
        text('版本 ' + log.version + ' · 轮次 ' + log.runId),
        log.result && text(log.result), log.stderrTail && node('pre', { class: 'preline' }, log.stderrTail)))) : text('还没有调用记录'))
      ));
}
function registerPluginDialog(initial = '') {
  const manifest = input('manifest', { required: true, maxlength: 1000, placeholder: 'D:\\...\\plugin.json' });
  manifest.value = initial;
  const previewBox = node('div', { class: 'stack' });
  openDialog('登记插件', text('只接受本机已有的 plugin.json。先预览权限和包摘要，确认后才写入登记表（写入前自动备份）。'),
    dialogForm('预览', [field('plugin.json 完整路径', manifest), previewBox], async form => {
      const path = String(form.get('manifest')).trim();
      const preview = await pluginApi('/api/plugins/preview', { manifest: path });
      const changeText = { new: '新登记', update: '重新登记（' + (preview.existing?.version ?? '') + ' → ' + preview.version + '）', same: '与已登记版本相同' }[preview.change];
      previewBox.replaceChildren(
        flex(node('h3', {}, preview.name + ' ' + preview.version + ' · ' + preview.id), badge(changeText, preview.change === 'update' ? 'warning' : '')),
        preview.existing && text('已登记摘要：' + preview.existing.digest),
        preview.conflicts.length > 0 && node('div', { class: 'callout warning' }, node('strong', {}, '不能登记：'), preview.conflicts.map(c => text(c))),
        preview.usedBy.length > 0 && node('div', { class: 'callout' }, node('strong', {}, '正在使用这个插件的：'), usageLines(preview.usedBy)),
        packageView(preview),
        !preview.conflicts.length && button('确认登记（摘要 ' + shortDigest(preview.digest) + '）', async () => {
          try {
            await pluginApi('/api/plugins/register', { manifest: preview.manifest, digest: preview.digest, confirmed: true });
            dialog.close(); notify('已登记 ' + preview.id + ' ' + preview.version); await loadPlugins();
          } catch (error) { showDialogError(error.message); }
        }, 'primary'));
    }));
}
function pluginsPage() {
  const list = model.plugins;
  const header = heading('插件', '本机工具插件：登记表 .local/tool-plugins.json',
    button('刷新', loadPlugins), button('登记插件', () => registerPluginDialog(), 'primary'));
  if (!list) return [header, empty(model.pluginError || '正在读取插件…')];
  const okCount = list.filter(item => item.state === 'ok').length;
  const issueCount = list.length - okCount;
  const totalTools = list.reduce((sum, item) => sum + (item.tools?.length ?? 0), 0);
  const kpis = list.length > 0 && node('div', { class: 'kpi-strip compact' },
    node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, '已登记插件'), node('strong', { class: 'kpi-value' }, list.length)),
    node('div', { class: 'kpi-card static is-success' }, node('span', { class: 'kpi-label' }, '可用插件'), node('strong', { class: 'kpi-value' }, okCount)),
    node('div', { class: 'kpi-card static' }, node('span', { class: 'kpi-label' }, '提供工具数'), node('strong', { class: 'kpi-value' }, totalTools)),
    node('div', { class: 'kpi-card static' + (issueCount ? ' is-warning' : '') }, node('span', { class: 'kpi-label' }, '停用或异常'), node('strong', { class: 'kpi-value' }, issueCount)));
  return [header, kpis, model.pluginError ? node('div', { class: 'callout warning' }, model.pluginError) : null,
    panel('已登记插件', list.length ? node('div', { class: 'plugin-list' }, list.map(plugin => {
      const [title, tone] = pluginStates[plugin.state] ?? [plugin.state, 'warning'];
      return node('article', { class: 'plugin-card' },
        node('div', { class: 'plugin-card-head' },
          flex(node('h3', {}, plugin.name + ' · ' + plugin.id), badge(plugin.version || '未知版本', 'dim'), badge(title, tone)),
          pluginButtons(plugin)),
        plugin.description && text(plugin.description, 'muted plugin-description'),
        text('工具 ' + plugin.tools.length + ' 个：' + plugin.tools.join('、') + (plugin.usedBy.length > 0
          ? ' · 使用中：' + plugin.usedBy.map(u => u.name).filter((v, i, a) => a.indexOf(v) === i).join('、') : '')),
        plugin.error && text(plugin.error, 'warning-text'),
        more('plugin/' + plugin.id, '来源与包摘要', '', text('来源：' + plugin.manifest), text('包摘要：' + shortDigest(plugin.digest))));
    })) : empty('还没有登记插件。点「登记插件」输入本机 plugin.json 路径。'))].filter(Boolean);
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
  const stepCard = (num, title, desc, href, linkLabel) => node('article', { class: 'guide-step' },
    node('span', { class: 'guide-step-num' }, num),
    node('div', { class: 'stack' },
      node('h3', {}, title),
      text(desc),
      href && node('div', {}, node('a', { href, class: 'guide-link' }, linkLabel + ' →'))));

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
    heading('使用指南', '快速上手 Agent 工作台：Egg Bot 编排、工作流画布、局部/全局节点、插件管理、多引擎配置与 Autoloop 自动化',
      node('a', { href: '#overview', class: 'button primary' }, '前往工作室')),

    panel('四步快速上手',
      node('div', { class: 'guide-steps' },
        stepCard('01', '确认执行 CLI', '前往「CLI 设置」检查本机的 Codex、Antigravity、DSH、CodeBuddy、Claude Code 和 ZCode。填写启动文件所在的目录可手动指定路径。', '#cli', '打开 CLI 设置'),
        stepCard('02', '用 Egg Bot 或手动建 Bot', '在「工作室」打开 Egg Bot，直接描述想要的结果（如定时汇总、多步内容流程），它会查已有 Bot、工具和本机技能后自动生成；也可右上角「新建 Bot」手动创建。', '#overview', '前往工作室'),
        stepCard('03', '画布编排与字段连线', '点工作流卡片进入画布，点「添加节点」创建局部 Agent、引用全局 Agent 或添加工具节点；拖出连线绑定完整产物或工具输入/输出字段，点顶部「运行」直接执行。', '#overview', '管理工作流'),
        stepCard('04', '插件扩展与定时自动化', '在「插件」页通过本机 plugin.json 预览权限后登记工具插件；在「自动化」或 Bot 定时规则中配置北京时间 Cron / 事件触发与人工答复卡片。', '#plugins', '查看插件管理'))),

    panel('核心功能模块',
      node('div', { class: 'guide-grid' },
        featureCard('工作室', '全局 Agent、工作流与置顶', '工作室混排展示全部全局 Agent、工作流和 Egg Bot，支持按类型筛选、关键词搜索、排序和「置顶到工作室首行」。点 Agent 卡片进入独立对话，点工作流卡片进入画布。', '#overview', '进入工作室'),
        featureCard('Egg Bot', '多轮对话与项目规则约束', '支持连续多轮追问（回答、新建、修改 Agent、给原工作流追加步骤、将局部节点共享为全局）、点「从这里继续」接回历史某轮或开「新话题」。受 config/egg-rules.json 规则约束：定时需有用户原话依据，工具连线须满足字段契约。', '#overview', '打开 Egg Bot'),
        featureCard('工作流画布', 'DAG 局部节点、字段绑定与质量门', '画布内支持自定义局部 Agent（可随时勾选「保存为全局 Agent」复用）、全局引用与工具节点。Agent 间传完整产物 output，工具节点按 inputSpecs/outputSpecs 精确绑定字段；支持质量门（nothing 状态跳过下游且整轮不算失败）及逐轮回看 CLI 原始调用。', '#overview', '打开工作流'),
        featureCard('插件管理', '本机插件预览、登记与审计', '集中管理内置工具（如「麦田 · 保存 X 草稿」）与第三方本机工具插件。登记前预览读写/联网/子进程权限与包摘要，停用或删除前自动展示受影响的工作流清单，详情页留存最近 20 条调用日志与耗时。', '#plugins', '管理插件'),
        featureCard('自动化', 'Autoloop 定时与事件中台', '支持 5 段式 Cron（北京时间）与事件触发；支持立即运行、暂停/自动恢复、补跑事件、终止轮次、查看执行事实与 CLI 调用参数，以及人工答复待决定卡片。修改 Agent 引擎或模型后自动同步绑定规则。', '#autoloop', '打开自动化'),
        featureCard('收件箱与工具', '汇报时间线、统一询问与下发', '「汇报」自动折叠同轮阶段进展，支持展开完整时间线和在线答复待决定汇报；工作室顶部提供只读「统一询问」、「目录规划下发」（支持确认通知 Codex 原会话）与「管理工作目录」。', '#reports', '打开汇报'))),

    panel('执行引擎与容错机制',
      node('div', { class: 'list' },
        engineRow('Codex CLI', '支持按 Agent 或 Egg Bot 选择模型（自动读取本机可用模型列表），支持原生会话续接（resume）、只读沙箱执行以及本机项目会话采集与原会话通知。', '默认引擎'),
        engineRow('Antigravity (AGY)', '使用 Google Antigravity 订阅账号，自动发现订阅内可用模型（Gemini / Claude 等），支持原生多轮续会话（--conversation）与只读模式，无需额外配置 API Key。', 'Google 订阅'),
        engineRow('DSH CLI', '支持 DeepSeek Harness 命令行执行与日志采集；通过 DSH_HOME 指定数据目录（默认 ~/.dsh）。若 Egg Bot 返回格式异常，服务端会自动纠偏重试一次。', 'DeepSeek'),
        engineRow('CodeBuddy 和 Claude Code', '可以选择本机已登录的 CLI 运行 Agent、画布节点和定时任务，支持继续原 CLI 会话。', '本机 CLI'),
        engineRow('ZCode（智谱）', '使用本机已登录的 ZCode CLI 运行 Agent、画布节点和定时任务，可继续原 CLI 会话。桌面版安装目录或 PATH 均可发现启动文件；模型按「模型$推理档位」选择，留空为 GLM-5.4 的最高档 max。在 CLI 设置的智谱卡片点「网页登录」完成授权。', '智谱 GLM'),
        engineRow('Grok CLI（xAI）', '使用本机已登录的 Grok Build CLI 运行 Agent、画布节点和定时任务，可继续原 CLI 会话。默认在 ~/.grok/bin 或 PATH 中发现启动文件，模型留空为官方默认。在 CLI 设置的 Grok 卡片点「登录」完成授权。', 'xAI'),
        engineRow('会话自动容错', '旧会话无法续接时，工作台可用最近 5 轮已完成的问答开启新会话。', '连续对话'))),

    panel('常用配置与常见问题（FAQ）',
      node('div', { class: 'stack' },
        faqItem('有哪些提升效率的快捷键与隐藏技巧？', '• 全局命令面板：随时按 Cmd + K（Windows/Linux 按 Ctrl + K）快速搜索并跳转任意 Bot、工作流画布、插件、页面或工作目录\\n• 双主题切换：点击右上角 ☾ / ☀ 一键在日间瓷白与深空炭黑模式间切换，偏好自动记住\\n• 会话工具栏：Bot 会话支持 Ctrl/Cmd + Enter 快捷发送、会话内搜索与来源筛选、日期分组、失败一键重试和导出 Markdown (.md)\\n• 工作流画布：底部悬浮栏支持缩放、居中与一键「自动排版」，有未保存更改时关闭会触发二次确认防误触'),
        faqItem('局部 Agent 和全局 Agent 有什么区别？', '• 局部 Agent：定义只属于当前工作流画布，不会出现在工作室总列表，适合某条流程专属的中间步骤（如特定写稿规范）；在节点「编辑」中勾选「保存为全局 Agent」并保存工作流即可提升为全局复用。\n• 全局 Agent：显示在工作室列表，可独立对话、单独绑定定时规则，也可被多张工作流画布重复引用，且每个画布节点按各自节点编号保留独立运行历史。'),
        faqItem('工作流连线的字段绑定规则是什么？', '• 下游是普通 Agent（无 toolId）：连线必须绑定完整产物 output，上游无需为此定义命名输出字段。\n• 下游是工具节点：上游须按该工具 inputSpecs 声明的字段名、类型与格式要求定义输出字段并逐项连线。\n• 上游是工具节点、下游是 Agent：连线应绑定工具 outputSpecs 声明的具体字段（可绑多项），不要绑完整产物 output。'),
        faqItem('什么是工作流「质量门」（nothing 状态）？', '当上游 Agent 判定本轮没有符合条件的新内容需要继续处理时，可返回 nothing 状态：该节点视为正常结束，依赖它的下游节点标注「已跳过：上游判定本轮不继续」，整轮不记为失败（Autoloop 读作「无新结果」）。真实故障仍应使用 blocked 状态。'),
        faqItem('常用 Cron 定时表达式示例（北京时间）', '• 每小时整点：0 * * * *\n• 每隔 30 分钟：*/30 * * * *\n• 每天上午 09:00：0 9 * * *\n• 工作日（周一至周五）18:30：30 18 * * 1-5\n• 每周一上午 10:00：0 10 * * 1\n提示：若通过 Egg Bot 创建定时任务，请在描述中明确写出频率（如「每天早上 9 点」），规则校验要求定时有明确原话依据。'),
        faqItem('如何登记或更新一个本机工具插件？', '1. 进入左侧「插件」页面，点击「登记插件」；\n2. 输入本机已存在的 plugin.json 绝对路径，先点「预览」核对工具清单、输入输出字段、声明权限（读/写/联网/子进程）和包摘要；\n3. 确认无误后提交登记（写入前自动备份原登记表）。若插件文件有改动，可在插件详情点「重新登记」更新摘要。'),
        faqItem('如何让外部 Agent 主动向工作台上报进展？', '打开「工作室 → 管理工作目录」进入对应目录，复制地址栏 #directories/ 后的目录 ID 作为 projectId，准备 UTF-8 JSON 后执行：\nnode scripts/report.mjs submit report.json\n支持 kind：stage（阶段进展）、blocked（阻塞）、decision（待决定）、finished（结束汇报）。若为 decision，随后可执行 node scripts/report.mjs answer <agent> <eventId> 读回人工答复。')))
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
$('#theme-toggle')?.addEventListener('click', toggleTheme);

function openCommandPalette() {
  if (!cmdkDialog) return;
  if (cmdkDialog.open) { cmdkDialog.close(); return; }
  const { agents, workflows, canChatBots, canEditWorkflowGraph } = studioData();
  const actions = [
    { group: '快捷操作', title: '新建 Agent', sub: '创建可跨工作流复用的全局 Agent', badge: '新建', run: () => editStudioAgent() },
    { group: '快捷操作', title: '新建工作流', sub: '在可视化画布上编排多节点 DAG', badge: '画布', run: () => editStudioWorkflow() },
    { group: '快捷操作', title: '打开 Egg Bot', sub: '多轮对话创建或调整 Agent 与工作流', badge: '助手', run: () => openEggBot() },
    { group: '快捷操作', title: '统一询问', sub: '多目录只读汇总与来源核对', badge: '工具', run: () => openWorkflow() },
    { group: '快捷操作', title: '新建下发', sub: '写入目录规划或通知 Codex 原会话', badge: '下发', run: () => dispatchDialog() },
    { group: '快捷操作', title: '同步来源', sub: '重新采集本机 Codex / DSH / Grok 会话记录', badge: '同步', run: () => $('#sync')?.click() },
    { group: '快捷操作', title: currentTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式', sub: '在日间瓷白和深空炭黑主题之间切换', badge: '外观', run: () => toggleTheme() },
    ...agents.map(agent => ({
      group: '工作室 Bot',
      title: agent.name,
      sub: agent.description || (agent.builtin ? '内置创建助手' : '全局 Agent'),
      badge: agent.builtin ? 'Egg Bot' : (agent.model || eggCliLabel(agent.cli)),
      run: () => agent.builtin ? openEggBot() : canChatBots ? openAgentConversation(agent) : openStudioAgent(agent)
    })),
    ...workflows.map(flow => ({
      group: '工作室 Bot',
      title: flow.name,
      sub: flow.description || flow.agentNodes.map(a => a.name).join(' → ') || '可视化工作流',
      badge: '工作流 · ' + (flow.graph?.nodes?.length ?? flow.agentNodes?.length ?? 0),
      run: () => canEditWorkflowGraph ? openWorkflowGraph(flow, false) : openWorkflow({ id: flow.id })
    })),
    { group: '页面导航', title: '工作室', sub: '管理 Agent、工作流与 Egg Bot', badge: '#overview', run: () => { location.hash = '#overview'; } },
    ...(model.desk.autoloop ? [{ group: '页面导航', title: '自动化', sub: 'Cron 定时规则、事件触发与执行轮次', badge: '#autoloop', run: () => { location.hash = '#autoloop'; } }] : []),
    { group: '页面导航', title: '汇报收件箱', sub: '查看 KPI 分诊、阶段时间线与待决定卡片', badge: '#reports', run: () => { location.hash = '#reports'; } },
    { group: '页面导航', title: '历史中心', sub: '搜索统一询问与全部 Bot 会话历史', badge: '#runs', run: () => { location.hash = '#runs'; } },
    { group: '页面导航', title: '下发记录', sub: '查看规划与通知回执状态', badge: '#dispatch', run: () => { location.hash = '#dispatch'; } },
    { group: '页面导航', title: '插件管理', sub: '预览权限、登记本机 plugin.json 与查看调用日志', badge: '#plugins', run: () => { location.hash = '#plugins'; } },
    { group: '页面导航', title: '工作目录', sub: '管理已登记的本机项目目录', badge: '#directories', run: () => { location.hash = '#directories'; } },
    { group: '页面导航', title: 'CLI 设置', sub: '检查 Codex / Antigravity / DSH / ZCode 引擎状态', badge: '#cli', run: () => { location.hash = '#cli'; } },
    { group: '页面导航', title: '使用指南', sub: '快速上手、字段契约、质量门与快捷键', badge: '#guide', run: () => { location.hash = '#guide'; } },
    ...model.desk.projects.slice(0, 12).map(project => ({
      group: '工作目录',
      title: project.name,
      sub: project.cwd,
      badge: '目录',
      run: () => { location.hash = directoryHref(project.id); }
    }))
  ];

  const queryInput = input('cmdk', { type: 'search', class: 'cmdk-input', 'aria-label': '全局命令搜索', placeholder: '输入关键词搜索 Bot、工作流、插件、页面或目录…' });
  const listEl = node('div', { class: 'cmdk-list', role: 'listbox' });
  let selectedIndex = 0, visibleItems = [];

  function execute(item) { cmdkDialog.close(); item.run(); }
  function drawList() {
    const term = queryInput.value.trim().toLocaleLowerCase();
    visibleItems = actions.filter(item => !term
      || (item.title + ' ' + item.sub + ' ' + item.group + ' ' + item.badge).toLocaleLowerCase().includes(term));
    if (selectedIndex >= visibleItems.length) selectedIndex = Math.max(0, visibleItems.length - 1);
    if (!visibleItems.length) { listEl.replaceChildren(empty('没有匹配的命令或 Bot。')); return; }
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
          type: 'button', role: 'option',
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
    if (event.key === 'ArrowDown') { event.preventDefault(); if (visibleItems.length) { selectedIndex = (selectedIndex + 1) % visibleItems.length; updateHighlight(); } }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (visibleItems.length) { selectedIndex = (selectedIndex - 1 + visibleItems.length) % visibleItems.length; updateHighlight(); } }
    else if (event.key === 'Enter' && visibleItems[selectedIndex]) { event.preventDefault(); execute(visibleItems[selectedIndex]); }
  });
  drawList();
  cmdkDialog.replaceChildren(
    node('div', { class: 'cmdk-box' },
      node('div', { class: 'cmdk-head' },
        node('span', { class: 'cmdk-icon', 'aria-hidden': 'true' }, '⌘'),
        queryInput,
        node('button', { type: 'button', class: 'cmdk-esc', onclick: () => cmdkDialog.close() }, 'ESC')),
      listEl,
      node('div', { class: 'cmdk-foot' }, node('span', {}, '↑ ↓ 选择'), node('span', {}, '↵ 执行'), node('span', {}, 'ESC 关闭'))));
  cmdkDialog.showModal();
  queryInput.focus?.();
}

$('#cmdk-trigger')?.addEventListener('click', openCommandPalette);
cmdkDialog?.addEventListener('click', event => { if (event.target === cmdkDialog) cmdkDialog.close(); });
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
  const sidebarStatus = $('#sidebar-status');
  if (sidebarStatus) {
    const cliChoices = eggData().choices ?? [];
    const cliReady = cliChoices.filter(c => c.available).length;
    sidebarStatus.replaceChildren(
      node('a', { href: '#cli', class: 'sidebar-status-row', title: '查看 CLI 执行引擎状态' },
        node('span', { class: 'sidebar-status-dot' + (cliReady > 0 ? ' is-ok' : ''), 'aria-hidden': 'true' }),
        node('span', {}, 'CLI 引擎'),
        node('strong', {}, cliReady + '/' + cliChoices.length)),
      model.desk.autoloop && node('a', { href: '#autoloop', class: 'sidebar-status-row', title: '查看 Autoloop 自动化状态' },
        node('span', { class: 'sidebar-status-dot is-accent', 'aria-hidden': 'true' }),
        node('span', {}, 'Autoloop'),
        node('strong', {}, (studioData().botRules?.length ?? 0) + ' 规则')));
  }
  if (!model.loaded) return view.replaceChildren(empty(model.loadError || '正在读取本机工作台…'));
  const content = { overview, reports: inbox, directories: () => directoriesPage(id), runs: runsPage,
    dispatch: dispatchPage, cli: cliSettingsPage, autoloop: autoloopPage, plugins: pluginsPage, guide: guidePage }[page]();
  view.replaceChildren(...content.filter(Boolean));
  if (workflowDialog.open && !model.editingGraph) renderWorkflow();
}
$('#sync').addEventListener('click', async () => {
  if (model.syncing) return;
  model.syncing = true; notify(''); render();
  try { model.desk = await api('/api/sync', {}); model.loaded = true; notify('来源已同步，可在工作室查看覆盖范围。'); }
  catch (error) { notify(error.message, true); }
  finally { model.syncing = false; render(); }
});
async function showCurrentPage() {
  if (!model.loaded) {
    try {
      await load();
      if (model.desk.queries[0]) model.result = await api('/api/query?id=' + encodeURIComponent(model.desk.queries[0].id));
    } catch (error) { model.loadError = error.message; }
  }
  if (location.hash.startsWith('#reply/')) return;
  render();
  if (model.loaded && location.hash === '#egg') {
    history.replaceState(history.state, '', '#overview');
    openEggBot();
  }
  if (route().page === 'autoloop') void loadAutoloop();
  if (route().page === 'plugins') void loadPlugins();
}
window.addEventListener('hashchange', () => {
  if (openXReplyLink()) return;
  if (dialog.open) dialog.close();
  if (workflowDialog.open) workflowDialog.close();
  if (cmdkDialog?.open) cmdkDialog.close();
  notify('');
  void showCurrentPage();
});
workflowDialog.addEventListener('close', () => {
  model.editingGraph = false;
  if (route().page === 'overview' && model.workflowId)
    [...document.querySelectorAll('[data-studio-id]')].find(card => card.getAttribute('data-studio-id') === model.workflowId)?.focus();
});
if (document.body?.matches('.integrated-agent-entry') && window.top === window &&
    !location.hash.startsWith('#reply/') && ['127.0.0.1','localhost'].includes(location.hostname)) {
  location.replace('/p#/agents' + (location.hash ? '/' + location.hash.slice(1) : ''));
} else if (!openXReplyLink()) await showCurrentPage();
setInterval(async () => {
  if (!model.loaded || document.hidden || location.hash.startsWith('#reply/') || model.querying || model.syncing || dialog.open || workflowDialog.open || cmdkDialog?.open) return;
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
