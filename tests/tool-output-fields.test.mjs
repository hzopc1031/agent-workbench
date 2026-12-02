import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOutputFieldRules } from '../src/workflow-graph.mjs';

const rule = { id: 'outputs.tool-output-fields', scope: 'workflow.binding',
  condition: { field: 'nodes[].execution.toolId', operator: 'present' },
  requirement: { type: 'tool-output-fields', from: 'outputSpecs' }, onViolation: 'reject', rationale: 'r', enabled: true };
const nodes = {
  draft: { name: '存草稿', execution: { toolId: 'maitian.x-draft', inputs: ['manuscript'], outputs: ['postId', 'preparationId', 'state'] } },
  report: { name: '汇报', execution: { task: '汇报', inputs: ['receipt'] } }
};
const graph = bindings => ({ nodes: [{ id: 'draft' }, { id: 'report' }], edges: [{ from: 'draft', to: 'report', bindings }] });
const describe = node => nodes[node.id];

test('a tool to Agent edge must bind a declared output field, not the tool short text', () => {
  assert.throws(() => assertOutputFieldRules(graph([{ output: 'output', input: 'receipt' }]), describe, [rule]),
    /完整产物.*postId、preparationId、state.*outputs\.tool-output-fields/);
  assert.throws(() => assertOutputFieldRules(graph([{ output: 'url', input: 'receipt' }]), describe, [rule]), /字段 url 不在/);
  assert.doesNotThrow(() => assertOutputFieldRules(graph([{ output: 'postId', input: 'receipt' }, { output: 'state', input: 'state' }]), describe, [rule]));
  assert.doesNotThrow(() => assertOutputFieldRules(graph([{ output: 'output', input: 'receipt' }]), describe, []));
});
