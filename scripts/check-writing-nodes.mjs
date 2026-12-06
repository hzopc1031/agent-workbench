// 自检：写稿节点有没有挂技能。技能是按节点配置的，新建工作流时漏挂不会报错，只会悄悄写出没有写法的稿子。
// 新建工作流或改了节点之后跑一次，要写稿却没挂技能的节点会在这里点名。
// 用法：node scripts/check-writing-nodes.mjs [工作台数据库]
import {DatabaseSync} from 'node:sqlite';

const db = new DatabaseSync(process.argv[2] || '.local/live-20261204/merged.db', {readOnly: true});
const names = new Map(db.prepare('SELECT id,name FROM studio_workflows').all().map(workflow => [workflow.id, workflow.name]));
// “写一条 X 帖”“写 100–300 字人物帖”“写稿”都算写稿；带工具的节点和研究节点（自带 post-research）不看。
const writing = /写[^。\n]{0,12}[帖稿]/;
const missed = [];
for (const graph of db.prepare('SELECT workflow_id,definition FROM workflow_graphs').all()) {
  for (const node of JSON.parse(graph.definition).nodes) {
    const run = node.localAgent?.execution;
    if (run?.task && !run.toolId && !run.skills?.length && writing.test(run.task)) {
      missed.push(`${names.get(graph.workflow_id) ?? graph.workflow_id} › ${node.name}`);
    }
  }
}
if (missed.length) {
  console.log('这些写稿节点没有挂技能：\n' + missed.map(item => '✗ ' + item).join('\n'));
  process.exit(1);
}
console.log('✓ 写稿节点都已挂技能');
