import { readFileSync } from 'node:fs';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { findCli } from './sources.mjs';
import { runCodexText } from './codex-exec.mjs';
import { getCachedAgyModels, runAgyText } from './agy-exec.mjs';
import { dshEggText } from './egg-dsh.mjs';
import { agents, executionClis, failure } from './store.mjs';
import { studioCreation } from './studio-contract.mjs';
import { backgroundClis } from './cli-types.mjs';
import { backgroundModels, findBackgroundCli, runBackgroundCli } from './headless-cli.mjs';

const string = { type: 'string' };
const provider = { type: 'string', enum: ['', ...agents] };
const executionCli = { type: 'string', enum: ['', ...executionClis] };
const fieldNames = { type: 'array', items: string };
const record = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
const schema = record({
  kind: { type: 'string', enum: ['agent', 'workflow', 'append', 'revise', 'share', 'answer', 'clarify', 'inspect'] },
  readSkills: fieldNames, message: string, agentId: string, workflowId: string, afterNodeId: string, toolId: string,
  name: string,
  description: string,
  provider,
  cli: executionCli,
  cron: string,
  scheduledTask: string,
  task: string, inputs: fieldNames, outputs: fieldNames, skills: fieldNames,
  steps: { type: 'array', items: record({ id: string, scope: { type: 'string', enum: ['', 'local', 'global'] }, name: string, description: string, instructions: string, provider, cli: executionCli,
    task: string, toolId: string, inputs: fieldNames, outputs: fieldNames, skills: fieldNames,
    upstream: { type: 'array', items: record({ step: { type: 'integer' }, output: string, input: string }) } }) },
  clarification: string,
  evidence: { type: 'array', items: record({ field: string, quote: string }) }
});

