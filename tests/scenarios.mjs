// 仅供出题与验收。重放器向浏览器提供页面，不能把题号、访问标签或答案注入产品。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'

const { parse } = createRequire(new URL('../tools/quality/package.json', import.meta.url))('yaml')
const fixture = parse(readFileSync(new URL('../docs/evaluation/fixture.yaml', import.meta.url), 'utf8'))
assert.equal(fixture.version, 2, '换底稿后须先复核独立答案')
const at = local => Date.parse(local + '+08:00')
const firstDay = hour => at('2026-12-29T' + hour + ':00:00')
const question = '上周好像看过一篇 Agent 长期记忆的文章，有张分类图'

// Windows may deny replacement while the lab service has clock.txt open.
// Retry only the atomic rename of this tick, never a visit or product request.
export async function setClock(data, ms) {
  const next = join(data, 'clock.next')
  const target = join(data, 'clock.txt')
  await writeFile(next, String(ms), {encoding:'ascii',flag:'wx'})
  for (let i=0; ; i++) {
    try {
      await rename(next, target)
      return i
    } catch (error) {
      if (i >= 40 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error
      await delay(10)
    }
  }
}

// 业务时钟只供测试驱动设置。会话超时仍由产品的单调时钟负责。
export function scenario(id, { swapped = true } = {}) {
  if (id === 'Q18') return historyScenario()
  const queries = {
    Q00: '记忆',
    Q01: question,
    Q02: '只查上周的 Agent 长期记忆文章，记得图二分为三类',
    Q03: '上周好像打开了讲 Agent 长期记忆的文章，提到图二分为三类，哪篇可能是',
    Q04: '只查上周的这句“图二把长期记忆分为三类”',
    Q07: question,
    Q13a: '只看上周的 Agent 长期记忆文章',
    Q13b: '只看上周的 Agent 长期记忆文章',
    Q13c: '只看上周的 Agent 长期记忆文章',
    Q14: '那篇 Agent 文章的分类图是什么颜色',
    Q17: question
  }
  assert.ok(Object.hasOwn(queries, id), '未知题号 ' + id)
  const first = id === 'Q00'
  const swap = id === 'Q17' && swapped
  const events = first ? [] : fixture.visits.filter(v => id !== 'Q04' || v.id !== 'v1')
  if (id === 'Q02') events.push(fixture.revision)
  const visits = first ? [
    { id: 'old', page: 'A1', at: firstDay('09') },
    { id: 'new', page: 'A1', at: firstDay('11') }
  ] : events.map(({ id, page, at }) => ({ id, page, at: Date.parse(at) }))
  const pages = Object.fromEntries(visits.map(({ page }) => [page, { ...fixture.pages[page] }]))
  const previousWeek = fixture.previous_week.map(Date.parse)
  if (id === 'Q03') visits.find(v => v.id === 'v4').at = at('2026-12-25T09:00:00')
  if (id === 'Q07') pages.B1.extra = Array(10).fill(pages.B1.p2)
  if (id.startsWith('Q13')) {
    const [start, end] = previousWeek
    visits.find(v => v.id === 'v1').at = {Q13a: start, Q13b: end - 1000, Q13c: end}[id]
  }
  if (id === 'Q14') {
    delete pages.A1.p2
    delete pages.B1.p2
  }
  if (id === 'Q17') {
    if (swap) {
      const a = visits.find(v => v.id === 'v1')
      const b = visits.find(v => v.id === 'v4')
      const oldAt = a.at
      a.at = b.at
      b.at = oldAt
    }
    pages.Z1 = { ...pages.A1, url: 'https://alpha.test/articles/99' }
    visits.push({ id: 'v0', page: 'Z1', at: at('2026-12-17T10:00:00') })
  }
  return {
    id, swapped: swap, pages, visits: visits.sort((a, b) => a.at - b.at),
    grantAt: first ? firstDay('10') : at('2026-12-14T09:00:00'),
    queryAt: Date.parse(fixture.query_at), previousWeek,
    timeZone: 'Asia/Shanghai',
    query: queries[id],
    hardQuery: first ? '只看上周的记忆' : '只看上周的 Agent 长期记忆文章，有张分类图'
  }
}

// Extend Q02 with the four-source retrieval counterexample and one
// earlier matching edition. Keep the hidden selection out of the pages.
function historyScenario() {
  const {pages,visits,timeZone,grantAt,queryAt} = scenario('Q02')
  const url = n => 'https://alpha.test/articles/' + n
  for (const version of [pages.A1,pages.A2,pages.B1]) {
    version.p3 = '例如，错过末班车是一次具体经历。'
  }
  pages[31] = {url:url(31),title:'给 Agent 配长期记忆',p1:'用日志留存任务进度。'}
  pages[32] = {url:url(32),title:'Agent 的长期记忆怎么清理',p1:'旧事件到期后重新计算。'}
  pages[33] = {url:url(33),title:'长期记忆与 Agent 的检索',p1:'支持分词和向量方法。'}
  pages.early = {...pages[33],p1:'图二展示词法检索。'}
  pages.C1.p3 = '图二记录数字跨度。'
  pages.tide = {url:url(91),title:'海边图二',p1:'潮间带观察笔记。',p2:'白鹭停在礁石上。'}
  pages.edit = {...pages.tide,p2:'退潮后露出一片贝壳。'}
  pages.long = {url:url(95),title:'窑址考古',p1:'泥'.repeat(2000),
    p2:'陶轮铭文' + '纹'.repeat(1995) + '末',p3:'釉'.repeat(2000),extra:Array(17).fill('瓷'.repeat(2000))}
  visits.push({page:31,at:at('2026-12-25T11:00:00')}, {page:32,at:at('2026-12-26T11:00:00')},
    {page:'early',at:at('2026-12-26T16:00:00')}, {page:33,at:at('2026-12-27T11:00:00')},
    {page:'tide',at:firstDay('07')}, {page:'edit',at:firstDay('08')},
    {page:'tide',at:firstDay('11')}, {page:'long',at:at('2026-12-29T11:45:00')})
  return {id:'Q18', query:question, pages, visits:visits.sort((a,b) => a.at - b.at), timeZone,grantAt,queryAt}
}

const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function renderArticle({ url, title, p1, p2, p3, extra = [] }) {
  const heading = '<h1>' + escapeText(title) + '</h1>'
  const body = [p1, p2, p3, ...extra].filter(p => p !== undefined).map(p => '<p>' + escapeText(p) + '</p>').join('')
  const content = /^https:\/\/(?:alpha|beta)\.test\/articles\/\d+$/.test(url)
    ? '<article data-onceseen="public">' + heading + body + '</article>'
    : '<main>' + heading + body + '</main>'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="icon" href="data:,">' +
    '<title>' + escapeText(title) + '</title></head><body>' + content + '</body></html>'
}

// 在首次浏览前安装。按访问顺序 show 当前版本，同址改稿只影响之后的真实导航。
export async function routeArticles(context, initial = []) {
  const active = new Map()
  const blocked = []
  const opened = []
  function show(page) {
    assert.match(page.url, /^https:\/\/(?:alpha|beta)\.test\/(?:articles|account)\/\d+$/)
    active.set(page.url, renderArticle(page))
  }
  for (const page of initial) {
    assert.ok(!active.has(page.url), '同址只预置初版，改稿时调用 show')
    show(page)
  }
  await context.setOffline(true)
  await context.routeWebSocket(/.*/, socket => {
    blocked.push(socket.url())
    return socket.close()
  })
  await context.route('**/*', route => {
    const request = route.request()
    const url = request.url()
    if (url.startsWith('chrome-extension://')) return route.continue()
    if (request.method() === 'GET' && request.isNavigationRequest() && !request.serviceWorker()) {
      // Chrome 新标签的首次请求可能早于 Playwright 取得 frame，不能猜测它属于主文档。
      let frame
      try {
        frame = request.frame()
      } catch {
        blocked.push('missing-frame ' + url)
        return route.abort('blockedbyclient')
      }
      if (frame.parentFrame() === null) {
        opened.push(url)
        if (active.has(url)) return route.fulfill({
          status: 200, contentType: 'text/html; charset=utf-8',
          headers: { 'cache-control': 'no-store' }, body: active.get(url)
        })
      }
    }
    blocked.push(url)
    return route.abort('blockedbyclient')
  })
  return { show, opened, blocked }
}

// 只对照事先冻结的判据。不得由产品排序、当前页面或可变的重放事件反推正确答案。
export function assertFirstDay({ beforeCount, afterCount, previousWeek, today }) {
  assert.equal(beforeCount, 0, '授权后切回旧页不能补录')
  assert.equal(afterCount, 1, '重新导航后只应新增一条')
  assert.equal(previousWeek, 'uncovered', '上周未覆盖')
  assert.equal(today, 'no-match', '今日已查无匹配')
}

function target({ id, swapped }) {
  if (id === 'Q17' && swapped) return 'https://beta.test/articles/42'
  return 'https://alpha.test/articles/17'
}

// Q17 的日期硬筛要检查整屏，不能把本周或更早的副本藏在正确首卡之后。
export function assertHardWeek(plan, cards) {
  assert.equal(plan.id, 'Q17')
  assert.ok(cards.length > 0 && cards.length <= 3, '首屏候选数')
  assert.equal(cards[0].url, target(plan), '上周首卡')
  assert.equal(new Set(cards.map(card => card.url)).size, cards.length, '重复来源')
  const allowed = new Map([
    [target(plan), at('2026-12-24T11:00:00')],
    ['https://alpha.test/articles/24', at('2026-12-25T14:00:00')]
  ])
  for (const card of cards) {
    assert.ok(allowed.has(card.url), '范围外来源')
    assert.equal(card.at, allowed.get(card.url), '访问与时间不符')
  }
}

// beforeClick 和 opened 分别为查询至点击前、点击至落点的顶层导航。highlighted 取自实际段落。
export function assertRecall(plan, { card, beforeClick, opened, final }) {
  const { id } = plan
  assert.ok(['Q00', 'Q01', 'Q02', 'Q17'].includes(id))
  const url = target(plan)
  const seen = id === 'Q00' ? at('2026-12-29T11:00:00') : at('2026-12-24T11:00:00')
  const quote = '图二把长期记忆分为三类。'
  const changed = id === 'Q02'
  assert.equal(card.url, url, '首卡来源')
  assert.equal(card.at, seen, '原访问时间')
  assert.equal(card.title, '给助手一段更长的过去', '原访问标题')
  assert.equal(card.quote, quote, '原访问第二段')
  assert.deepEqual(beforeClick, [], '查询不应打开网页')
  assert.deepEqual(opened, [url], '只打开所选原件一次')
  assert.equal(final.url, url, '最终来源')
  assert.equal(final.p2, changed ? '修订后只讨论短期缓存。' : quote, '最终版本')
  assert.equal(final.highlighted, !changed, '改稿不得高亮，原版应定位第二段')
  assert.equal(final.status, changed ? 'changed' : 'located', '定位状态')
}
