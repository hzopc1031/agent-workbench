import path from 'node:path';
import { readFileSync } from 'node:fs';
import { executionClis, openStore } from '../src/store.mjs';
import { runStudioText, runStudioWorkflow } from '../src/studio-runner.mjs';
import { agentProfile, manualAgentInputs } from '../src/studio-agent.mjs';
import { workflowEventPrefix } from '../src/workflow-graph.mjs';
import { autoloopHome, createAutoloop, readAutoloopJson } from '../src/autoloop.mjs';
import { readAutoloopWorkflowNodes } from '../src/autoloop-output.mjs';
import { recoverTerminalReceipt } from '../src/workflow-receipt.mjs';
import { isBackgroundCli } from '../src/cli-types.mjs';
import { botSchedule } from '../src/bot-schedule.mjs';

let store;
try {
  const [location, id, dispatch = '', kind = 'workflow'] = process.argv.slice(2);
  if (!location || !path.isAbsolute(location) || !id) throw Error('工作流参数无效');
  store = openStore(location, { readOnly: true });
  const checkRunnable = agentId => {
    store.assertBotRunnable(kind,id);
    if (agentId) store.assertBotRunnable('agent',agentId);
  };
  checkRunnable();
  const bot = kind === 'agent' ? store.studioAgent(id) : store.studioWorkflow(id);
  const directories = Object.fromEntries(executionClis.map(cli => [cli, store.cliDirectory(cli)]));
  const home = process.env.AGENT_AUTOLOOP_HOME || autoloopHome;
  const rules = createAutoloop({ home }).definitions().rules;
  const trigger = rules.find(rule => rule.botKind === kind && rule.botId === id &&
    dispatch.split('\n').includes('Agent 自动化中台按规则「' + rule.name + '」把这件活派给你。发生了：'));
  const contextFile = process.env.AGENT_AUTOLOOP_CONTEXT;
  const context = contextFile ? JSON.parse(readFileSync(contextFile, 'utf8')) : {};
  const materials = Object.fromEntries(['events','answers','timers','waiting','open','decided']
    .filter(key => Array.isArray(context[key]) && context[key].length).map(key => [key, context[key]]));
  const triggerInput = [trigger?.prompt !== bot.description && trigger?.prompt,
    Object.keys(materials).length && JSON.stringify(materials)].filter(Boolean).join('\n\n');
  // An owner-dispatched manual event can use a locally approved slot without changing the cron.
  const manualSlot = kind === 'workflow' && context.events?.some(event => event.type === 'run.manual')
    ? readAutoloopJson(home, 'manual-workflow-slots.json')?.[id] : undefined;
  const tick = botSchedule(trigger, context.events, Date.now(), manualSlot);
  const schedule = tick.at ? tick : undefined;
  let result;
  if (kind === 'agent') {
    const usesPrompt = isBackgroundCli(bot.cli) || Boolean(bot.execution?.skills?.length);
    const profile = agentProfile(bot, usesPrompt && trigger ? [trigger] : rules);
    const eventInputs = [];
    for (const event of context.events ?? []) {
      // Autoloop's event.detail is a string. Only an explicit input envelope
      // supplies materials; a timer or the dispatch prompt cannot become a draft.
      let detail;
      try { detail = JSON.parse(event.detail); } catch { continue; }
      if (detail?.inputs != null) eventInputs.push(detail.inputs);
    }
    if (eventInputs.length > 1) throw Error('本轮收到多组材料，请按单稿触发');
    const inputs = manualAgentInputs(profile, eventInputs[0]);
    const prompt = usesPrompt
      ? [profile.task, triggerInput && '本轮定时规则与资料：\n' + triggerInput].filter(Boolean).join('\n\n') : undefined;
    // 小轮次（每批做几轮、间隔多久、抖动多少）写在规则的 when.batch 里，跟着本轮交给任务自己用。
    // 没有定时槽位就是手动运行：只跑一轮，不占轮次、不预约下一轮。
    const batch = trigger?.when?.batch;
    const placement = { workflowId: bot.id, nodeId: bot.id, terminal: true, ...(schedule ? {} : { manual: true }),
      schedule: schedule && batch ? { ...schedule, batch } : schedule };
    result = { text: await runStudioText({ agent: bot, profile, inputs, cliDirectory: directories[bot.cli], prompt, placement, checkRunnable }) };
  } else {
    const onNode=node=>console.error(workflowEventPrefix + JSON.stringify(node));
    const attempt = contextFile && /^(\d+)-(\d+)$/.exec(path.basename(path.dirname(contextFile)));
    if (attempt && attempt[1] === process.env.AGENT_AUTOLOOP_RUN && Number(attempt[2]) > 1) {
      const previous=readAutoloopWorkflowNodes(process.env.AGENT_AUTOLOOP_HOME || autoloopHome,
        {id:Number(attempt[1]),state:'done'},Number(attempt[2])-1);
      result=await recoverTerminalReceipt({workflow:bot,previous,schedule,onNode});
    }
    result ??= await runStudioWorkflow({ workflow: bot, rules, triggerInput, schedule, workspace: process.cwd(),
      directoryFor: cli => directories[cli], modelOrder: store.modelOrder(), onNode, checkRunnable });
  }
  console.log(result.text);
  if (result.failed) {
    // 首行带失败节点自己的原因（首行只有节点名），通知才读得到卡在哪。
    const [head, ...rest] = result.text.split('\n');
    const reason = rest.find(line => line.trim());
    console.error(reason ? head + '：' + reason : head);
    process.exitCode = 1;
  }
} catch (error) {
  if (error.status === 409 && /任务已暂停/.test(error.message)) console.log('没事可做：任务已暂停。');
  else { console.error(error.message); process.exitCode = 1; }
} finally { store?.close(); }
