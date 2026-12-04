// 文案规则表：每条规则都有 id、大白话说明和判定函数。
// 规则在这里集中声明，工具只负责执行并回报命中了哪一条，
// 不再通过外部脚本隐式加限制。

const VOICE = ['我', '你', '咱', '啊', '呀', '呢', '嘛', '吧', '唉', '哦', '居然', '总算', '竟然', '才', '就'];
const JARGON = ['接口', '参数', '依赖注入', '实例化', '对齐', '闭环', '赋能', '链路', '上下游', '维度', '抽象层', '边界', '范式', '解耦', '沉淀'];
const FILLER = ['值得看', '我觉得值', '有意思', '很有用', '还不错', '挺好玩', '可以的', '真不错'];

export const COPY_RULES = [
  {
    id: 'title.length',
    label: '标题不少于 15 个字',
    detail: '太短的标题说不清对象和结果。',
    test: title => ({ pass: [...title].length >= 15, hit: [...title].length < 15 ? [`${[...title].length} 字`] : [] })
  },
  {
    id: 'title.voice',
    label: '标题要像在跟人说话（含我／你或语气词）',
    detail: '没有称谓和语气时，读者读起来像产品说明书。',
    test: title => {
      const hit = VOICE.filter(word => title.includes(word));
      return { pass: hit.length > 0, hit: [] };
    }
  },
  {
    id: 'title.no-jargon',
    label: '标题不许出现行话',
    detail: '读者看不懂就不会点。',
    test: title => {
      const hit = JARGON.filter(word => title.includes(word));
      return { pass: hit.length === 0, hit };
    }
  },
  {
    id: 'title.no-filler',
    label: '标题不许用三字评价充数',
    detail: '「值得看」「我觉得值」这类词是结论不是理由。',
    test: title => {
      const hit = FILLER.filter(word => title.includes(word));
      return { pass: hit.length === 0, hit };
    }
  }
];

export function checkTitle(title) {
  const results = COPY_RULES.map(rule => {
    const outcome = rule.test(title);
    return { id: rule.id, label: rule.label, passed: outcome.pass, evidence: outcome.hit };
  });
  return { passed: results.every(item => item.passed), results };
}
