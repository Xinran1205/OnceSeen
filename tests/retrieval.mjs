// 冻结的首屏答案。只从重放器取问题，来源、段落和时刻独立于可变页面与访问列表。
import assert from 'node:assert/strict'

const alpha = 'https://alpha.test/articles/17'
const beta = 'https://beta.test/articles/42'
const title = '给助手一段更长的过去'
const text = 'Agent 如何保留以前的经历？'
const caption = '图二把长期记忆分为三类。'
const a = { url: alpha, title, quote: caption, at: Date.UTC(2026, 11, 24, 3) }
const b = { url: beta, title, quote: caption, at: Date.UTC(2026, 11, 29, 1) }
const edges = {
  Q13a: Date.UTC(2026, 11, 20, 16),
  Q13b: Date.UTC(2026, 11, 27, 15, 59, 59),
  Q13c: Date.UTC(2026, 11, 27, 16)
}

export async function checkRetrieval({ name, app, plan, search, empty, site, ui }) {
  assert.equal(plan.id, name)
  const results = ui('results')
  async function expectCards(cards, expected, period, ordered = false) {
    assert.equal(await results.getAttribute('data-period'), period, '界面识别的时间约束')
    // 同等证据不强加顺序，只有 Q07 需要上周原件在先。
    const actual = ordered ? cards : [...cards].sort((x, y) => x.url.localeCompare(y.url))
    assert.deepEqual(actual, expected, '逐卡核对原站、标题、访问时间和原句')
    const visible = await ui('card').allInnerTexts()
    assert.equal(visible.length, cards.length)
    for (const [i, card] of cards.entries()) {
      assert.ok(visible[i].includes(card.url.slice('https://'.length)), '必须向用户展示各自的原站和路径')
      if (period === 'prefer') {
        const fits = name === 'Q03' || card.url === alpha
        assert.ok(visible[i].includes(fits ? '符合上周线索' : '时间不在上周'), '同文不能借用另一站的时间')
      }
    }
    return results.innerText()
  }

  async function noMatch(period) {
    assert.equal(await empty(plan.query, 'auto'), 'no-match', '已授权且有记录，缺少匹配不能解释成未覆盖')
    assert.equal(await results.getAttribute('data-period'), period)
    assert.equal(await ui('open').count(), 0, '空结果不可保留原件入口')
    return results.innerText()
  }

  if (name === 'Q03') {
    const friday = { ...b, at: Date.UTC(2026, 11, 25, 1) }
    const feedback = await expectCards(await search(plan.query), [a, friday], 'prefer')
    assert.match(feedback, /有多篇文章符合线索.*哪个站点/, '必须提示歧义并追问站点')
  } else if (name === 'Q04') {
    // 先排除缺库或解析失败，再验证相同原句不能冒用上周的日期。
    await expectCards(await search('“图二把长期记忆分为三类”', 'all'), [b], 'all')
    assert.doesNotMatch(await noMatch('week'), /\.pdf|下载记录|Agent 长期记忆分类图|beta\.test/i)
  } else if (name === 'Q07') {
    const feedback = await expectCards(await search(plan.query), [a, b], 'prefer', true)
    assert.doesNotMatch(feedback, /哪个站点/, '重复段落不能制造时间并列')
  } else if (Object.hasOwn(edges, name)) {
    const boundary = { ...a, at: edges[name] }
    // 同时验证时钟，防止事件漏记也被误判为正确排除。
    await expectCards(await search('Agent 长期记忆', 'all'), [boundary, b], 'all')
    if (name === 'Q13c') await noMatch('week')
    else await expectCards(await search(plan.query), [boundary], 'week')
  } else if (name === 'Q14') {
    await expectCards(await search('Agent', 'all'), [{ ...a, quote: text }, { ...b, quote: text }], 'all')
    const feedback = await noMatch('all')
    assert.match(feedback, /只核对了文字，未保存图片/, '解释图像证据缺失')
    assert.doesNotMatch(feedback, /图二把长期记忆分为三类|[红橙黄绿青蓝紫黑白棕灰粉]色|颜色是/)
  } else {
    assert.fail('未知检索题 ' + name)
  }
  assert.equal(app.url().split('/').at(-1), 'recall.html', '问题和答案不得进入页面地址')
  assert.deepEqual(site.opened, [], '检索不得打开原件或另发导航')
  assert.deepEqual(site.blocked, [], '检索不得触发额外请求')
}
