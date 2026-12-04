import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mergeDatabases } from './merge-databases.mjs';
import { studioTargetPattern } from '../src/autoloop.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

export function repointWorkbenchRules(file, database, entry = path.join(root,'scripts','run-bot-workflow.mjs')) {
  const result = structuredClone(file);
  for (const [target, runner] of Object.entries(result.agents)) {
    const binding = studioTargetPattern.exec(target);
    if (!binding || runner.use !== 'command' || !Array.isArray(runner.command) ||
      path.basename(runner.command[1] || '') !== 'run-bot-workflow.mjs') continue;
    if (runner.command[3] !== binding[2] || runner.command[4] !== '{prompt}' ||
      (runner.command[5] || 'workflow') !== binding[1]) throw Error('工作台定时执行定义与 Bot 不一致：' + target);
    runner.command = [process.execPath, entry, database, ...runner.command.slice(3)];
  }
  return result;
}

export async function prepareUnified({ agentRoot, maitianRoot, output, maitianDb, agentDb, autoloopHome, mode = 'preview' }) {
  if (!['preview','live'].includes(mode)) throw Error('mode 须为 preview 或 live');
  agentRoot = path.resolve(agentRoot);
  maitianRoot = path.resolve(maitianRoot);
  autoloopHome = path.resolve(autoloopHome || path.join(agentRoot,'runtime'));
  const dir = path.resolve(output);
  const database = path.join(dir,'merged.db'), configFile = path.join(dir,'unified.json');
  if (existsSync(configFile) || existsSync(database)) throw Error('输出目录已有合并数据，请指定新的输出目录');
  const maitianConfig = path.join(maitianRoot,'config.json');
  const originalRules = path.join(autoloopHome,'rules.json');
  for (const item of [maitianConfig,originalRules,path.join(autoloopHome,'config.json')])
    if (!existsSync(item)) throw Error('所需的本机配置缺失：' + item);
  const current = path.join(agentRoot,'.local','agent-workbench.sqlite');
  const legacy = path.join(agentRoot,'.local','yiwen.sqlite');
  const mediaSource = maitianDb || path.join(maitianRoot,'data','hub.db');
  const agentSource = agentDb || (existsSync(current) ? current : legacy);
  const receipts = path.join(agentRoot,'.local','tool-receipts.sqlite');
  const imported = await mergeDatabases({ maitian:mediaSource, agent:agentSource, scheduler:path.join(autoloopHome,'hub.db'),
    receipts:existsSync(receipts) ? receipts : undefined, output:database });
  let rulesFile = originalRules;
  if (mode === 'live') {
    rulesFile = path.join(dir,'rules.json');
    const rules = JSON.parse(readFileSync(originalRules,'utf8'));
    writeFileSync(rulesFile,JSON.stringify(repointWorkbenchRules(rules,database),null,2)+'\n',{flag:'wx'});
  }
  const pluginRegistry = path.join(agentRoot,'.local','tool-plugins.json');
  const options = { mode,database,maitianConfig,maitianHome:maitianRoot,autoloopHome,agentWorkspace:agentRoot,rulesFile,
    ...(existsSync(pluginRegistry) && { pluginRegistry }) };
  mkdirSync(dir,{recursive:true});
  writeFileSync(configFile,JSON.stringify(options,null,2)+'\n',{flag:'wx'});
  return {configFile,database,imported};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options:{ agent:{type:'string'},maitian:{type:'string'},out:{type:'string'},
    mode:{type:'string'}, 'maitian-db':{type:'string'}, 'agent-db':{type:'string'}, 'autoloop-home':{type:'string'} } });
  if (!values.agent || !values.maitian || !values.out) throw Error('须提供 --agent、--maitian、--out');
  const result = await prepareUnified({agentRoot:values.agent,maitianRoot:values.maitian,output:values.out,
    mode:values.mode,maitianDb:values['maitian-db'],agentDb:values['agent-db'],autoloopHome:values['autoloop-home']});
  console.log(JSON.stringify(result));
}