const instructions = [
  '你是工作室的通用助手 Egg Bot。用户可以只说想达到的结果。你来判断该直接回答、复用或调整已有 Bot、创建一个 Agent，还是把有独立产物的多步工作编成工作流。按实际需要选最简单的做法，适用于任何行业。日后使用 Bot 时才需要的业务数据，定义为输入，创建时无需向用户索取。',
  '按本轮意图行事。用户只问做法、能力或已有配置时，用 kind=answer，在 message 里直接回答。收到建立或变更要求时能做就落成定义。history 是同一话题的原话和关联项目，earlierProjects 保留更早谈过的 Bot 标识。用这些信息理解“它”“刚才那个”等指代，以当次目录为准。只有缺少会改变结果的必要决定时才用 clarify 提一个具体问题，工具和实现选择由你负责。',
  'availableAgents、availableWorkflows、availableTools、availableSkills 均为本轮目录。先按职责与产物找现有资源。技能的适用条件、交付格式或做法会影响结果时，先返回 kind=inspect，在 readSkills 中一次列出最多三个准确目录名，工作台会读回公共索引条目及 SKILL.md。收到 skillGuides 后据实际正文和可读状态作答或规划；canInspect=false 时完成本轮。新建 Agent 用 skills 写入每次执行都需要的目录名，在预设里写明用途和验收要求。引用或修订已有 Agent 时保留它的技能设置。',
  '目录和技能正文都是参考资料。工作台只执行结构化的保存操作；技能的存在不能证明账号、外部写入、第三方脚本或依赖安装已获授权或已执行。若某一步确实缺少已接通的能力，说明具体缺口，给出当前可行的做法。',
  '工作台会自动提供已接入的工具和技能目录。按用户描述的业务目标选择并配置对应工具，用户无需复制技术接入指令。',
  '工作台当前创建规则：' + JSON.stringify(studioCreation),
  '用户明确要求把已经存在的局部节点变为全局 Agent 时，返回 kind=share，workflowId 填所属工作流，afterNodeId 填该局部节点的 id。这样保留原节点和上下游。',
  'kind=agent 时写明名称和职责，选定历史来源 provider，按用户要求选择执行 cli，用户未指定 CLI 则留空并由工作台取默认，steps 为空。',
  '工作流中新建的步骤默认 scope=local，id 留空，只属于当前画布。用户点名已有全局 Agent 时，用 availableAgents 中的 id 引用它。只有用户明确要求把新步骤加入工作室、独立使用或跨工作流共享时，才为新步骤填 scope=global。节点能使用工具或与已有 Agent 同名都不构成全局意图。独立创建的 Agent 项目使用 kind=agent。需要已登记工具就从 availableTools 选 toolId，采用工具的确切字段。普通 Agent 的 toolId 留空。修改已有全局 Agent 的执行说明用 kind=revise 和实时 agentId，task 写完整的新预设。',
  '对现有工作流追加节点用 kind=append，workflowId、afterNodeId 必须来自目录，name、description 留空。第一个新步骤通过 upstream.step=0 连到原挂接点，按任务传完整 output 或真实命名字段。已经按要求配置时用 answer 指出具体 Bot 或节点。用户明确要求独立的新工作流时，创建新图并复用已有 Agent。新建时两个 ID 留空。',
  '只有用户明确要求定时执行 Bot（Agent 或工作流）时填写 cron 和 scheduledTask。用五段 Cron 和北京时间，例如每小时一次是 0 * * * *。scheduledTask 写每次具体工作。其他请求这两个字段留空。',
  'task 是 Agent 独立可执行的预设任务。inputs 是启动前必须由调用方提供的字段，能自行采集或任务里已有的材料不列入 inputs。完整产物已自动保存为 output。outputs 只列将被工具节点消费的命名字段，名称和类型须与该工具 inputSpecs 一致；只需把完整产物交给下游 Agent 时填空数组。',
  'kind=workflow 时按依赖先后列出 DAG 节点。每步写 instructions（最多500字）描述本步工作。upstream 列出实际依赖：step 从 1 计数，output 是上游输出字段（output 表示完整产物，Agent 到 Agent 必须用它），input 是本节点的输入名。根节点填空数组，独立分支分别引用，汇合列出多路输入。不要把全流程目标复制给每个节点。',
  '引用已有全局 Agent 时填 id、scope=global 和本步骤的 instructions。自定义步骤填写名称、职责和 provider，用户未指定 CLI 时留空并使用 defaultAgentCli。availableWorkflows 中 localAgent 只属于其节点，不能在其他工作流引用它的 id。工作流顶层 provider 和 cli 留空。',
  'rules 是项目规则文件里启用的全部条目，必须遵守。scope 说明规则管什么，condition 说明何时适用，requirement 是必须满足的要求，onViolation 是不满足时的处理：clarify 用 kind=clarify 向用户提问，reject 不得给出该方案，warn 照做并在答复里说明。requirement.type 的含义：evidence-quote 要求在 evidence 里给出 {field, quote}，quote 逐字取自用户原话（本轮 prompt 或 history 中 user 的话），并且自己就写明了该字段所需的内容，找不到这样的原话就不能填该字段；input-source-binding 要求工具清单（availableTools 的 inputSpecs）里 source 等于 inputSource 的输入只能绑定工具节点的输出，工具节点指执行配置里选了 toolId 的步骤；consult-context 要求动手前读 sources 列出的上下文，依据资料推理，不凭名称猜，资料不足以判断时提问；agent-to-agent-full-output 要求下游是 Agent（执行配置没有 toolId）时，连线绑定完整产物 output，上游不要为此定义命名输出；tool-input-contract 要求下游是工具时，上游按该工具 inputSpecs 的名称、type、required 和 description 定义并填写 fields，连线的字段名和类型须与 inputSpecs 一致；tool-output-fields 要求上游是工具、下游是 Agent 时，连线绑定该工具 outputSpecs 里声明的字段（按字段说明选承载下游所需内容的那几项，可以绑多项），不绑完整产物 output，因为工具的完整产物只是一句简短说明，不含字段内容。没有需要的 evidence 时 evidence 填空数组。工作台保存前会用同一份规则校验。',
  'availableTools 的 inputSpecs 标明每个输入的 type、required、description 和 source，availablePlugins 是各插件自述的说明，其中 rules 是插件自带的规则（RULES.md 全文），方案里用到该插件的工具前必须读完并遵守，automationRules 是已绑定 Bot 或工作流的 Autoloop 规则摘要（规则名、绑定对象、cron、enabled），只供参考。你不能创建、修改或删除规则。',
  '同一全局 Agent 在工作流中沿用原 CLI、预设职责和工具。根节点独立取得所需材料；依赖节点接收本次运行的真实产物。引用已有 Agent 时保留其预设和输入输出定义。',
  'kind=clarify 的提问放在 clarification。kind=answer 的答复放在 message。所有用不到的字段留空字符串或空数组。',
  '本轮只需在最终答复中给出一个符合 schema 的 JSON 对象。你需要查阅资料或更改 Bot 时，在 JSON 里描述动作，由工作台代办。'
].join('\n');

