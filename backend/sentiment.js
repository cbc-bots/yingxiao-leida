'use strict';

const POSITIVE = ['满意', '划算', '优惠', '稳定', '推荐', '好用', '快速', '方便', '便宜', '不错', '值得', '省钱', '清楚', '顺畅'];
const NEGATIVE = ['投诉', '不满', '贵', '太贵', '涨价', '断网', '卡顿', '限速', '掉线', '不稳定', '麻烦', '收费', '违约', '坑人', '失望', '难办', '担忧', '问题', '不清楚', '售后差'];
const THEMES = [
  ['办理咨询', ['怎么办', '咋办', '办理', '哪里办', '还能办', '在哪办', '怎么弄', '求推荐', '新装', '携转']],
  ['费用与报价', ['安装费', '调试费', '调测费', '多少钱', '收费', '贵不贵', '月费', '首年', '押金', '返还']],
  ['合约与续费', ['到期', '违约', '合约', '长期', '续费', '优惠期', '恢复价']],
  ['号码与资格', ['办卡', '手机号', '改套餐', '不换号', '老用户', '存量', '携入', '资格']],
  ['网络体验', ['网速', '信号', '限速', '延迟', '断网', '卡顿', '稳定']],
  ['覆盖与装机', ['覆盖', '小区', '楼宇', '端口', '装机', '施工', '物业']],
  ['服务与售后', ['客服', '售后', '故障', '退订', '设备归还', '赔偿', '投诉']],
];

function hits(text, words) {
  const body = String(text || '').toLocaleLowerCase();
  return words.reduce((sum, word) => sum + (body.split(word.toLocaleLowerCase()).length - 1), 0);
}

function analyze(text) {
  const body = String(text || '').slice(0, 30000);
  const positiveHits = hits(body, POSITIVE);
  const negativeHits = hits(body, NEGATIVE);
  const score = positiveHits + negativeHits ? Number(((positiveHits - negativeHits) / (positiveHits + negativeHits)).toFixed(2)) : 0;
  const label = score >= 0.2 ? '偏正面' : score <= -0.2 ? '偏负面' : '中性/未命中';
  const topics = THEMES.map(([name, words]) => ({ name, count: hits(body, words) })).filter(item => item.count > 0).sort((a, b) => b.count - a.count);
  return { score, label, positiveHits, negativeHits, topics, confidence: body.trim().length < 80 ? '低' : '一般' };
}

function summarize(items) {
  const eligible = items.filter(item => !item.isDemo && `${item.title || ''} ${item.summary || ''} ${item.body || ''}`.trim().length >= 30);
  const counts = { '偏正面': 0, '偏负面': 0, '中性/未命中': 0 };
  const themes = new Map();
  for (const item of eligible) {
    const result = analyze(`${item.title || ''} ${item.summary || ''} ${item.body || ''}`);
    counts[result.label]++;
    for (const topic of result.topics) themes.set(topic.name, (themes.get(topic.name) || 0) + topic.count);
  }
  return {
    sampleCount: eligible.length,
    counts,
    themes: [...themes].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    method: '中文关键词命中与规则计分',
    caveat: '仅对已采集公开摘要和正文做线索归类；不是情感模型，未命中不代表没有态度，样本不代表人群比例。',
  };
}

module.exports = { analyze, summarize };
