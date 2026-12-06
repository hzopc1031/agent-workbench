// 自检：带存稿步骤（editorial.deliver、maitian.x-draft）的流程，交给存稿的文字必须来自独立的写稿节点
//（textOnly、只挂 post-writing、吃研究节点的产物）。用法：node scripts/check-write-nodes.mjs，有不合规的退出码为 1。
import {DatabaseSync} from 'node:sqlite';

const db = new DatabaseSync('.local/live-20261204/merged.db', {readOnly: true});
const deliveryTools = ['editorial.deliver', 'maitian.x-draft'];
const isWrite = node => node.localAgent?.execution?.skills?.includes('post-writing');
let bad = 0;
for (const w of db.prepare('SELECT id,name FROM studio_workflows').all()) {
  const g = JSON.parse(db.prepare('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(w.id).definition);
  if (!g.nodes.some(n => deliveryTools.includes(n.localAgent?.execution?.toolId))) continue;
  const writes = g.nodes.filter(isWrite);
  const problems = [];
  if (writes.length !== 1) problems.push('写稿节点数=' + writes.length + '（合并需 Liu 审核）');
  for (const n of writes) {
    const e = n.localAgent.execution;
    if (e.textOnly !== true) problems.push(n.id + ' 未设 textOnly');
    if (!(e.inputs || []).length) problems.push(n.id + ' 没有声明输入字段');
  }
  const research = g.nodes.filter(n => g.edges.some(edge => edge.from === n.id && edge.to === writes[0]?.id));
  for (const n of research) if (isWrite(n)) problems.push(n.id + ' 研究节点挂了 post-writing');
  for (const edge of g.edges) {
    const to = g.nodes.find(n => n.id === edge.to);
    if (deliveryTools.includes(to?.localAgent?.execution?.toolId) && !isWrite(g.nodes.find(n => n.id === edge.from)))
      problems.push('「' + to.name + '」的文字来自 ' + edge.from + '，不是写稿节点');
  }
  if (problems.length) { bad++; console.log('✗', w.name, '|', problems.join('；')); }
  else console.log('✓', w.name, '|', writes[0].id);
}
db.close();
process.exitCode = bad ? 1 : 0;
