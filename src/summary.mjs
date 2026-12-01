const lower = value => value.toLocaleLowerCase();
const intent = [
  { match: /还(有|剩)|没(做|完成)|未完成|待办|未结/, states: ['pending', 'running', 'blocked', 'review'], label: '查看未完成任务' },
  { match: /阻塞|卡住/, states: ['blocked'], label: '查看阻塞任务' },
  { match: /待确认|待验收/, states: ['review'], label: '查看待确认任务' },
  { match: /完成|结案/, states: ['done'], label: '查看已完成任务' },
  { match: /进展|进度|汇报|目前|状态|全部/, states: null, label: '查看整体进展' }
];

export function summarize({ input, projectId, agent, providers, projects, tasks, reports, sources, sourceUpdates = [], now = new Date() }) {
  const selectedAgents = providers ? new Set(providers) : agent ? new Set([agent]) : null;
  const inScope = id => !selectedAgents || selectedAgents.has(id);
  const sourceRows = sources.filter(s => inScope(s.agent));
  const selected = projects.filter(p => !projectId || p.id === projectId);
  const projectName = selected.filter(p => lower(input).includes(lower(p.name))).sort((a, b) => b.name.length - a.name.length)[0];
  const scope = projectName && !projectId ? selected.filter(p => p.id === projectName.id) : selected;
  const query = intent.find(rule => rule.match.test(input));
  const keyword = lower(input.trim());
  const items = scope.map(project => {
    const all = tasks.filter(task => task.project_id === project.id && inScope(task.agent));
    const matching = all.filter(task => query ? !query.states || query.states.includes(task.state)
      : lower(task.title + '\n' + task.body).includes(keyword));
    const entries = reports.filter(report => report.project_id === project.id && inScope(report.agent));
    const evidence = entries.filter(report => query || lower(report.title + '\n' + report.body).includes(keyword)).slice(0, 4);
    return {
      id: project.id, name: project.name, tasks: matching.slice(0, 50), matches: matching.length, evidence,
      activity: project.links.filter(link => inScope(link.agent) && link.observed_at).slice(0, 2),
      sourceUpdates: sourceUpdates.filter(update => update.projectId === project.id && inScope(update.agent)
        && (query || lower(update.text).includes(keyword))),
      verified: all.length > 0 || entries.length > 0
    };
  });
  const counts = items.reduce((acc, item) => ({ matches: acc.matches + item.matches,
    unknown: acc.unknown + (item.verified ? 0 : 1),
    snippets: acc.snippets + item.sourceUpdates.length }), { matches: 0, unknown: 0, snippets: 0 });
  return {
    mode: query?.label ?? '按原词匹配任务与汇报', counts, projects: items,
    sources: sourceRows.map(source => ({
      ...source,
      old: Boolean(source.observedAt && now.getTime() - Date.parse(source.observedAt) > 86400000)
    }))
  };
}
