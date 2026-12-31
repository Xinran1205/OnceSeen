// 只处理合成重放。此模块留在验收进程，绝不能随核对函数交给应用或 Worker。
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'

// Independently frozen v2 oracle. Never fill a missing card or paragraph from it.
const week = [Date.UTC(2026,11,20,16),Date.UTC(2026,11,27,16)]
const previous = Date.UTC(2026,11,24,3)
const current = Date.UTC(2026,11,29,1)
const expected = {
  Q00: {week:[]},
  Q01: {prefer:['v1','v4']},
  Q02: {week:['v1']},
  Q17: {prefer:['v4','v1','v0'], week:['v4']},
  Q17b:{prefer:['v1','v4','v0'], week:['v1']}
}
const titleText = '给助手一段更长的过去'
const caption = '图二把长期记忆分为三类。'

export function bindCards({name,plan,cards,observed,period,authorized}) {
  assert.equal(authorized,true,'授权不连续')
  assert.equal(plan.queryAt,Date.UTC(2026,11,29,4))
  assert.equal(plan.grantAt,name === 'Q00' ? Date.UTC(2026,11,29,2) : Date.UTC(2026,11,14,1))
  assert.equal(plan.timeZone,'Asia/Shanghai')
  assert.deepEqual(plan.previousWeek,week)
  const order = expected[name]?.[period]
  assert.ok(Array.isArray(order) && cards.length === order.length,'时间约束或候选数量不符')
  const swapped = name === 'Q17'
  const events = {
    v1:['A1','https://alpha.test/articles/17',swapped ? current : previous],
    v4:['B1','https://beta.test/articles/42',swapped ? previous : current],
    v0:['Z1','https://alpha.test/articles/99',Date.UTC(2026,11,17,2)]
  }
  return cards.map((card,i) => {
    assert.deepEqual(Object.keys(card).sort(),['at','quote','title','url'])
    const {url,at,title,quote} = card
    const visits = observed.filter(v => v.url === url && v.at === at)
    assert.equal(visits.length,1,'未观察到访问或同毫秒访问不唯一')
    const {event,version,foreground,paragraphs} = visits[0]
    assert.ok(foreground === true && visits[0].title === title && title === titleText,'缺少前台原件')
    assert.ok(quote !== title && Array.from(quote).length <= 300 &&
      paragraphs.filter(p => p === quote).length === 1,'只允许唯一的原文短段')
    assert.ok(event === order[i] && isDeepStrictEqual([version,url,at],events[event]),'访问、版本或排名不符')
    assert.ok(isDeepStrictEqual(paragraphs,['Agent 如何保留以前的经历？',caption]) &&
      quote === paragraphs[1],'原段不符')
    const within = week[0] <= at && at < week[1]
    assert.ok(period === 'prefer' || within,'硬条件之外')
    return {url,at,title,quote,within,event,version,paragraph:'p2'}
  })
}

// Keep only a yes/no continuity signal in the test page. Never export a grant ID.
export async function startBinding(name,plan,app,hosts) {
  const check = await app.evaluateHandle(hosts => {
    let active = true
    const sites = hosts.map(h => document.querySelector('[data-testid="site-' + h + '"]'))
    const invalidate = () => { active = false }
    chrome.permissions.onRemoved.addListener(invalidate)
    window.addEventListener('pagehide',invalidate)
    for (const site of sites) {
      new MutationObserver(invalidate).observe(site,{attributes:true,attributeFilter:['data-enabled','data-held']})
    }
    return async () => await chrome.permissions.contains({origins:hosts.map(h => 'https://' + h + '/*')})
      && active && sites.every(s => s.isConnected && s.dataset.enabled === 'true' && s.dataset.held === 'false')
  },hosts)
  const authorized = () => check.evaluate(fn => fn())
  const observed = []
  const rows = []
  return {
    async observe(source,visit) {
      const page = await source.evaluate(() => {
        const article = document.querySelector('article[data-onceseen="public"]')
        const paragraphs = [...article.querySelectorAll(':scope > p')]
        return {
          url:location.href, title:article.querySelector(':scope > h1').innerText,
          paragraphs:paragraphs.map(p => p.innerText),
          foreground:document.visibilityState === 'visible' && document.hasFocus() &&
            paragraphs.every(p => p.checkVisibility())
        }
      })
      assert.ok(await authorized() && page.foreground,'访问时失去授权或前台资格')
      const original = plan.pages[visit.page]
      assert.ok(page.url === original.url && page.title === original.title &&
        isDeepStrictEqual(page.paragraphs,[original.p1,original.p2]),'实际加载版本不符')
      observed.push({...page,at:visit.at,event:visit.id,version:visit.page})
    },
    async capture(cards) {
      const results = app.getByTestId('results')
      const period = await results.getAttribute('data-period')
      const bound = bindCards({name,plan,cards,observed,period,authorized:await authorized()})
      const summary = await results.locator('.summary').innerText()
      assert.ok(summary.includes(period === 'prefer' ? '优先上周' : '只看上周') &&
        summary.includes('2026/12/21 – 2026/12/27'),'可见日期范围不符')
      for (const [i,card] of bound.entries()) {
        const item = app.getByTestId('card').nth(i)
        const timestamp = new Date(card.at + 8*3600_000).toISOString().slice(0,16)
          .replaceAll('-','/').replace('T',' ')
        assert.ok(await item.isVisible() && await item.locator('.source bdi').innerText() === card.url.slice(8))
        assert.equal(await item.locator('time').innerText(),timestamp + ' 前台出现')
        if (period === 'prefer') {
          assert.ok((await item.innerText()).includes(card.within ? '符合上周线索' : '时间不在上周'))
        }
      }
      rows.push({name,mode:period === 'prefer' ? 'prefer' : 'require',cards:bound,landing:null})
    },
    async landed(target,status) {
      const row = rows.at(-1)
      assert.ok(await authorized() && row?.cards.length && !row.landing)
      assert.equal(status,name === 'Q02' ? 'changed' : 'located')
      assert.equal(await target.locator('article > p').nth(1).evaluate(p => p.hasAttribute('data-onceseen-hit')),
        status === 'located')
      row.landing = status
    },
    async finish() {
      assert.ok(await authorized(),'导出前已失效')
      assert.deepEqual(rows.map(r => r.mode),Object.keys(expected[name]).map(p => p === 'week' ? 'require' : p))
      assert.ok(rows.every(r => r.cards.length ? r.landing !== null : r.landing === null))
      return rows
    }
  }
}