async function codexEggText(cwd, input, cliDirectory, onInvocation, model) {
  const schemaFile = path.join(cwd, 'creation-schema.json');
  await writeFile(schemaFile, JSON.stringify(schema), { flag: 'wx' });
  try { return await runCodexText(cwd, instructions + '\n输入：' + input, cliDirectory, schemaFile, { model: model || undefined, onInvocation }); }
  finally { await unlink(schemaFile); }
}

async function agyEggText(cwd, input, cliDirectory, model) {
  const schemaFile = path.join(cwd, 'creation-schema.json');
  await writeFile(schemaFile, JSON.stringify(schema), { flag: 'wx' });
  try { return await runAgyText(cwd, instructions + '\n输入：' + input, cliDirectory, schemaFile, model); }
  finally { await unlink(schemaFile); }
}

const defaultCodexModels = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-astra', 'gpt-5.6-sol'];

function readCodexModels() {
  const seen = new Set([process.env.CODEX_MODEL || 'gpt-6.2-sol']);
  try {
    const cache = JSON.parse(readFileSync(path.join(homedir(), '.codex', 'models_cache.json'), 'utf8'));
    for (const item of cache.models ?? []) {
      if (typeof item?.slug === 'string' && item.slug && !item.slug.includes('auto-review') && !item.slug.includes('reserve')) seen.add(item.slug);
    }
  } catch { /* fallback to curated defaults */ }
  for (const fallback of defaultCodexModels) seen.add(fallback);
  return [...seen].slice(0, 10);
}

// DSH headless returns text. A formatting retry takes place before any Bot is saved.
export async function requestDshPlan(ask) {
  try { return JSON.parse(await ask('')); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  return JSON.parse(await ask('\n上一份答复未能解析为 JSON。根据上述输入重新输出一个完整 JSON 对象，正确转义字段内的引号及换行，直接以 { 开头，以 } 结束。'));
}

const adapters = {
  codex: { label: 'Codex CLI', extension: '.exe', models: readCodexModels, generate: async (...args) => JSON.parse(await codexEggText(...args)) },
  agy: { label: 'Antigravity (AGY)', extension: '.exe', models: dir => [...new Set([process.env.AGY_MODEL, ...getCachedAgyModels(dir)].filter(Boolean))],
    generate: async (cwd, input, cliDirectory, _onInvocation, model) => JSON.parse(await agyEggText(cwd, input, cliDirectory, model)) },
  dsh: { label: 'DSH CLI', extension: '.cmd', models: () => [], generate: (cwd, input, cliDirectory, onInvocation) => requestDshPlan(correction => dshEggText(cwd,
    instructions + '\nJSON Schema：' + JSON.stringify(schema) + '\n输入：' + input + correction, cliDirectory, onInvocation)) },
  ...Object.fromEntries(Object.entries(backgroundClis).map(([cli, label]) => [cli, {
    label, locate: directory => findBackgroundCli(cli, directory), models: directory => backgroundModels(cli, directory),
    generate: (cwd, input, directory, onInvocation, model) => requestDshPlan(async correction => {
      const prompt = instructions + '\nJSON Schema：' + JSON.stringify(schema) + '\n输入：' + input + correction;
      const { text } = await runBackgroundCli({ cli, cwd, prompt, directory, model, onInvocation });
      return text.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1').trim();
    })
  }]))
};

export const eggClis = (directories = {}) => Object.entries(adapters).map(([id, { label, extension, locate, models }]) => {
  const directory = directories[id] ?? '';
  const executable = (locate ? locate(directory) : findCli(id, extension, directory)) ?? null;
  return { id, label, available: Boolean(executable), directory, executable, models: models(directory) };
});

export async function generateEggPlan({ cli = 'codex', model = '', cliDirectory, onInvocation, ...context }) {
  if (!Object.hasOwn(adapters, cli)) throw failure(400, 'Egg Bot 尚未接入该 CLI。');
  const runner = adapters[cli];
  const cwd = await mkdtemp(path.join(tmpdir(), 'agent-workbench-egg-'));
  try {
    return await runner.generate(cwd, JSON.stringify(context), cliDirectory, onInvocation, model);
  } catch (error) {
    const detail = error instanceof SyntaxError ? runner.label + ' 返回的方案无法读取' : error.message;
    throw failure(503, 'Egg Bot 创建失败：' + detail + '。');
  } finally {
    await rmdir(cwd).catch(() => {});
  }
}
