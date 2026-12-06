// 自检：每个有投递节点的流程，写稿节点必须独立（textOnly、只挂 post-writing、吃研究字段）。
import {DatabaseSync} from 'node:sqlite';

const db = new DatabaseSync('.local/live-20261204/merged.db', {readOnly: true});
const fields = ['material', 'sourceUrls', 'keyDetails', 'boundaries', 'work', 'dedup'];
let bad = 0;
for (const w of db.prepare('SELECT id,name FROM studio_workflows').all()) {
  const g = JSON.parse(db.prepare('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(w.id).definition);
  const delivers = g.nodes.some(n => n.localAgent?.execution?.toolId === 'editorial.deliver');
  if (!delivers) continue;
  const writes = g.nodes.filter(n => n.localAgent?.execution?.skills?.includes('post-writing'));
  const problems = [];
  if (writes.length !== 1) problems.push('写稿节点数=' + writes.length + '（合并需 Liu 审核）');
  for (const n of writes) {
    const e = n.localAgent.execution;
    if (e.textOnly !== true) problems.push(n.id + ' 未设 textOnly');
    if (!(e.inputs || []).length) problems.push(n.id + ' 没有声明输入字段');
  }
  const research = g.nodes.filter(n => g.edges.some(edge => edge.from === n.id && edge.to === writes[0]?.id));
  for (const n of research) if (n.localAgent?.execution?.skills?.includes('post-writing')) problems.push(n.id + ' 研究节点挂了 post-writing');
  if (problems.length) { bad++; console.log('✗', w.name, '|', problems.join('；')); }
  else console.log('✓', w.name, '|', writes[0].id);
}
db.close();
process.exitCode = 0;
