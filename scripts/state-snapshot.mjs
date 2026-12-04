import { mkdir, writeFile } from 'node:fs/promises';

const at = new Date().toISOString();
const probe = url => fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null);
const [response, hubHealth] = await Promise.all([probe('http://127.0.0.1:8787/agents/api/desk'), probe('http://127.0.0.1:8787/scheduler/healthz')]);
const desk = response?.ok ? await response.json() : null;
const hub = hubHealth?.ok ? await hubHealth.json().catch(() => null) : null;
const snapshot = {
  createdAt: at,
  service: desk ? 'up' : 'unavailable',
  projects: desk?.studio ? desk.studio.agents.length + desk.studio.workflows.length : null,
  workingDirectories: desk?.projects.length ?? null,
  studioAgents: desk?.studio?.agents.length ?? null,
  studioWorkflows: desk?.studio?.workflows.length ?? null,
  studioAgentExecution: desk ? desk.studio?.canRunAgents === true : null,
  studioConversation: desk ? desk.studio?.canChatBots === true : null,
  workflowGraph: desk ? desk.studio?.canEditWorkflowGraph === true : null,
  workflowNodeIO: desk ? desk.studio?.canInspectWorkflowNodes === true : null,
  workflowNodeHistoryApi: desk ? desk.studio?.canViewWorkflowNodeHistory === true : null,
  workflowCanvasRun: desk ? desk.studio?.canRunWorkflows === true : null,
  agentNodeExecution: desk ? desk.studio?.agentNodeExecution === true : null,
  workflowLocalAgents: desk ? desk.studio?.canUseLocalAgents === true : null,
  eggCreationHistory: desk ? desk.studio?.canViewEggHistory === true : null,
  eggConsultation: desk ? desk.studio?.canConsultEgg === true : null,
  studioTools: desk?.studio?.tools?.map(tool => tool.id) ?? null,
  autoloop: { backend: hub?.ok === true, commit: hub?.commit ?? null, workbench: desk ? desk.autoloop === true : null,
    boundRules: desk?.studio?.botRules?.length ?? null },
  eggCli: desk?.egg?.cli ?? null,
  studioCli: desk?.egg?.choices ?? null,
  pinnedProjects: desk?.studio ? [...desk.studio.agents, ...desk.studio.workflows].filter(p => p.pinned_at).length : null,
  links: desk ? Object.fromEntries(desk.sources.map(source => [source.agent,
    desk.projects.flatMap(project => project.links).filter(link => link.agent === source.agent).length])) : null,
  tasks: desk?.tasks.length ?? null,
  visibleReports: desk?.reports.length ?? null,
  latestQueryId: desk?.queries[0]?.id ?? null,
  sources: desk?.sources ?? null
};
const dir = new URL('../state/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('current.json', dir), JSON.stringify(snapshot, null, 2) + '\n');
console.log(JSON.stringify(snapshot));
if (!desk) process.exitCode = 1;
