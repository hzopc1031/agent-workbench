import test from 'node:test';
import assert from 'node:assert/strict';
import { editorialDraftPrompt, parseEditorialDraft } from '../src/editorial-draft-text.mjs';

test('plain editorial text becomes a single draft and matching downstream products', () => {
  const source = 'https://x.com/Example/status/1234567890123456789';
  const raw = [
    '标题：同一份说明也能供团队复用', '备选标题：把说明只写一次', '备选标题：让同事直接打开步骤',
    '来源作者：Example', '选题理由：原作者附有可核验的做法。', `原帖：${source}`, '拟回复：步骤写得很清楚。',
    '正文：', '原作者演示了两步做法。', '', `来源 ${source}`
  ].join('\n');
  const result = parseEditorialDraft(raw, [{ name: 'submission' }, 'manuscript', 'rationale']);
  assert.equal(result.fields.manuscript, result.fields.submission.content);
  assert.equal(result.value.content, result.fields.manuscript);
  assert.equal(result.fields.submission.reviewOnly, true);
  assert.deepEqual(result.fields.submission.sourceUrls, [source]);
  assert.equal(result.fields.submission.sourceReply.conversationId, '1234567890123456789');
  assert.equal(result.fields.submission.titleCandidates.length, 3);
  assert.match(editorialDraftPrompt('已核实资料'), /不用|不调用工具/);
  assert.throws(() => parseEditorialDraft(raw.replace('备选标题：把说明只写一次\n', ''), ['submission']), /三条标题/);
  assert.equal(parseEditorialDraft('质量未达标：没有原始链接', []).stop, true);
  assert.equal(parseEditorialDraft('需要素材：原图', []).failed, true);
});

test('a configured writing skill joins the editorial prompt after the fixed reply layout', () => {
  const skill = '已配置技能 post-writing 的 SKILL.md\n先找到判断，再动笔。';
  const prompt = editorialDraftPrompt('已核实资料', skill);
  assert.match(prompt, /输出格式只以上面为准/);
  assert.ok(prompt.indexOf('先逐行写「标题：」') < prompt.indexOf(skill));
  assert.ok(prompt.endsWith(skill + '\n\n已核实资料'));
  assert.equal(editorialDraftPrompt('已核实资料').includes('写法按下面附上的写作技能'), false);
});
