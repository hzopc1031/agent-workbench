// 自检：走标准结构（研究→写稿→投递）的流程，写稿节点必须独立（textOnly、有写作技能、吃研究字段）；
// 再扫一遍全部流程，要写稿却没挂任何技能的节点点名。专用技能的合并流程（搬运工）不设 write 节点，经 Liu 同意，不按标准结构检查。
// 用法：node scripts/check-write-nodes.mjs [工作台数据库]
import {DatabaseSync} from 'node:sqlite';

const db = new DatabaseSync(process.argv[2] || '.local/live-20261204/merged.db', {readOnly: true});
let bad = 0;
for (const w of db.prepare('SELECT id,name FROM studio_workflows').all()) {
  const g = JSON.parse(db.prepare('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(w.id).definition);
  const delivers = g.nodes.some(n => n.localAgent?.execution?.toolId === 'editorial.deliver');
  if (!delivers) continue;
  // 当前图以 write 标记写稿节点，旧图仍可由通用写作技能识别；没有 write 节点的不走标准结构，跳过。
  const writes = g.nodes.filter(n => n.id === 'write' || n.localAgent?.execution?.skills?.includes('post-writing'));
  if (!writes.length) continue;
  const problems = [];
  if (writes.length > 1) problems.push('写稿节点数=' + writes.length + '（合并需 Liu 审核）');
  for (const n of writes) {
    const e = n.localAgent?.execution;
    if (e?.textOnly !== true) problems.push(n.id + ' 未设 textOnly');
    if (!e?.skills?.length) problems.push(n.id + ' 没有配置写作技能');
    if (!e?.inputs?.length) problems.push(n.id + ' 没有声明输入字段');
  }
  const research = g.nodes.filter(n => g.edges.some(edge => edge.from === n.id && edge.to === writes[0]?.id));
  for (const n of research) if (n.localAgent?.execution?.skills?.includes('post-writing')) problems.push(n.id + ' 研究节点挂了 post-writing');
  if (problems.length) { bad++; console.log('✗', w.name, '|', problems.join('；')); }
  else console.log('✓', w.name, '|', writes[0].id);
}
// 没有投递节点的流程（新闻、GitHub 热榜）上面查不到，这里按任务文本再扫一遍。
// “写一条 X 帖”“写 100–300 字人物帖”“写稿”都算写稿；带工具的节点和研究节点（自带 post-research）不看。
const writing = /写[^。\n]{0,12}[帖稿]/;
for (const w of db.prepare('SELECT id,name FROM studio_workflows').all()) {
  const g = JSON.parse(db.prepare('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(w.id).definition);
  for (const n of g.nodes) {
    const e = n.localAgent?.execution;
    if (e?.task && !e.toolId && !e.skills?.length && writing.test(e.task)) { bad++; console.log('✗', w.name, '|', n.name, '要写稿却没挂技能'); }
  }
}
db.close();
process.exitCode = bad ? 1 : 0;
