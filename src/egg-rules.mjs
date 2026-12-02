// Project rules for Egg Bot (config/egg-rules.json, shape in config/egg-rules.schema.json).
// The file is read on every call, so an edit applies without a restart. A malformed file is an
// error with a readable reason; it is never skipped silently.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const defaultRulesFile = fileURLToPath(new URL('../config/egg-rules.json', import.meta.url));
const schemaFile = fileURLToPath(new URL('../config/egg-rules.schema.json', import.meta.url));
export const rulesFile = () => process.env.AGENT_DESK_EGG_RULES || defaultRulesFile;
const broken = message => Object.assign(Error(message), { status: 503 });

// Small JSON Schema subset: type, const, enum, required, properties, additionalProperties,
// items, minItems, minLength, pattern, oneOf, $ref. Returns the first problem as text, or ''.
function check(value, schema, root, where) {
  if (schema.$ref) return check(value, schema.$ref.split('/').slice(1).reduce((node, key) => node[key], root), root, where);
  if (schema.oneOf) {
    const problems = schema.oneOf.map(option => check(value, option, root, where));
    if (problems.includes('')) return '';
    const typed = schema.oneOf.findIndex(option => { const resolved = option.$ref ? check.resolve(option, root) : option;
      return resolved.properties?.type?.const !== undefined && resolved.properties.type.const === value?.type; });
    return typed >= 0 ? problems[typed] : where + '.type 不受支持：' + JSON.stringify(value?.type);
  }
  if ('const' in schema && value !== schema.const) return where + ' 必须是 ' + JSON.stringify(schema.const);
  if (schema.enum && !schema.enum.includes(value)) return where + ' 必须是 ' + schema.enum.join(' / ') + ' 之一，现在是 ' + JSON.stringify(value);
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (schema.type && kind !== schema.type) return where + ' 类型应为 ' + schema.type + '，现在是 ' + kind;
  if (kind === 'string') {
    if (schema.minLength && value.length < schema.minLength) return where + ' 不能为空';
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return where + ' 格式不符：' + JSON.stringify(value);
  }
  if (kind === 'array') {
    if (schema.minItems && value.length < schema.minItems) return where + ' 至少需要 ' + schema.minItems + ' 项';
    for (const [index, item] of value.entries()) if (schema.items) { const problem = check(item, schema.items, root, where + '[' + index + ']'); if (problem) return problem; }
  }
  if (kind === 'object') {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) return where + ' 缺少字段 ' + key;
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties?.[key]) { const problem = check(item, schema.properties[key], root, where + '.' + key); if (problem) return problem; }
      else if (schema.additionalProperties === false) return where + ' 有不认识的字段 ' + key;
    }
  }
  return '';
}
check.resolve = (schema, root) => schema.$ref.split('/').slice(1).reduce((node, key) => node[key], root);

// Every enabled-or-not rule, validated. Throws with the file, the rule and the reason.
export function readEggRules(file = rulesFile()) {
  let text;
  try { text = readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (error) { throw broken('Egg 规则文件读取失败：' + file + '（' + error.message + '）'); }
  let data;
  try { data = JSON.parse(text); }
  catch (error) { throw broken('Egg 规则文件不是有效的 JSON：' + file + '（' + error.message + '）'); }
  const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  const problem = check(data, schema, schema, '规则文件');
  if (problem) throw broken('Egg 规则文件格式错误：' + file + '：' + problem);
  const ids = new Set();
  for (const rule of data.rules) {
    if (ids.has(rule.id)) throw broken('Egg 规则文件格式错误：' + file + '：规则 id 重复：' + rule.id);
    ids.add(rule.id);
    if (rule.requirement.quotePattern) {
      try { new RegExp(rule.requirement.quotePattern, 'iu'); }
      catch (error) { throw broken('Egg 规则文件格式错误：' + file + '：规则 ' + rule.id + ' 的 quotePattern 不是有效的正则（' + error.message + '）'); }
    }
  }
  return data.rules;
}

export const loadEggRules = (file) => readEggRules(file).filter(rule => rule.enabled);

function valuesAt(subject, field) {
  let current = [subject];
  for (const part of field.split('.')) {
    const many = part.endsWith('[]'), key = many ? part.slice(0, -2) : part;
    current = current.flatMap(item => { const next = item?.[key]; return many ? (Array.isArray(next) ? next : []) : [next]; });
  }
  return current.filter(item => item !== undefined && item !== null && item !== '' && !(Array.isArray(item) && !item.length));
}

export function conditionHolds(subject, { field, operator, value }) {
  const found = valuesAt(subject, field);
  return operator === 'present' ? found.length > 0 : operator === 'absent' ? found.length === 0 : found.some(item => String(item) === value);
}

const squash = text => String(text).replace(/\s+/g, '');

// Mechanical check of plan-level rules before anything is saved.
// Returns [{ ruleId, onViolation, message }] in file order.
export function checkPlanRules(rules, plan, { prompt = '', history = [] } = {}) {
  const found = [];
  for (const rule of rules) {
    const { requirement } = rule;
    if (rule.scope !== 'plan.schedule' || requirement.type !== 'evidence-quote' || !conditionHolds(plan, rule.condition)) continue;
    const entry = Array.isArray(plan.evidence) ? plan.evidence.find(item => item?.field === requirement.field) : null;
    const quote = typeof entry?.quote === 'string' ? entry.quote.trim() : '';
    const texts = [...(requirement.sources.includes('prompt') ? [prompt] : []),
      ...(requirement.sources.includes('history') ? history.map(turn => turn.user ?? '') : [])];
    let problem = '';
    if (!quote) problem = '方案给了「' + requirement.field + '」，但没有指出用户原话里的依据。';
    else if (!texts.some(text => squash(text).includes(squash(quote)))) problem = '依据「' + quote + '」不在用户的原话里。';
    else if (!new RegExp(requirement.quotePattern, 'iu').test(quote)) problem = '用户原话「' + quote + '」没有给出「' + requirement.field + '」所需的具体内容。';
    if (problem) found.push({ ruleId: rule.id, onViolation: rule.onViolation,
      message: problem + '（规则 ' + rule.id + '：' + rule.rationale + '）' });
  }
  return found;
}
