const NODE_W = 240;
const NODE_H = 104;
const PORT_Y = 52;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.6;
const GRID_STEP = 10;

const svgEl = (tag, attrs = {}) => {
  const el = typeof document.createElementNS === 'function'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v));
  }
  return el;
};

const snap = value => Math.max(0, Math.min(4000, Math.round(value / GRID_STEP) * GRID_STEP));

const cliBadgeShort = (cli, eggCliLabel) => {
  if (cli === 'agy') return 'AGY';
  if (cli === 'codex') return 'Codex';
  if (cli === 'dsh') return 'DSH';
  return eggCliLabel(cli).replace(' CLI', '');
};

const cliTone = agent => {
  if (!agent) return 'codex';
  if (agent.cli === 'agy') return 'agy';
  if (agent.cli === 'dsh' || agent.provider === 'dsh') return 'dsh';
  return 'codex';
};

export function openWorkflowStudio(workflow, deps) {
  const {
    api, node, select, field, input, button, linkButton, text, badge,
    eggCliLabel, chatRichBody, newId, notify, load, render,
    botRulesDialog, confirmDeleteBot, openEggBot, editStudioAgent,
    studioData, model, workflowDialog, workflowContent, dialog
  } = deps;

  if (dialog.open) dialog.close();
  const agents = studioData().agents.filter(agent => !agent.builtin);
  const byId = new Map(agents.map(agent => [agent.id, agent]));

  let currentWorkflowMeta = workflow ? { id: workflow.id, updated_at: workflow.updated_at } : null;
  const graph = structuredClone(workflow?.graph ?? { nodes: [], edges: [] });
  const nodes = graph.nodes;
  let selected = nodes[0]?.id ?? null;
  let dirty = false;

  // Viewport transform (pan & zoom)
  const vp = { x: 0, y: 0, zoom: 1 };
  let showMinimap = true;
  let drawerTab = 'inspector'; // 'inspector' | 'run'

  // Undo / Redo stack
  const undoStack = [];
  const redoStack = [];
  function snapshotState() {
    undoStack.push(JSON.stringify({ nodes: graph.nodes, edges: graph.edges, selected }));
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    dirty = true;
    updateHeaderMeta();
  }
  function applySnapshot(raw) {
    const parsed = JSON.parse(raw);
    graph.nodes.splice(0, graph.nodes.length, ...parsed.nodes);
    graph.edges = parsed.edges;
    selected = parsed.selected;
    dirty = true;
    renderGraph();
  }
  function undo() {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify({ nodes: graph.nodes, edges: graph.edges, selected }));
    applySnapshot(undoStack.pop());
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify({ nodes: graph.nodes, edges: graph.edges, selected }));
    applySnapshot(redoStack.pop());
  }

  // Live Test-Run state
  const runState = {
    active: false,
    runId: null,
    prompt: '',
    nodeMap: new Map(), // nodeId -> { id, name, state, output }
    finalText: '',
    error: '',
    timer: null
  };

  // Interaction states
  let dragNode = null;
  let dragPan = null;
  let connecting = null; // { fromId, x, y, targetId }
  let quickMenu = null; // { x, y, sourceId }

  const nodeName = item => item.name || byId.get(item.agentId)?.name || '原 Agent';
  const tilePosition = (tile, item) => {
    tile.style.left = item.x + 'px';
    tile.style.top = item.y + 'px';
  };

  function wouldCycle(from, to) {
    if (from === to) return true;
    const reachable = new Set([to]);
    const queue = [to];
    for (const id of queue) {
      for (const edge of graph.edges) {
        if (edge.from === id && !reachable.has(edge.to)) {
          reachable.add(edge.to);
          queue.push(edge.to);
        }
      }
    }
    return reachable.has(from);
  }

  function addEdge(from, to) {
    if (!from || !to || from === to) return false;
    if (graph.edges.some(edge => edge.from === from && edge.to === to)) return false;
    if (wouldCycle(from, to)) {
      showError('这条连线会形成循环，已阻止连接。');
      return false;
    }
    hideError();
    snapshotState();
    graph.edges.push({ from, to });
    renderGraph();
    return true;
  }

  function removeEdge(from, to) {
    const before = graph.edges.length;
    if (!before) return;
    snapshotState();
    graph.edges = graph.edges.filter(edge => !(edge.from === from && edge.to === to));
    renderGraph();
  }

  function addNode(agentId, coords, connectFromId = null) {
    if (!agentId) {
      showError('请先选择一个要添加的 Agent。');
      return null;
    }
    if (nodes.length >= 20) {
      showError('单个工作流最多支持 20 个节点。');
      return null;
    }
    hideError();
    snapshotState();
    const index = nodes.length;
    const x = coords ? snap(coords.x) : 48 + (index % 3) * 280;
    const y = coords ? snap(coords.y) : 48 + Math.floor(index / 3) * 148;
    const item = { id: newId(), name: '', agentId, instructions: '', x, y };
    nodes.push(item);
    if (connectFromId && nodes.some(n => n.id === connectFromId)) {
      graph.edges.push({ from: connectFromId, to: item.id });
    }
    selected = item.id;
    renderGraph();
    return item;
  }

  function duplicateNode(item) {
    if (nodes.length >= 20) { showError('单个工作流最多支持 20 个节点。'); return; }
    snapshotState();
    const copy = {
      id: newId(),
      name: item.name ? item.name + ' 副本' : '',
      agentId: item.agentId,
      instructions: item.instructions ?? '',
      x: snap(item.x + 36),
      y: snap(item.y + 36)
    };
    nodes.push(copy);
    selected = copy.id;
    renderGraph();
  }

  function deleteNode(item) {
    snapshotState();
    const idx = nodes.indexOf(item);
    if (idx !== -1) nodes.splice(idx, 1);
    graph.edges = graph.edges.filter(edge => edge.from !== item.id && edge.to !== item.id);
    if (selected === item.id) selected = nodes[0]?.id ?? null;
    renderGraph();
  }

  function autoLayout() {
    if (!nodes.length) return;
    snapshotState();
    const incoming = new Map(nodes.map(item => [item.id, []]));
    for (const edge of graph.edges) incoming.get(edge.to)?.push(edge.from);
    const depth = new Map();
    const resolveDepth = (id, visiting = new Set()) => {
      if (depth.has(id)) return depth.get(id);
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const parents = incoming.get(id) ?? [];
      const level = parents.length ? Math.max(...parents.map(parent => resolveDepth(parent, visiting) + 1)) : 0;
      depth.set(id, level);
      return level;
    };
    const columns = new Map();
    for (const item of nodes) {
      const col = resolveDepth(item.id);
      if (!columns.has(col)) columns.set(col, []);
      columns.get(col).push(item);
    }
    const maxRows = Math.max(1, ...[...columns.values()].map(g => g.length));
    const totalHeight = maxRows * 144;
    for (const [col, group] of columns.entries()) {
      const colHeight = group.length * 144;
      const offsetY = Math.max(40, Math.round((totalHeight - colHeight) / 2) + 40);
      group.forEach((item, rowIndex) => {
        item.x = 56 + col * 308;
        item.y = offsetY + rowIndex * 144;
      });
    }
    renderGraph();
    fitView();
  }

  function applyTemplate(kind) {
    if (!agents.length) {
      showError('请先新建至少一个全局 Agent，再套用模板。');
      return;
    }
    hideError();
    snapshotState();
    nodes.length = 0;
    graph.edges = [];
    const pick = index => agents[index % agents.length];
    if (kind === 'linear') {
      const a = pick(0), b = pick(1);
      const n1 = { id: newId(), name: '阶段一 · 调研分析', agentId: a.id, instructions: '拆解核心问题，收集关键信息并列出要点。', x: 64, y: 120 };
      const n2 = { id: newId(), name: '阶段二 · 结论汇总', agentId: b.id, instructions: '结合上游分析结果，提炼清晰结论与可执行下一步建议。', x: 384, y: 120 };
      nodes.push(n1, n2);
      graph.edges.push({ from: n1.id, to: n2.id });
      if (!name.value.trim()) name.value = '调研与总结工作流';
      selected = n1.id;
    } else if (kind === 'parallel') {
      const a = pick(0), b = pick(1), c = pick(2);
      const n1 = { id: newId(), name: '视角 A · 深度拆解', agentId: a.id, instructions: '从方案可行性与技术细节角度进行分析。', x: 64, y: 56 };
      const n2 = { id: newId(), name: '视角 B · 风险评审', agentId: b.id, instructions: '从潜在风险、边界条件和用户体验角度提出挑战。', x: 64, y: 204 };
      const n3 = { id: newId(), name: '最终汇总决策', agentId: c.id, instructions: '综合两位专家的并行意见，输出平衡且可落地的最终方案。', x: 404, y: 130 };
      nodes.push(n1, n2, n3);
      graph.edges.push({ from: n1.id, to: n3.id }, { from: n2.id, to: n3.id });
      if (!name.value.trim()) name.value = '多视角并行评审工作流';
      selected = n3.id;
    }
    renderGraph();
    fitView();
  }

  // DOM References
  const name = input('name', { required: true, maxlength: 100, class: 'wf-title-input', placeholder: '输入工作流名称…', 'aria-label': '工作流名称' });
  name.value = workflow?.name ?? '';
  name.addEventListener('input', () => {
    dirty = true;
    const titleEl = workflowContent.querySelector('#workflow-title');
    if (titleEl) titleEl.textContent = name.value.trim() || '新建工作流';
    updateHeaderMeta();
  });

  const description = node('textarea', { name: 'description', maxlength: 600, rows: 2, placeholder: '可选：补充这个工作流的适用场景或目标' });
  description.value = workflow?.description ?? '';
  description.addEventListener('input', () => { dirty = true; updateHeaderMeta(); });

  const error = node('p', { class: 'form-error wf-error', role: 'alert', hidden: true });
  const showError = msg => { error.textContent = msg; error.hidden = false; };
  const hideError = () => { error.hidden = true; error.textContent = ''; };

  const metaBadge = node('span', { class: 'workflow-meta' });
  const dirtyBadge = node('span', { class: 'wf-dirty-dot', hidden: true, title: '有未保存的改动' }, '未保存');
  const zoomReadout = node('span', { class: 'wf-zoom-readout' }, '100%');
  const undoBtn = node('button', { type: 'button', class: 'wf-dock-btn', title: '撤销 (Ctrl/Cmd+Z)', onclick: undo }, '撤销');
  const redoBtn = node('button', { type: 'button', class: 'wf-dock-btn', title: '重做 (Ctrl/Cmd+Shift+Z)', onclick: redo }, '重做');

  function updateHeaderMeta() {
    metaBadge.textContent = nodes.length + ' 节点 · ' + graph.edges.length + ' 连线';
    dirtyBadge.hidden = !dirty;
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
  }

  // Canvas elements
  const stage = node('div', { class: 'wf-stage' });
  const plane = node('div', { class: 'graph-plane wf-plane' });
  const edgeSvg = svgEl('svg', { class: 'wf-edges', 'aria-hidden': 'true' });
  const edgeDeleteLayer = node('div', { class: 'wf-edge-controls' });
  const cards = node('div', { class: 'graph-nodes' });
  const emptyOverlay = node('div', { class: 'wf-empty-overlay', hidden: true });
  const quickPopover = node('div', { class: 'wf-quick-popover', hidden: true });
  const minimap = node('div', { class: 'wf-minimap', 'aria-label': '画布小地图' });
  const minimapCanvas = node('div', { class: 'wf-minimap-body' });
  minimap.append(minimapCanvas);

  plane.append(edgeSvg, cards, edgeDeleteLayer);
  stage.append(plane, emptyOverlay, quickPopover, minimap);

  function applyViewport() {
    plane.style.transform = `translate(${Math.round(vp.x)}px, ${Math.round(vp.y)}px) scale(${vp.zoom})`;
    stage.style.backgroundPosition = `${Math.round(vp.x)}px ${Math.round(vp.y)}px`;
    stage.style.backgroundSize = `${Math.round(20 * vp.zoom)}px ${Math.round(20 * vp.zoom)}px`;
    zoomReadout.textContent = Math.round(vp.zoom * 100) + '%';
    renderMinimap();
  }

  function setZoom(nextZoom, pivotClientX, pivotClientY) {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoom.toFixed(2))));
    if (typeof stage.getBoundingClientRect === 'function' && pivotClientX !== undefined) {
      const rect = stage.getBoundingClientRect();
      const px = pivotClientX - rect.left;
      const py = pivotClientY - rect.top;
      const worldX = (px - vp.x) / vp.zoom;
      const worldY = (py - vp.y) / vp.zoom;
      vp.zoom = clamped;
      vp.x = px - worldX * vp.zoom;
      vp.y = py - worldY * vp.zoom;
    } else {
      vp.zoom = clamped;
    }
    applyViewport();
  }

  function fitView() {
    if (!nodes.length || typeof stage.getBoundingClientRect !== 'function') {
      vp.x = 0; vp.y = 0; vp.zoom = 1;
      applyViewport();
      return;
    }
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const minX = Math.min(...nodes.map(n => n.x));
    const minY = Math.min(...nodes.map(n => n.y));
    const maxX = Math.max(...nodes.map(n => n.x + NODE_W));
    const maxY = Math.max(...nodes.map(n => n.y + NODE_H));
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(140, maxY - minY);
    const pad = 72;
    const scale = Math.max(0.55, Math.min(1.08, (rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH));
    vp.zoom = Number(scale.toFixed(2));
    vp.x = (rect.width - contentW * vp.zoom) / 2 - minX * vp.zoom;
    vp.y = (rect.height - contentH * vp.zoom) / 2 - minY * vp.zoom;
    applyViewport();
  }

  function clientToWorld(clientX, clientY) {
    if (typeof stage.getBoundingClientRect !== 'function') return { x: 40, y: 40 };
    const rect = stage.getBoundingClientRect();
    return {
      x: (clientX - rect.left - vp.x) / vp.zoom,
      y: (clientY - rect.top - vp.y) / vp.zoom
    };
  }

  function closeQuickMenu() {
    quickMenu = null;
    quickPopover.hidden = true;
    quickPopover.replaceChildren();
  }

  function openQuickMenu(worldX, worldY, sourceId = null) {
    if (!agents.length) {
      showError('还没有可用的全局 Agent，请先创建一个 Agent。');
      return;
    }
    quickMenu = { x: worldX, y: worldY, sourceId };
    const search = input('wf-quick-search', { type: 'search', placeholder: '搜索要接入的 Agent…', class: 'wf-quick-search' });
    const list = node('div', { class: 'wf-quick-list' });
    const drawList = () => {
      const q = search.value.trim().toLocaleLowerCase();
      const matched = agents.filter(a => !q || (a.name + ' ' + (a.model || '') + ' ' + eggCliLabel(a.cli)).toLocaleLowerCase().includes(q));
      list.replaceChildren(...(matched.length ? matched.map(a =>
        node('button', { type: 'button', class: 'wf-quick-item', onclick: () => {
          const placed = addNode(a.id, { x: worldX, y: worldY }, sourceId);
          closeQuickMenu();
          if (placed) drawEdges();
        } },
        node('span', { class: `bot-avatar avatar-${cliTone(a)} wf-mini-avatar`, 'aria-hidden': 'true' }),
        node('span', { class: 'wf-quick-info' },
          node('strong', {}, a.name),
          node('small', {}, cliBadgeShort(a.cli, eggCliLabel) + (a.model ? ' · ' + a.model : ''))))
      ) : [text('没有匹配的 Agent')]));
    };
    search.addEventListener('input', drawList);
    drawList();
    quickPopover.replaceChildren(
      node('div', { class: 'wf-quick-head' },
        node('strong', {}, sourceId ? '添加下游节点并连线' : '添加节点到画布'),
        node('button', { type: 'button', class: 'wf-quick-close', onclick: closeQuickMenu, 'aria-label': '关闭选择' }, '×')),
      search, list);
    const sx = Math.max(12, Math.min((stage.clientWidth || 720) - 252, vp.x + worldX * vp.zoom));
    const sy = Math.max(12, Math.min((stage.clientHeight || 480) - 260, vp.y + worldY * vp.zoom));
    quickPopover.style.left = sx + 'px';
    quickPopover.style.top = sy + 'px';
    quickPopover.hidden = false;
    search.focus();
  }

  function drawEdges() {
    const width = Math.max(1600, ...nodes.map(n => n.x + NODE_W + 260), connecting ? connecting.x + 200 : 0);
    const height = Math.max(960, ...nodes.map(n => n.y + NODE_H + 260), connecting ? connecting.y + 200 : 0);
    edgeSvg.setAttribute('width', width);
    edgeSvg.setAttribute('height', height);
    edgeSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const defs = svgEl('defs');
    const makeMarker = (id, fill) => {
      const m = svgEl('marker', { id, viewBox: '0 0 10 10', refX: '8.5', refY: '5', markerWidth: '6.5', markerHeight: '6.5', orient: 'auto-start-reverse' });
      m.append(svgEl('path', { d: 'M 0 1.2 L 9.2 5 L 0 8.8 z', fill }));
      return m;
    };
    defs.append(
      makeMarker('wf-arrow-default', '#64748b'),
      makeMarker('wf-arrow-active', '#3b5bfd'),
      makeMarker('wf-arrow-done', '#10b981'),
      makeMarker('wf-arrow-fail', '#ef4444')
    );

    const children = [defs];
    const controls = [];
    const byNode = new Map(nodes.map(n => [n.id, n]));

    for (const edge of graph.edges) {
      const src = byNode.get(edge.from);
      const dst = byNode.get(edge.to);
      if (!src || !dst) continue;
      const x1 = src.x + NODE_W;
      const y1 = src.y + PORT_Y;
      const x2 = dst.x;
      const y2 = dst.y + PORT_Y;
      const bend = Math.max(54, Math.min(180, Math.abs(x2 - x1) * 0.48 + (x2 < x1 ? 65 : 0)));
      const d = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;

      const srcStatus = runState.nodeMap.get(src.id)?.state;
      const dstStatus = runState.nodeMap.get(dst.id)?.state;
      let edgeClass = 'wf-edge-path';
      let marker = 'url(#wf-arrow-default)';
      if (srcStatus === 'failed' || dstStatus === 'failed') {
        edgeClass += ' is-failed';
        marker = 'url(#wf-arrow-fail)';
      } else if (srcStatus === 'finished' && dstStatus === 'running') {
        edgeClass += ' is-flowing';
        marker = 'url(#wf-arrow-active)';
      } else if (srcStatus === 'finished' && dstStatus === 'finished') {
        edgeClass += ' is-done';
        marker = 'url(#wf-arrow-done)';
      } else if (src.id === selected || dst.id === selected) {
        edgeClass += ' is-highlighted';
        marker = 'url(#wf-arrow-active)';
      }

      children.push(svgEl('path', { d, class: edgeClass, 'marker-end': marker }));

      // Cubic Bezier midpoint (t = 0.5)
      const mx = 0.125 * x1 + 0.375 * (x1 + bend) + 0.375 * (x2 - bend) + 0.125 * x2;
      const my = 0.125 * y1 + 0.375 * y1 + 0.375 * y2 + 0.125 * y2;
      const del = node('button', {
        type: 'button',
        class: 'wf-edge-del' + (src.id === selected || dst.id === selected ? ' is-visible' : ''),
        title: `断开 ${nodeName(src)} → ${nodeName(dst)}`,
        'aria-label': `断开 ${nodeName(src)} 到 ${nodeName(dst)}`,
        onclick: event => { event.stopPropagation(); removeEdge(edge.from, edge.to); }
      }, '×');
      del.style.left = Math.round(mx) + 'px';
      del.style.top = Math.round(my) + 'px';
      controls.push(del);
    }

    if (connecting) {
      const src = byNode.get(connecting.fromId);
      if (src) {
        const x1 = src.x + NODE_W;
        const y1 = src.y + PORT_Y;
        const x2 = connecting.x;
        const y2 = connecting.y;
        const bend = Math.max(48, Math.abs(x2 - x1) * 0.45);
        const d = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
        children.push(svgEl('path', { d, class: 'wf-edge-preview', 'marker-end': 'url(#wf-arrow-active)' }));
      }
    }

    edgeSvg.replaceChildren(...children);
    edgeDeleteLayer.replaceChildren(...controls);
  }

  function renderMinimap() {
    minimap.hidden = !showMinimap || !nodes.length;
    if (minimap.hidden) return;
    const minX = Math.min(0, ...nodes.map(n => n.x)) - 40;
    const minY = Math.min(0, ...nodes.map(n => n.y)) - 40;
    const maxX = Math.max(900, ...nodes.map(n => n.x + NODE_W)) + 40;
    const maxY = Math.max(540, ...nodes.map(n => n.y + NODE_H)) + 40;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const mapW = 160;
    const mapH = 102;
    const scale = Math.min(mapW / spanX, mapH / spanY);

    const dots = nodes.map(item => {
      const ref = byId.get(item.agentId);
      const box = node('span', { class: `wf-mm-node tone-${cliTone(ref)}` + (item.id === selected ? ' is-selected' : '') });
      box.style.left = Math.round((item.x - minX) * scale) + 'px';
      box.style.top = Math.round((item.y - minY) * scale) + 'px';
      box.style.width = Math.max(10, Math.round(NODE_W * scale)) + 'px';
      box.style.height = Math.max(6, Math.round(NODE_H * scale)) + 'px';
      return box;
    });

    if (typeof stage.getBoundingClientRect === 'function') {
      const rect = stage.getBoundingClientRect();
      if (rect.width && rect.height) {
        const vx = (-vp.x / vp.zoom - minX) * scale;
        const vy = (-vp.y / vp.zoom - minY) * scale;
        const vw = (rect.width / vp.zoom) * scale;
        const vh = (rect.height / vp.zoom) * scale;
        const frame = node('span', { class: 'wf-mm-viewport' });
        frame.style.left = Math.max(0, Math.round(vx)) + 'px';
        frame.style.top = Math.max(0, Math.round(vy)) + 'px';
        frame.style.width = Math.min(mapW, Math.max(16, Math.round(vw))) + 'px';
        frame.style.height = Math.min(mapH, Math.max(12, Math.round(vh))) + 'px';
        dots.push(frame);
      }
    }
    minimapCanvas.replaceChildren(...dots);
  }

  minimap.addEventListener('pointerdown', event => {
    if (event.button !== 0 || typeof minimap.getBoundingClientRect !== 'function' || !nodes.length) return;
    const mRect = minimap.getBoundingClientRect();
    const sRect = stage.getBoundingClientRect();
    const minX = Math.min(0, ...nodes.map(n => n.x)) - 40;
    const minY = Math.min(0, ...nodes.map(n => n.y)) - 40;
    const maxX = Math.max(900, ...nodes.map(n => n.x + NODE_W)) + 40;
    const maxY = Math.max(540, ...nodes.map(n => n.y + NODE_H)) + 40;
    const scale = Math.min(160 / Math.max(1, maxX - minX), 102 / Math.max(1, maxY - minY));
    const targetWorldX = minX + (event.clientX - mRect.left) / scale;
    const targetWorldY = minY + (event.clientY - mRect.top) / scale;
    vp.x = sRect.width / 2 - targetWorldX * vp.zoom;
    vp.y = sRect.height / 2 - targetWorldY * vp.zoom;
    applyViewport();
  });

  function updateMagneticTarget(worldX, worldY) {
    if (!connecting) return;
    let best = null;
    let bestDist = 34;
    for (const candidate of nodes) {
      if (candidate.id === connecting.fromId) continue;
      const px = candidate.x;
      const py = candidate.y + PORT_Y;
      const dist = Math.hypot(worldX - px, worldY - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    for (const port of cards.querySelectorAll?.('.wf-port-in') ?? []) {
      port.classList?.toggle?.('is-valid-target', false);
      port.classList?.toggle?.('is-invalid-target', false);
    }
    if (best) {
      const invalid = wouldCycle(connecting.fromId, best.id)
        || graph.edges.some(e => e.from === connecting.fromId && e.to === best.id);
      const portEl = cards.querySelector?.(`[data-node-id="${best.id}"] .wf-port-in`);
      portEl?.classList?.toggle?.(invalid ? 'is-invalid-target' : 'is-valid-target', true);
      if (!invalid) {
        connecting.targetId = best.id;
        connecting.x = best.x;
        connecting.y = best.y + PORT_Y;
        return;
      }
    }
    connecting.targetId = null;
    connecting.x = worldX;
    connecting.y = worldY;
  }

  // Canvas Pan & Wheel Zoom & Drop from Palette
  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (event.target === stage || event.target === plane || event.target === edgeSvg) {
      closeQuickMenu();
      dragPan = { id: event.pointerId, startX: event.clientX, startY: event.clientY, origX: vp.x, origY: vp.y };
      stage.classList?.toggle?.('is-panning', true);
      stage.setPointerCapture?.(event.pointerId);
    }
  });
  stage.addEventListener('pointermove', event => {
    if (dragPan && dragPan.id === event.pointerId) {
      vp.x = dragPan.origX + (event.clientX - dragPan.startX);
      vp.y = dragPan.origY + (event.clientY - dragPan.startY);
      applyViewport();
      return;
    }
    if (connecting) {
      const world = clientToWorld(event.clientX, event.clientY);
      updateMagneticTarget(world.x, world.y);
      drawEdges();
    }
  });
  stage.addEventListener('pointerup', event => {
    if (dragPan && dragPan.id === event.pointerId) {
      dragPan = null;
      stage.classList?.toggle?.('is-panning', false);
    }
    if (connecting) {
      const conn = connecting;
      connecting = null;
      stage.classList?.toggle?.('is-connecting', false);
      for (const port of cards.querySelectorAll?.('.wf-port-in') ?? []) {
        port.classList?.toggle?.('is-valid-target', false);
        port.classList?.toggle?.('is-invalid-target', false);
      }
      if (conn.targetId) {
        addEdge(conn.fromId, conn.targetId);
      } else {
        // Drop wire on blank canvas -> open quick-add menu right there!
        const src = nodes.find(n => n.id === conn.fromId);
        const dist = src ? Math.hypot(conn.x - (src.x + NODE_W), conn.y - (src.y + PORT_Y)) : 0;
        drawEdges();
        if (dist > 36) openQuickMenu(Math.max(16, conn.x), Math.max(16, conn.y - PORT_Y), conn.fromId);
      }
    }
  });

  stage.addEventListener('wheel', event => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.09 : 0.92;
    setZoom(vp.zoom * factor, event.clientX, event.clientY);
  }, { passive: false });

  stage.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  stage.addEventListener('drop', event => {
    event.preventDefault();
    const agentId = event.dataTransfer?.getData('text/plain');
    if (!agentId || !byId.has(agentId)) return;
    const world = clientToWorld(event.clientX, event.clientY);
    addNode(agentId, { x: world.x - NODE_W / 2, y: world.y - NODE_H / 2 });
  });

  // Right Drawer (Inspector + Live Test Run)
  const drawer = node('aside', { class: 'graph-settings wf-drawer' });
  const drawerTabs = node('div', { class: 'wf-drawer-tabs' });
  const inspector = node('section', { class: 'graph-inspector stack', 'aria-label': '选中节点' });
  const runPanel = node('section', { class: 'wf-run-panel stack', 'aria-label': '画布试运行', hidden: true });
  const drawerBody = node('div', { class: 'wf-drawer-body stack' }, inspector, runPanel);
  drawer.append(drawerTabs, error, drawerBody);

  function renderDrawerTabs() {
    drawerTabs.replaceChildren(
      node('button', { type: 'button', class: 'wf-drawer-tab' + (drawerTab === 'inspector' ? ' is-active' : ''),
        onclick: () => { drawerTab = 'inspector'; renderDrawerMode(); } }, '节点与配置'),
      node('button', { type: 'button', class: 'wf-drawer-tab' + (drawerTab === 'run' ? ' is-active' : ''),
        onclick: () => { drawerTab = 'run'; renderDrawerMode(); } },
      '试运行', runState.active && node('span', { class: 'wf-live-dot', 'aria-hidden': 'true' }))
    );
  }

  function renderDrawerMode() {
    renderDrawerTabs();
    inspector.hidden = drawerTab !== 'inspector';
    runPanel.hidden = drawerTab !== 'run';
    if (drawerTab === 'run') renderRunPanel();
  }

  function renderInspector() {
    const item = nodes.find(n => n.id === selected);
    if (!item) {
      inspector.replaceChildren(
        node('div', { class: 'wf-inspector-section stack' },
          node('h3', {}, '工作流概览'),
          field('工作流说明', description),
          text('点击画布中任意节点可配置其名称、任务提示词与上下游连线；或直接从节点右侧端口拖拽连线。'))
      );
      return;
    }
    const ref = byId.get(item.agentId);
    const nickname = input('node-name', { maxlength: 100, placeholder: ref?.name ?? '' });
    nickname.value = item.name;
    nickname.addEventListener('input', () => {
      item.name = nickname.value.trim();
      dirty = true;
      updateHeaderMeta();
      const tileLabel = cards.querySelector('[data-graph-id="' + item.id + '"] .graph-node-title')
        ?? cards.querySelector('[data-graph-id="' + item.id + '"]');
      if (tileLabel) tileLabel.textContent = nodeName(item);
    });

    const instructions = node('textarea', { name: 'node-instructions', rows: 4, maxlength: 500,
      placeholder: '告诉这个节点拿到上游输出后要做什么…' });
    instructions.value = item.instructions ?? '';
    instructions.addEventListener('input', () => {
      item.instructions = instructions.value.trim();
      dirty = true;
      updateHeaderMeta();
      const preview = cards.querySelector('[data-graph-id="' + item.id + '"] .wf-node-preview');
      if (preview) preview.textContent = item.instructions || (ref?.description || '未设置专属节点任务');
    });

    const taskHints = [
      ['提炼要点', '结合输入信息，提炼 3-5 条核心结论与关键数据。'],
      ['批判评审', '严格审查上游方案的潜在风险、遗漏项与改进建议。'],
      ['整合输出', '汇总所有上游节点输出，整理成结构清晰、可直接执行的最终方案。']
    ];

    const incoming = graph.edges.filter(edge => edge.to === item.id);
    const options = nodes.filter(other => other.id !== item.id && !incoming.some(edge => edge.from === other.id));
    const predecessor = select([['', '选择上游节点'], ...options.map(other => [other.id, nodeName(other)])], '', { 'aria-label': '上游节点' });

    const liveNodeResult = runState.nodeMap.get(item.id);
    const stateLabel = { waiting: '等待上游', running: '执行中', finished: '已完成', failed: '失败', skipped: '已跳过' };

    const controls = [
      node('div', { class: 'wf-inspector-node-head' },
        node('span', { class: `bot-avatar avatar-${cliTone(ref)} wf-mini-avatar`, 'aria-hidden': 'true' }),
        node('div', { class: 'wf-inspector-node-meta' },
          node('h3', {}, nodeName(item)),
          node('span', { class: 'muted' }, (ref ? eggCliLabel(ref.cli) : 'Agent') + (ref?.model ? ' · ' + ref.model : ''))),
        node('div', { class: 'wf-inspector-node-btns' },
          node('button', { type: 'button', class: 'wf-icon-btn', title: '复制节点', onclick: () => duplicateNode(item) }, '复制'),
          node('button', { type: 'button', class: 'wf-icon-btn is-danger', title: '删除节点', onclick: () => deleteNode(item) }, '删除'))),
      field('节点名称', nickname),
      field('节点任务', instructions),
      node('div', { class: 'query-examples', 'aria-label': '任务提示模板' },
        taskHints.map(([label, sample]) => node('button', { type: 'button', class: 'chip', onclick: () => {
          instructions.value = sample;
          item.instructions = sample;
          dirty = true;
          updateHeaderMeta();
          renderGraph();
        } }, label))),
      node('div', { class: 'wf-inspector-block stack' },
        node('h4', {}, '上游连线（也可直接在画布端口拖拽）'),
        incoming.length ? node('div', { class: 'wf-edge-chips' }, incoming.map(edge => {
          const fromNode = nodes.find(other => other.id === edge.from);
          return node('span', { class: 'wf-edge-chip' },
            node('span', {}, nodeName(fromNode)),
            node('button', { type: 'button', onclick: () => removeEdge(edge.from, edge.to), 'aria-label': '移除连线' }, '×'));
        })) : text('当前为起点节点（无上游输入）'),
        options.length > 0 && node('div', { class: 'actions graph-add' }, predecessor,
          button('连接', () => {
            if (!predecessor.value) return;
            addEdge(predecessor.value, item.id);
          }))),
      liveNodeResult && node('div', { class: 'wf-inspector-block stack' },
        node('div', { class: 'row-label' },
          node('h4', {}, '本轮试运行输出'),
          badge(stateLabel[liveNodeResult.state] ?? liveNodeResult.state,
            liveNodeResult.state === 'finished' ? 'success' : liveNodeResult.state === 'failed' ? 'fail' : liveNodeResult.state === 'running' ? '' : 'dim')),
        liveNodeResult.output ? node('div', { class: 'wf-trace-output' }, ...chatRichBody(liveNodeResult.output)) : text('等待节点输出…')),
      node('details', { class: 'wf-inspector-workflow-desc' },
        node('summary', {}, '工作流整体说明'),
        node('div', { class: 'detail' }, field('说明', description)))
    ];
    inspector.replaceChildren(...controls.filter(Boolean));
  }

  // Save helper (reused by both Save button and Inline Test-Run)
  async function persistWorkflow({ closeAfter = false } = {}) {
    const trimmedName = name.value.trim();
    if (!trimmedName) {
      showError('请先在顶部输入工作流名称。');
      name.focus();
      return null;
    }
    hideError();
    const payload = {
      name: trimmedName,
      description: description.value.trim(),
      graph,
      ...(currentWorkflowMeta ? { id: currentWorkflowMeta.id, revision: currentWorkflowMeta.updated_at } : {})
    };
    const savedFlow = await api('/api/studio/workflows', payload);
    currentWorkflowMeta = { id: savedFlow.id, updated_at: savedFlow.updated_at };
    model.workflowId = savedFlow.id;
    dirty = false;
    model.studioKind = 'workflow';
    model.studioSearch = '';
    updateHeaderMeta();
    if (closeAfter) {
      clearTimeout(runState.timer);
      workflowDialog.close();
      await load();
      render();
      notify('工作流已保存');
    } else {
      await load();
    }
    return savedFlow;
  }

  // Live Test-Run Panel & Poller
  const runPromptInput = node('textarea', {
    rows: 3, maxlength: 2000, placeholder: '输入一句测试任务，点击下方按钮立即在画布上观察各节点实时运行…'
  });
  runPromptInput.addEventListener('input', () => { runState.prompt = runPromptInput.value; });

  async function pollRunTrace() {
    clearTimeout(runState.timer);
    if (!workflowDialog.open || !runState.runId || !currentWorkflowMeta) return;
    try {
      const [{ nodes: stageNodes }, conv] = await Promise.all([
        api('/api/studio/workflow-nodes?' + new URLSearchParams({ id: currentWorkflowMeta.id, run: runState.runId + '/bot' })),
        api('/api/studio/conversation?' + new URLSearchParams({ kind: 'workflow', id: currentWorkflowMeta.id }))
      ]);
      runState.nodeMap.clear();
      for (const item of stageNodes ?? []) runState.nodeMap.set(item.id, item);
      const botMsg = (conv.messages ?? []).find(m => m.id === runState.runId + '/bot');
      if (botMsg && botMsg.state !== 'running') {
        runState.active = false;
        runState.finalText = botMsg.text || botMsg.error || '';
        if (botMsg.state === 'failed' && !runState.finalText) runState.error = '工作流执行失败，请检查各节点输出。';
      }
      renderGraph();
      renderRunPanel();
      if (runState.active) runState.timer = setTimeout(pollRunTrace, 1300);
    } catch (err) {
      runState.error = err.message;
      runState.active = false;
      renderRunPanel();
    }
  }

  async function startTestRun() {
    if (runState.active) return;
    const textPrompt = runPromptInput.value.trim();
    if (!textPrompt) { runState.error = '请输入测试任务内容。'; renderRunPanel(); runPromptInput.focus(); return; }
    if (!nodes.length) { runState.error = '请先在画布中添加至少一个节点。'; renderRunPanel(); return; }
    runState.error = '';
    runState.finalText = '';
    runState.nodeMap.clear();
    runState.active = true;
    renderRunPanel();
    try {
      const savedFlow = await persistWorkflow({ closeAfter: false });
      if (!savedFlow) { runState.active = false; renderRunPanel(); return; }
      const id = newId();
      runState.runId = id;
      for (const item of nodes) runState.nodeMap.set(item.id, { id: item.id, name: nodeName(item), state: 'waiting', output: '' });
      renderGraph();
      await api('/api/studio/conversation', { kind: 'workflow', botId: savedFlow.id, id, prompt: textPrompt, background: true });
      renderRunPanel();
      void pollRunTrace();
    } catch (err) {
      runState.active = false;
      runState.error = err.message;
      renderRunPanel();
    }
  }

  runPromptInput.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void startTestRun();
    }
  });

  function renderRunPanel() {
    const stateLabel = { waiting: '等待上游', running: '执行中', finished: '已完成', failed: '失败', skipped: '已跳过' };
    const startBtn = node('button', { type: 'button', class: 'button primary', disabled: runState.active, onclick: startTestRun },
      runState.active ? '正在实时执行…' : (dirty || !currentWorkflowMeta ? '保存并试运行' : '开始试运行'));
    const stepsList = [...runState.nodeMap.values()];
    runPanel.replaceChildren(
      text('在画布内直接试运行工作流：节点将实时高亮当前状态，连线显示数据流向。'),
      field('测试输入（Ctrl/Cmd + Enter 启动）', runPromptInput),
      node('div', { class: 'actions' }, startBtn),
      runState.error && node('p', { class: 'form-error', role: 'alert' }, runState.error),
      stepsList.length > 0 && node('div', { class: 'stack wf-trace-list' },
        node('h4', {}, '节点实时轨迹'),
        ...stepsList.map(step => node('button', {
          type: 'button',
          class: 'wf-trace-item is-' + step.state + (selected === step.id ? ' is-selected' : ''),
          onclick: () => { selected = step.id; drawerTab = 'inspector'; renderGraph(); renderDrawerMode(); }
        },
        node('div', { class: 'row-label' },
          node('strong', {}, step.name),
          badge(stateLabel[step.state] ?? step.state,
            step.state === 'finished' ? 'success' : step.state === 'failed' ? 'fail' : step.state === 'running' ? '' : 'dim')),
        step.output && node('p', { class: 'muted wf-trace-snippet' }, step.output.slice(0, 120))))),
      runState.finalText && node('div', { class: 'wf-trace-final stack' },
        node('h4', {}, '最终汇总结果'),
        ...chatRichBody(runState.finalText))
    );
  }

  // Render Nodes & Empty State
  function renderGraph() {
    updateHeaderMeta();
    const isEmpty = nodes.length === 0;
    emptyOverlay.hidden = !isEmpty;
    if (isEmpty) {
      emptyOverlay.replaceChildren(node('div', { class: 'wf-empty-card stack' },
        node('h3', {}, agents.length ? '3 秒开启你的多模型工作流' : '先创建一个全局 Agent'),
        text(agents.length
          ? '可以直接从左侧把 Agent 拖进画布，或选择下方快捷模板立即起步：'
          : '工作流由全局 Agent 节点编排而成，先创建至少一个 Agent 即可开始。'),
        agents.length ? node('div', { class: 'wf-template-grid' },
          node('button', { type: 'button', class: 'wf-template-card', onclick: () => applyTemplate('linear') },
            node('strong', {}, '串行接力 · 研究 → 总结'),
            node('span', {}, '两阶段流水线，适合资料分析后提炼结论')),
          node('button', { type: 'button', class: 'wf-template-card', onclick: () => applyTemplate('parallel') },
            node('strong', {}, '并行评审 · 多视角 → 汇合'),
            node('span', {}, '双分支并行输出，再交由汇总节点统一拍板')),
          node('button', { type: 'button', class: 'wf-template-card', onclick: () => { workflowDialog.close(); openEggBot(); } },
            node('strong', {}, 'Egg Bot 一句话自动生成'),
            node('span', {}, '用自然语言描述目标，由 AI 自动搭建整张工作流')))
          : node('div', { class: 'actions' }, button('立即新建 Agent', () => { workflowDialog.close(); editStudioAgent(); }, 'primary'))));
    }

    const stateLabel = { waiting: '等待', running: '运行中', finished: '已完成', failed: '失败', skipped: '跳过' };

    cards.replaceChildren(...nodes.map(item => {
      const ref = byId.get(item.agentId);
      const tone = cliTone(ref);
      const live = runState.nodeMap.get(item.id);
      const liveClass = live ? ' is-state-' + live.state : '';

      const tile = node('article', {
        class: `graph-node wf-node tone-${tone}` + (item.id === selected ? ' is-selected' : '') + liveClass,
        'data-node-id': item.id
      });

      const handle = node('button', {
        type: 'button',
        class: 'graph-handle',
        'aria-label': '移动 ' + nodeName(item),
        title: '拖动节点，或选中后用方向键微调',
        onkeydown: event => {
          const delta = { ArrowUp: [0, -20], ArrowDown: [0, 20], ArrowLeft: [-20, 0], ArrowRight: [20, 0] }[event.key];
          if (delta) {
            event.preventDefault();
            item.x = Math.max(0, Math.min(4000, item.x + delta[0]));
            item.y = Math.max(0, Math.min(4000, item.y + delta[1]));
            dirty = true;
            tilePosition(tile, item);
            drawEdges();
            renderMinimap();
            updateHeaderMeta();
          }
        }
      }, '⋮⋮');

      // Smooth whole-card drag (on pointerdown anywhere on card except ports/action buttons)
      let moved = false;
      const startDrag = event => {
        if (event.button !== 0) return;
        if (event.target?.closest?.('.wf-port, .wf-quick-add, .wf-node-del')) return;
        closeQuickMenu();
        moved = false;
        dragNode = {
          id: event.pointerId,
          item,
          tile,
          startClientX: event.clientX,
          startClientY: event.clientY,
          origX: item.x,
          origY: item.y,
          savedUndo: false
        };
        tile.setPointerCapture?.(event.pointerId);
      };
      tile.addEventListener('pointerdown', startDrag);
      tile.addEventListener('pointermove', event => {
        if (!dragNode || dragNode.id !== event.pointerId || dragNode.item !== item) return;
        const dx = (event.clientX - dragNode.startClientX) / vp.zoom;
        const dy = (event.clientY - dragNode.startClientY) / vp.zoom;
        if (!moved && Math.hypot(dx, dy) > 4) {
          moved = true;
          if (!dragNode.savedUndo) { snapshotState(); dragNode.savedUndo = true; }
          tile.classList?.toggle?.('is-dragging', true);
        }
        if (moved) {
          item.x = snap(dragNode.origX + dx);
          item.y = snap(dragNode.origY + dy);
          tilePosition(tile, item);
          drawEdges();
          renderMinimap();
        }
      });
      const endDrag = event => {
        if (dragNode && dragNode.id === event.pointerId) {
          dragNode = null;
          tile.classList?.toggle?.('is-dragging', false);
        }
      };
      tile.addEventListener('pointerup', endDrag);
      tile.addEventListener('lostpointercapture', endDrag);

      // Magnetic Input Port (left)
      const portIn = node('button', {
        type: 'button',
        class: 'wf-port wf-port-in',
        title: '拖入上游连线到此端口',
        'aria-label': '输入端口 ' + nodeName(item),
        onpointerenter: () => {
          if (!connecting || connecting.fromId === item.id) return;
          const invalid = wouldCycle(connecting.fromId, item.id);
          portIn.classList?.toggle?.('is-valid-target', !invalid);
          portIn.classList?.toggle?.('is-invalid-target', invalid);
          if (!invalid) connecting.targetId = item.id;
        },
        onpointerleave: () => {
          portIn.classList?.toggle?.('is-valid-target', false);
          portIn.classList?.toggle?.('is-invalid-target', false);
          if (connecting?.targetId === item.id) connecting.targetId = null;
        }
      });

      // Magnetic Output Port (right) - drag to connect!
      const portOut = node('button', {
        type: 'button',
        class: 'wf-port wf-port-out',
        title: '按住拖出连线（松手在空白处可快速新建下游节点）',
        'aria-label': '输出端口 ' + nodeName(item),
        onpointerdown: event => {
          if (event.button !== 0) return;
          event.stopPropagation();
          closeQuickMenu();
          connecting = { fromId: item.id, x: item.x + NODE_W + 24, y: item.y + PORT_Y, targetId: null };
          stage.classList?.toggle?.('is-connecting', true);
          stage.setPointerCapture?.(event.pointerId);
          drawEdges();
        }
      });

      // Floating "+" Quick-Add Next Node button
      const quickAdd = node('button', {
        type: 'button',
        class: 'wf-quick-add',
        title: '快捷添加下游节点并自动连线',
        'aria-label': '为 ' + nodeName(item) + ' 添加下游节点',
        onclick: event => {
          event.stopPropagation();
          openQuickMenu(item.x + NODE_W + 76, item.y, item.id);
        }
      }, '+');

      const mainButton = node('button', {
        type: 'button',
        class: 'graph-node-name wf-node-main',
        'data-graph-id': item.id,
        'aria-pressed': String(item.id === selected),
        onclick: () => {
          if (moved) return;
          selected = item.id;
          drawerTab = 'inspector';
          renderGraph();
          renderDrawerMode();
        }
      },
      node('div', { class: 'wf-node-head' },
        node('span', { class: `bot-avatar avatar-${tone} wf-node-avatar`, 'aria-hidden': 'true' }),
        node('span', { class: 'graph-node-title' }, nodeName(item)),
        live && node('span', { class: 'wf-node-live-pill is-' + live.state }, stateLabel[live.state] ?? live.state)),
      node('div', { class: 'wf-node-tags' },
        node('span', { class: 'wf-node-cli' }, cliBadgeShort(ref?.cli ?? 'codex', eggCliLabel)),
        ref?.model && node('span', { class: 'wf-node-model' }, ref.model)),
      node('span', { class: 'wf-node-preview' }, item.instructions || ref?.description || '点击右侧配置本节点任务…'));

      const quickDel = node('button', {
        type: 'button',
        class: 'wf-node-del',
        title: '删除节点',
        'aria-label': '删除节点 ' + nodeName(item),
        onclick: event => { event.stopPropagation(); deleteNode(item); }
      }, '×');

      tile.append(portIn, mainButton, handle, quickDel, portOut, quickAdd);
      tilePosition(tile, item);
      return tile;
    }));

    drawEdges();
    renderInspector();
    renderMinimap();
  }

  // Left Visual Agent Palette + Accessible Quick-Add Bar
  const paletteSelect = select([['', '选择 Agent'], ...agents.map(agent => [agent.id, agent.name])], '', { 'aria-label': '要添加的 Agent' });
  const paletteSearch = input('palette-search', { type: 'search', placeholder: '搜索 Agent…', class: 'wf-palette-search', 'aria-label': '搜索 Agent 组件库' });
  const paletteList = node('div', { class: 'wf-palette-list' });

  function renderPalette() {
    const q = paletteSearch.value.trim().toLocaleLowerCase();
    const matched = agents.filter(a => !q || (a.name + ' ' + (a.model || '') + ' ' + eggCliLabel(a.cli)).toLocaleLowerCase().includes(q));
    paletteList.replaceChildren(...(matched.length ? matched.map(a => {
      const card = node('div', {
        class: `wf-palette-item tone-${cliTone(a)}`,
        draggable: 'true',
        role: 'button',
        tabindex: '0',
        title: '点击添加，或拖拽到画布任意位置',
        onclick: () => addNode(a.id),
        onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); addNode(a.id); } }
      },
      node('span', { class: `bot-avatar avatar-${cliTone(a)} wf-mini-avatar`, 'aria-hidden': 'true' }),
      node('div', { class: 'wf-palette-info' },
        node('strong', {}, a.name),
        node('small', {}, cliBadgeShort(a.cli, eggCliLabel) + (a.model ? ' · ' + a.model : ''))),
      node('span', { class: 'wf-palette-plus', 'aria-hidden': 'true' }, '+'));
      card.addEventListener('dragstart', event => {
        event.dataTransfer?.setData('text/plain', a.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      });
      return card;
    }) : [emptyOrNote(agents.length ? '无匹配 Agent' : '暂无全局 Agent')]));
  }
  const emptyOrNote = msg => node('p', { class: 'muted wf-palette-empty' }, msg);
  paletteSearch.addEventListener('input', renderPalette);
  renderPalette();

  const paletteDock = node('aside', { class: 'wf-palette', 'aria-label': 'Agent 组件库' },
    node('div', { class: 'wf-palette-head' },
      node('strong', {}, 'Agent 组件库'),
      node('span', { class: 'wf-palette-hint' }, '拖入或点击')),
    paletteSearch,
    paletteList,
    node('div', { class: 'wf-palette-quick graph-add' },
      paletteSelect,
      button('添加节点', () => { addNode(paletteSelect.value); })),
    node('div', { class: 'wf-palette-foot' },
      linkButton('+ 新建全局 Agent', () => { workflowDialog.close(); editStudioAgent(); })));

  // Bottom Floating Glass Control Dock
  const minimapToggle = node('button', {
    type: 'button', class: 'wf-dock-btn is-active', title: '显示/隐藏小地图',
    onclick: () => {
      showMinimap = !showMinimap;
      minimapToggle.classList?.toggle?.('is-active', showMinimap);
      renderMinimap();
    }
  }, '小地图');

  const dock = node('div', { class: 'wf-dock', 'aria-label': '画布控制栏' },
    node('div', { class: 'wf-dock-group' },
      node('button', { type: 'button', class: 'wf-dock-btn', title: '缩小', onclick: () => setZoom(vp.zoom - 0.15) }, '−'),
      node('button', { type: 'button', class: 'wf-dock-btn wf-dock-zoom', title: '重置缩放 100%', onclick: () => setZoom(1) }, zoomReadout),
      node('button', { type: 'button', class: 'wf-dock-btn', title: '放大', onclick: () => setZoom(vp.zoom + 0.15) }, '+')),
    node('span', { class: 'wf-dock-sep', 'aria-hidden': 'true' }),
    node('div', { class: 'wf-dock-group' },
      node('button', { type: 'button', class: 'wf-dock-btn', title: '自适应居中', onclick: fitView }, '居中'),
      node('button', { type: 'button', class: 'wf-dock-btn', title: '按上下游依赖自动整齐排版', onclick: autoLayout }, '自动排版'),
      undoBtn, redoBtn, minimapToggle));

  // Top Bar
  const save = node('button', { type: 'submit', class: 'button primary' }, '保存工作流');
  const testRunTopBtn = node('button', {
    type: 'button',
    class: 'button wf-run-btn',
    onclick: () => {
      drawerTab = 'run';
      renderDrawerMode();
      runPromptInput.focus();
    }
  }, '试运行');

  let confirmCloseTimer = null;
  let armedClose = false;
  const closeBtn = node('button', {
    type: 'button',
    class: 'button secondary',
    onclick: () => {
      if (dirty && !armedClose) {
        armedClose = true;
        closeBtn.textContent = '未保存 · 再次点击关闭';
        closeBtn.classList?.toggle?.('wf-close-confirm', true);
        clearTimeout(confirmCloseTimer);
        confirmCloseTimer = setTimeout(() => {
          armedClose = false;
          closeBtn.textContent = '关闭';
          closeBtn.classList?.toggle?.('wf-close-confirm', false);
        }, 3500);
        return;
      }
      clearTimeout(confirmCloseTimer);
      clearTimeout(runState.timer);
      workflowDialog.close();
    }
  }, '关闭');

  const form = node('form', {
    class: 'graph-form wf-studio-form',
    onsubmit: async event => {
      event.preventDefault();
      save.disabled = true;
      try { await persistWorkflow({ closeAfter: true }); }
      catch (cause) { showError(cause.message); }
      finally { save.disabled = false; }
    }
  },
  node('div', { class: 'workflow-top wf-topbar' },
    node('div', { class: 'wf-brand-zone' },
      node('span', { class: 'studio-card-icon workflow-icon wf-top-icon', 'aria-hidden': 'true' }),
      node('h2', { id: 'workflow-title', class: 'sr-only' }, workflow?.name ?? '新建工作流'),
      name,
      metaBadge,
      dirtyBadge),
    node('div', { class: 'workflow-actions' },
      testRunTopBtn,
      workflow && model.desk.autoloop && button('定时规则', () => botRulesDialog('workflow', workflow)),
      workflow && node('button', { type: 'button', class: 'button danger-outline', onclick: () => confirmDeleteBot('workflow', workflow) }, '删除'),
      save,
      closeBtn)),
  node('div', { class: 'graph-editor wf-studio-body' },
    node('section', { class: 'graph-workspace wf-workspace', 'aria-label': '工作流编排画布' },
      paletteDock,
      node('div', { class: 'wf-canvas-wrap' }, stage, dock)),
    drawer));

  // Keyboard shortcuts while studio is open (Ctrl/Cmd+Z, Delete/Backspace)
  const onKeydown = event => {
    if (!workflowDialog.open || !model.editingGraph) return;
    const tag = event.target?.tagName?.toLowerCase?.();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected) {
      const target = nodes.find(n => n.id === selected);
      if (target) { event.preventDefault(); deleteNode(target); }
    } else if (event.key === 'Escape' && quickMenu) {
      event.preventDefault();
      closeQuickMenu();
    }
  };
  document.addEventListener?.('keydown', onKeydown);
  const cleanup = () => {
    clearTimeout(confirmCloseTimer);
    clearTimeout(runState.timer);
    document.removeEventListener?.('keydown', onKeydown);
    workflowDialog.removeEventListener?.('close', cleanup);
  };
  workflowDialog.addEventListener?.('close', cleanup);

  model.editingGraph = true;
  model.workflowId = workflow?.id ?? '';
  workflowContent.replaceChildren(form);
  if (!workflowDialog.open) workflowDialog.showModal();
  renderDrawerMode();
  renderGraph();
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(() => { if (nodes.length) fitView(); else applyViewport(); });
  } else {
    applyViewport();
  }
}
