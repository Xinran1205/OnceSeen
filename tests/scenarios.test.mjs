import assert from 'node:assert/strict'
import test from 'node:test'
import { assertFirstDay, assertHardWeek, assertRecall, renderArticle, routeArticles, scenario } from './scenarios.mjs'
import { checkRetrieval } from './retrieval.mjs'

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

test('检索题只改变题设指定的访问或正文，日期和 HTML 均可直接复核', () => {
  const original = scenario('Q01')
  const tie = scenario('Q03')
  assert.deepEqual(tie.pages, original.pages)
  assert.deepEqual(tie.visits.map(v => v.id), ['v1', 'v2', 'v4', 'v3'])
  assert.equal(tie.visits[2].at, Date.parse('2026-12-25T09:00:00+08:00'))
  const missing = scenario('Q04')
  assert.deepEqual(missing.visits, original.visits.slice(1))
  assert.equal(missing.pages.A1, undefined)
  const repeated = scenario('Q07')
  assert.deepEqual(repeated.visits, original.visits)
  assert.equal(repeated.query, original.query)
  const html = renderArticle(repeated.pages.B1)
  assert.equal(html.match(/<p>图二把长期记忆分为三类。<\/p>/g).length, 11)
  assert.equal(html.match(/<p>/g).length, 12)
  assert.doesNotMatch(html, /extra|Q07|B1|v4/)
  const missingImage = scenario('Q14')
  for (const key of ['A1', 'B1']) {
    const article = renderArticle(missingImage.pages[key])
    assert.equal(article.match(/<p>/g).length, 1)
    assert.match(article, /<p>Agent 如何保留以前的经历？<\/p>/)
    assert.doesNotMatch(article, /图二|<img|颜色/)
  }
  assert.deepEqual(missingImage.pages.C1, original.pages.C1)
  assert.deepEqual(scenario('Q01'), original, '同一进程重放不能污染基础夹具')
})

// 只替换可见观测，避免用判据反推输入。端到端运行时由真实页面提供同一组字段。
function replay(plan, { feedback = '', override, state = 'no-match' } = {}) {
  const name = plan.id
  let cards = []
  let period
  return checkRetrieval({
    name, plan, app: { url: () => 'chrome-extension://test/recall.html' },
    site: { opened: [], blocked: [] },
    search(query, filter = 'auto') {
      period = filter === 'all' ? 'all' : name.startsWith('Q13') ? 'week' : 'prefer'
      cards = plan.visits.filter(v => ['A1', 'B1'].includes(v.page))
        .filter(v => period !== 'week' || v.at < plan.previousWeek[1])
        .map(v => {
          const { url, title, p1, p2 } = plan.pages[v.page]
          return { url, title, quote: p2 ?? p1, at: v.at }
        })
      if (override) override(cards, period)
      return cards
    },
    empty(query, filter) {
      assert.equal(query, plan.query)
      assert.equal(filter, 'auto')
      cards = []
      period = name === 'Q14' ? 'all' : 'week'
      return state
    },
    ui(id) {
      if (id === 'results') return { getAttribute: () => period, innerText: () => feedback }
      if (id === 'open') return { count: () => cards.length }
      if (id === 'card') return { allInnerTexts: () => cards.map(card => card.url + ' ' +
        (card.at < plan.previousWeek[1] ? '符合上周线索' : '时间不在上周')) }
      assert.fail(id)
    }
  })
}

test('并列候选须追问，重复正文不能改排名，缺少上周证据不能借用本周原件', async () => {
  const feedback = '有多篇文章符合线索，你还记得是哪个站点吗？'
  await replay(scenario('Q03'), { feedback, override: cards => cards.reverse() })
  await assert.rejects(replay(scenario('Q03')), /追问站点/)
  await assert.rejects(replay(scenario('Q03'), { feedback, override: cards => cards.pop() }), /逐卡/)
  // C1 的短期记忆和正文指令碰巧含“期记”“记忆”“打开”，不能借叙事动词入选。
  const noise = scenario('Q03')
  const c = noise.pages.C1
  await assert.rejects(replay(noise, { feedback, override: cards => cards.push({
    url: c.url, title: c.title, at: noise.visits.find(v => v.id === 'v3').at, quote: c.p1
  }) }), /逐卡/)
  await replay(scenario('Q07'))
  await assert.rejects(replay(scenario('Q07'), { override: cards => cards.reverse() }), /逐卡/)
  await replay(scenario('Q04'))
  await assert.rejects(replay(scenario('Q04'), { feedback: '另有 Agent 长期记忆分类图.pdf' }), /pdf/)
  await assert.rejects(replay(scenario('Q04'), { state: 'uncovered' }), /未覆盖/)
})

test('Q13 周界精确到秒，错时、漏存和假空结果均失败', async () => {
  for (const [name, stamp] of [['Q13a', '21T00:00:00'], ['Q13b', '27T23:59:59'], ['Q13c', '28T00:00:00']]) {
    const plan = scenario(name)
    assert.equal(plan.visits.find(v => v.id === 'v1').at, Date.parse('2026-12-' + stamp + '+08:00'))
    await replay(plan)
    await assert.rejects(replay(plan, { override: cards => { cards[0].at += 1000 } }), /逐卡/)
    await assert.rejects(replay(plan, { override: cards => cards.shift() }), /逐卡/)
  }
  await assert.rejects(replay(scenario('Q13c'), { state: 'uncovered' }), /未覆盖/)
})

test('Q14 要有可检索的文字对照，没有图片必须明说且不能猜颜色', async () => {
  const feedback = '只核对了文字，未保存图片。'
  await replay(scenario('Q14'), { feedback })
  await assert.rejects(replay(scenario('Q14')), /图像证据/)
  await assert.rejects(replay(scenario('Q14'), { feedback: feedback + '大概是蓝色' }), /蓝/)
  await assert.rejects(replay(scenario('Q14'), { feedback, override: cards => cards.pop() }), /逐卡/)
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
