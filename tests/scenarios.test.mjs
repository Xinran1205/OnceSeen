import assert from 'node:assert/strict'
import test from 'node:test'
import { assertFirstDay, assertHardWeek, assertRecall, renderArticle, routeArticles, scenario } from './scenarios.mjs'

// 构造一份可被验收或拒绝的观测记录，不调用产品，也不从判分器取得正确答案。
function observed(plan, visitId, landing) {
  const visit = plan.visits.find(v => v.id === visitId)
  const { url, title, p2 } = plan.pages[visit.page]
  const destination = plan.pages[landing ?? visit.page]
  return {
    card: { url, title, at: visit.at, quote: p2 },
    beforeClick: [], opened: [url],
    final: { url: destination.url, p2: destination.p2, status: 'located', highlighted: true }
  }
}

test('Q00 先打开、再授权、再导航。切回旧页、提前报保存和混淆两种空状态均不通过', () => {
  const plan = scenario('Q00')
  const [old, fresh] = plan.visits
  assert.deepEqual([old.at, plan.grantAt, fresh.at, plan.queryAt],
    [9, 10, 11, 12].map(hour => Date.UTC(2026, 11, 29, hour - 8)))
  assert.equal(plan.timeZone, 'Asia/Shanghai')
  assert.equal(old.page, fresh.page)
  const first = { beforeCount: 0, afterCount: 1, previousWeek: 'uncovered', today: 'no-match' }
  assertFirstDay(first)
  for (const bad of [{ beforeCount: 1 }, { afterCount: 0 }, { afterCount: 2 },
    { previousWeek: 'no-match' }, { today: 'uncovered' }]) {
    assert.throws(() => assertFirstDay({ ...first, ...bad }), { code: 'ERR_ASSERTION' })
  }
  assertRecall(plan, observed(plan, 'new'))
  assert.throws(() => assertRecall(plan, observed(plan, 'old')), /原访问时间/)
})

test('Q01 始终核对首卡、点击意图、实际跳转与最终定位，正文相同不能补救错链', () => {
  const plan = scenario('Q01')
  const good = observed(plan, 'v1')
  const other = observed(plan, 'v4')
  assert.equal(good.card.quote, other.card.quote)
  assertRecall(plan, good)
  const bad = [
    [{ card: { ...other.card, at: good.card.at } }, /首卡来源/],
    [{ card: { ...good.card, at: other.card.at } }, /原访问时间/],
    [{ card: { ...good.card, quote: plan.pages.A1.p1 } }, /原访问第二段/],
    [{ beforeClick: good.opened }, /查询不应打开/],
    [{ opened: [...good.opened, ...good.opened] }, /只打开/],
    [{ opened: other.opened }, /只打开/],
    [{ final: other.final }, /最终来源/],
    [{ final: { ...good.final, highlighted: false } }, /高亮/]
  ]
  for (const [change, reason] of bad) assert.throws(() => assertRecall(plan, { ...good, ...change }), reason)
})

test('Q02 同址新版不能替换历史段落，改稿和错误高亮均可独立识别', () => {
  const plan = scenario('Q02')
  const old = observed(plan, 'v1')
  const changed = observed(plan, 'v1', 'A2')
  assert.equal(changed.card.url, changed.final.url)
  assert.throws(() => assertRecall(plan, old), /最终版本/)
  assert.throws(() => assertRecall(plan, changed), /高亮/)
  changed.final.highlighted = false
  assert.throws(() => assertRecall(plan, changed), /定位状态/)
  changed.final.status = 'changed'
  assertRecall(plan, changed)
  changed.card.quote = plan.pages.A2.p2
  assert.throws(() => assertRecall(plan, changed), /原访问第二段/)
  assert.equal(scenario('Q01').pages.A2, undefined)
})

