import assert from 'node:assert/strict';
import { test } from 'node:test';
import { columnManifest } from '../scripts/prepare-column-plugin.mjs';
import { checkInputs } from '../src/tool-plugin-host.mjs';

const column = { jobs: 'C:/tmp/jobs', activationFile: 'C:/tmp/activation.json', checkFiles: [], column: 'AI干货', nodeId: 'step-3',
  mode: 'draft', draftOnly: true, handle: 'PeanutPair', verifyDraftRetention: true };
const submission = { title: '标题', content: '正文', author: '作者', sourceUrls: ['https://example.com/a'], format: 'post', images: [], reviewOnly: true };

test('存稿工具的 decision 不设必填：实现里缺省放行，写稿流程只连 submission', () => {
  const deliver = columnManifest([column], null).tools.find(tool => tool.id === 'editorial.deliver');
  assert.equal(deliver.inputs.find(input => input.name === 'decision').required, false);
  // 现有写稿流程的接法（只连 submission）必须过得了宿主的必填检查；设成必填会让每个存稿节点报缺少输入。
  assert.deepEqual(Object.keys(checkInputs(deliver, { submission })), ['submission']);
});

test('回复候选工具的写权限是数组，生成的清单能被加载器接受', () => {
  const reply = columnManifest([column], { database: 'C:/tmp/x-reply-round.sqlite' }).tools.find(tool => tool.id === 'editorial.x-reply-round');
  assert.deepEqual(reply.permissions.write, ['C:/tmp/x-reply-round.sqlite']);
  assert.deepEqual(columnManifest([column], null).tools.map(tool => tool.id), ['editorial.deliver', 'editorial.github-daily']);
});
