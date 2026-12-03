import { failure } from './store.mjs';

const active = run => ['queued', 'claimed'].includes(run.state);

// The database gates workbench runs immediately. The native scheduler owns
// its own pause records; only release records created by this Bot switch.
export function botPauseControl(store, autoloop) {
  const changes = new Map();
  async function apply(kind, id, paused, retry) {
    const bot = kind === 'workflow' ? store.studioWorkflow(id) : store.studioAgent(id);
    if (bot.builtin) throw failure(400, '创建助手没有可暂停的任务');
    const before = store.botPause(kind, id);
    if (!before && (retry || !paused)) return {kind, id, paused: false};
    const state = {...before, at: before?.at ?? new Date().toISOString(), pending: true};
    store.setBotPause(kind, id, state);
    const rules = autoloop.definitions().rules.filter(rule => rule.botId === id && rule.botKind === kind);
    const marker = '工作室暂停任务 ' + kind + '/' + id;
    const names = new Set(rules.map(r => r.name));
    if (rules.length) {
      const live = await autoloop.status();
      if (!live.online) throw failure(503, '任务已锁定，定时待同步。调度器连通后会自动核对。');
      for (const rule of rules) {
        const line = live.state.lines.find(l => l.name === rule.name);
        if (!line) throw failure(409, '定时规则尚未加载，等待调度器同步');
        const route = '/v1/rules/' + encodeURIComponent(rule.name);
        if (paused && (!line.paused || line.paused.until)) {
          // A temporary independent pause could expire while the Bot is off.
          if (line.paused?.until) {
            state.previous = {...state.previous, [rule.name]: line.paused};
            store.setBotPause(kind, id, state);
          }
          await autoloop.call(route + '/pause', {reason: marker});
        }
        if (!paused && line.paused?.reason === marker) {
          const prev = state.previous?.[rule.name];
          if (prev && Date.parse(prev.until) > Date.now()) await autoloop.call(route + '/pause', {reason: prev.reason, until: prev.until});
          else await autoloop.call(route + '/resume', {});
        }
      }
      const after = await autoloop.status();
      if (!after.online || rules.some(r => {
        const line = after.state.lines.find(l => l.name === r.name);
        return !line || (paused ? !line.paused || line.paused.until : line.paused?.reason === marker);
      })) throw failure(503, '定时状态待同步，请稍后查看');
      if (paused) for (const run of after.state.runs.filter(run => names.has(run.rule) && active(run))) {
        try { await autoloop.call('/v1/runs/' + run.id + '/cancel', {}); }
        catch (error) {
          const latest = await autoloop.status();
          if (!latest.online || latest.state.runs.some(r => r.id === run.id && active(r))) throw error;
        }
      }
    }
    store.setBotPause(kind, id, paused ? {...state, pending: false} : null);
    return {kind, id, paused, rules: rules.length};
  }
  function change(kind, id, paused, retry = false) {
    const k = kind + '/' + id;
    const previous = changes.get(k) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(() => apply(kind, id, paused, retry));
    changes.set(k, result);
    result.finally(() => { if (changes.get(k) === result) changes.delete(k); }).catch(() => {});
    return result;
  }
  change.reconcile = async snapshot => {
    if (!snapshot.online) return;
    const todo = new Map();
    for (const rule of snapshot.configuration?.rules ?? []) {
      if (!rule.botId) continue;
      const state = store.botPause(rule.botKind, rule.botId);
      if (!state) continue;
      const line = snapshot.state.lines.find(l => l.name === rule.name);
      if (state.pending || !line?.paused || line.paused.until)
        todo.set(rule.botKind + '/' + rule.botId, rule);
    }
    for (const rule of todo.values()) await change(rule.botKind, rule.botId, true, true);
  };
  return change;
}