test('Q17 双向换时，固定选甲、固定选乙、总选最早或最新都过不了两组题', () => {
  for (const swapped of [true, false]) {
    const plan = scenario('Q17', { swapped })
    const [start, end] = plan.previousWeek
    const copies = plan.visits.filter(v => plan.pages[v.page].p2 === plan.pages.A1.p2)
    assert.deepEqual(copies.map(v => v.id), swapped ? ['v0', 'v4', 'v1'] : ['v0', 'v1', 'v4'])
    assert.ok(plan.grantAt < copies[0].at && copies[0].at < start && start <= copies[1].at &&
      copies[1].at < end && end <= copies[2].at && copies[2].at < plan.queryAt)
    assert.equal(plan.pages.Z1.url, 'https://alpha.test/articles/99')
    const answer = observed(plan, swapped ? 'v4' : 'v1')
    assertRecall(plan, answer)
    assertHardWeek(plan, [answer.card, observed(plan, 'v3').card])
    assert.throws(() => assertHardWeek(plan, [answer.card, answer.card]), /重复来源/)
    for (const wrong of [copies[0], copies[2]]) {
      const bad = observed(plan, wrong.id)
      assert.throws(() => assertRecall(plan, bad), /首卡来源/)
      assert.throws(() => assertHardWeek(plan, [answer.card, bad.card]), /范围外来源/)
    }
  }
})

test('页面只含可见文本，合成排除页、题号、文件和答案不进入公开模板', () => {
  const plan = scenario('Q01')
  assert.match(renderArticle(plan.pages.A1), /<body><article data-onceseen="public"><h1>.*<\/h1><p>.*<\/p><p>.*<\/p><\/article><\/body>/)
  assert.doesNotMatch(renderArticle(plan.pages.X1), /<article/)
  assert.match(renderArticle(plan.pages.X1), /蓝杉九四七/)
  const html = renderArticle({ ...plan.pages.A1, title: '<b>&', p3: '<script>test</script>' })
  assert.match(html, /<h1>&lt;b&gt;&amp;<\/h1>/)
  assert.match(html, /<p>&lt;script&gt;test&lt;\/script&gt;<\/p>/)
  assert.doesNotMatch(html, /alpha\.test|Q01|v1|A1|<script>/)
  assert.doesNotMatch(JSON.stringify(plan), /hidden|intended|\.pdf|scripted_terms|repost/)
})

// 单测拦截回调，浏览器实际导航、授权和落点另由端到端验收。
test('内存路由只交付预置的合成导航，拒绝越界请求，不读取文件或转发到网络', async () => {
  let handle, socket
  const context = {
    setOffline(value) { assert.equal(value, true) },
    route(pattern, fn) { assert.equal(pattern, '**/*'); handle = fn },
    routeWebSocket(pattern, fn) { socket = fn }
  }
  const { A1, A2, B1 } = scenario('Q02').pages
  const site = await routeArticles(context, [A1])
  function navigate(url, options = {}) {
    return handle({
      request: () => ({ url: () => url, method: () => 'GET', isNavigationRequest: () => true,
        serviceWorker: () => null, frame: () => ({ parentFrame: () => null }), ...options }),
      fulfill: response => response.body, abort: () => 'blocked', continue: () => 'extension'
    })
  }
  assert.equal(navigate(A1.url), renderArticle(A1))
  site.show(A2)
  assert.equal(navigate(A1.url), renderArticle(A2))
  assert.equal(navigate('chrome-extension://abcdefghijklmnopabcdefghijklmnop/index.html'), 'extension')
  assert.deepEqual(site.opened, [A1.url, A1.url])
  assert.deepEqual(site.blocked, [])
  for (const url of [B1.url, A1.url + '?x=1', 'http://alpha.test/articles/17', 'https://other.test/', 'file:///D.pdf']) {
    assert.equal(navigate(url), 'blocked')
  }
  for (const override of [{ method: () => 'POST' }, { isNavigationRequest: () => false },
    { frame: () => ({ parentFrame: () => ({}) }) }, { serviceWorker: () => ({}) }]) {
    assert.equal(navigate(A1.url, override), 'blocked')
  }
  assert.equal(socket({ url: () => 'wss://alpha.test/', close: () => 'closed' }), 'closed')
  assert.equal(site.blocked.length, 10)
  assert.equal(navigate(A1.url, { frame() { throw new Error('frame not yet available') } }), 'blocked')
  assert.equal(site.blocked.at(-1), 'missing-frame ' + A1.url)
  assert.throws(() => site.show({ ...A1, url: 'https://other.test/articles/17' }), /alpha/)
})
