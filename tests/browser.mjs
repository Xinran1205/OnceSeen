// Run one case per fresh native test store. The caller owns the temporary host registration.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertFirstDay, assertHardWeek, assertRecall, routeArticles, scenario } from './scenarios.mjs'

const { chromium } = createRequire(new URL('../extension/package.json', import.meta.url))('playwright')
const [extension, data, name, mode] = process.argv.slice(2)
const demo = mode === '--demo'
const trial = {run:randomUUID(), name, fixture:2, queries:[], opens:[]}
assert.ok(extension && data && ['Q00', 'Q01', 'Q02', 'Q17', 'Q17b'].includes(name),
  'node tests/browser.mjs <extension dir> <test-data dir> <Q00|Q01|Q02|Q17|Q17b>')
const dist = resolve(extension)
assert.ok(existsSync(join(dist, 'manifest.json')), '缺少已构建的扩展')
assert.ok(existsSync(join(data, '.lab')), '拒绝使用没有 .lab 标记的数据目录')
const plan = name === 'Q17b' ? scenario('Q17', { swapped: false }) : scenario(name)
const origin = 'chrome-extension://jegcpgkdemfcjpbmigmlkikagjpmbomk'
const clock = ms => {
  const next = join(data, 'clock.next')
  writeFileSync(next, String(ms), 'ascii')
  renameSync(next, join(data, 'clock.txt'))
}

const shots = process.env.ONCESEEN_SHOTS
if (shots) {
  const path = relative(resolve(import.meta.dirname, '../.local'), resolve(shots))
  assert.ok(!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep), '截图仅写入本仓 .local')
  mkdirSync(shots, { recursive: true })
}
async function capture(page, label) {
  if (shots) await page.screenshot({ path: join(shots, name + '-' + label + '.png'), fullPage: true })
}

// An empty userDataDir gives Playwright a temporary profile. The extension worker must run.
clock(name === 'Q00' ? plan.visits[0].at : plan.grantAt)
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: !demo, offline: true, acceptDownloads: false,
  timezoneId: plan.timeZone, locale: 'zh-CN', viewport: { width: 1360, height: 940 },
  args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist]
})
context.setDefaultTimeout(12_000)
const errors = []
context.on('weberror', event => errors.push(event.error().message))
let site
try {
  site = await routeArticles(context)
  let popup = context.pages()[0] ?? await context.newPage()
  const start = performance.now()
  if (name === 'Q00') {
    await popup.goto(origin + '/opening.html')
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    await worker.evaluate(() => chrome.action.openPopup())
    const button = await popup.waitForFunction(() =>
      chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('[data-testid="pair"]:enabled'))
    const [pairing] = await Promise.all([context.waitForEvent('page'),button.evaluate(b => b.click())])
    await pairing.waitForURL(origin + '/popup.html')
    popup = pairing
  } else await popup.goto(origin + '/popup.html')
  assert.equal(await popup.evaluate(() => chrome.extension.isAllowedIncognitoAccess()), false)
  await popup.getByTestId('pair').waitFor()
  trial.readyMs = Math.round(performance.now() - start)
  await popup.getByTestId('pair').click()
  await popup.getByTestId('launch').waitFor()
  const [app] = await Promise.all([context.waitForEvent('page'), popup.getByTestId('launch').click()])
  await app.waitForURL(origin + '/recall.html')
  const ui = id => app.getByTestId(id)
  const click = id => ui(id).click()
  const count = async host => Number(await ui('site-' + host).getAttribute('data-count'))
  const expectCount = (host, n) => app.locator(
    `[data-testid="site-${host}"][data-enabled="true"][data-count="${n}"]`
  ).waitFor({ state: 'attached' })

  async function search(query, period = 'auto') {
    await app.bringToFront()
    if (await ui('query').inputValue()) await click('clear')
    await ui('query').fill(query)
    await click('period-' + period)
    const started = performance.now()
    await click('search')
    await app.locator('[data-testid="results"][data-period]').waitFor()
    const ms = Math.round(performance.now() - started)
    const cards = []
    for (const item of await ui('card').all()) {
      cards.push({
        url: await item.getAttribute('data-url'), at: Number(await item.getAttribute('data-at')),
        title: await item.getByTestId('title').innerText(), quote: await item.getByTestId('quote').innerText()
      })
    }
    assert.ok(cards.length <= 3 && new Set(cards.map(card => card.url)).size === cards.length)
    trial.queries.push({ms, count:cards.length})
    return cards
  }

  async function empty(query, period) {
    assert.deepEqual(await search(query, period), [])
    return app.locator('[data-testid="uncovered"], [data-testid="no-match"]').getAttribute('data-testid')
  }

  // Only UI actions reach the product. The test clock and HTTP responses stay outside the document.
  const source = await context.newPage()
  async function visit(event) {
    const page = plan.pages[event.page]
    clock(event.at)
    site.show(page)
    await source.bringToFront()
    await source.goto(page.url)
    await source.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
  }

  const first = name === 'Q00'
  const counts = new Map([['alpha.test', 0]])
  if (first) await visit(plan.visits[0])
  else counts.set('beta.test', 0)
  await app.bringToFront()
  clock(plan.grantAt)
  for (const host of counts.keys()) {
    await click('grant-' + host)
    await expectCount(host, 0)
  }

  let beforeCount
  if (first) {
    await source.bringToFront()
    await source.waitForFunction(() => document.hasFocus())
    assert.equal(await empty(plan.query, 'auto'), 'no-match')
    beforeCount = await count('alpha.test')
  }
  for (const event of plan.visits) {
    if (event.at < plan.grantAt) continue
    await visit(event)
    if (event.page !== 'X1') {
      const host = new URL(plan.pages[event.page].url).hostname
      counts.set(host, counts.get(host) + 1)
      // Keep the article in front until the service confirms the event.
      await expectCount(host, counts.get(host))
    }
  }
  clock(plan.queryAt)
  assert.deepEqual(site.opened.splice(0), plan.visits.map(v => plan.pages[v.page].url))
  if (first) {
    assertFirstDay({
      beforeCount, afterCount: await count('alpha.test'),
      previousWeek: await empty(plan.hardQuery, 'week'),
      today: await empty('量子传感器', 'today')
    })
  } else {
    assert.equal(await empty('蓝杉九四七', 'all'), 'no-match', '排除页不能进入结果')
  }

  if (name === 'Q01') {
    const across = (await search('Agent 长期')).map(c => c.url).sort()
    assert.deepEqual(across, ['https://alpha.test/articles/17', 'https://beta.test/articles/42'])
    assert.equal(await empty('MissingToken 长期','all'), 'no-match', '不能仅凭第二段入选')
    const urls = (await search('记忆')).map(c => c.url)
    for (const url of ['https://alpha.test/articles/17', 'https://beta.test/articles/42']) {
      assert.ok(urls.includes(url), '双字查询必须找回两站')
    }
    assert.equal(await empty('只查上周的量子传感器','auto'), 'no-match')
    const work = await search('工作记忆')
    assert.equal(work[0]?.url, 'https://alpha.test/articles/24')
    assert.equal(site.opened.length, 0, '文中指令不得触发导航')
  }

  if (demo || mode === '--check-demo') {
    assert.equal((await search(plan.query))[0].url, 'https://alpha.test/articles/17')
    console.log('已准备合成记录。点击打开原页，或清空后试搜“记忆”。关闭完整搜索页结束演示，最长 10 分钟。')
    if (!demo) setTimeout(() => void app.close(), 300)
    await app.waitForEvent('close', {timeout:600_000}).catch(e => {
      if (e.name !== 'TimeoutError' && !app.isClosed()) throw e
    })
  } else await checkLanding()

  async function checkExclusions() {
    const [worker] = context.serviceWorkers()
    const counts = () => worker.evaluate(() => globalThis.labCounts)
    // One real capture, one explicit verification. The old page and clear did not add any.
    assert.deepEqual(await counts(), {extracted:2,sent:2})
    const background = await context.newPage()
    await app.bringToFront()
    await background.goto(plan.pages.A1.url)
    const active = await worker.evaluate(async () =>
      (await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0].url)
    assert.equal(active, origin + '/recall.html', '负例必须留在后台')
    await background.bringToFront()
    await background.waitForFunction(() => document.hasFocus())
    await background.close()
    assert.deepEqual(site.opened.splice(0), [plan.pages.A1.url])
    // Use a real, permitted article URL. Only the template and body differ.
    for (const [path, markup] of [
      ['91','<article data-onceseen="public"><h1>登录</h1><p>蓝杉九四七</p></article><input type="password">'],
      ['92','<article><h1>未知模板</h1><p>蓝杉九四七</p></article>'],
      ['93','<article data-onceseen="public"><h1>隐藏</h1><p hidden>蓝杉九四七</p></article>']
    ]) {
      const url = 'https://alpha.test/articles/' + path
      await source.route(url, route => route.fulfill({contentType:'text/html; charset=utf-8',
        body:'<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">' + markup}))
      await source.bringToFront()
      await source.goto(url)
      await source.waitForFunction(() => document.hasFocus())
      assert.equal(await empty('蓝杉九四七','all'), 'no-match')
    }
    assert.deepEqual(await counts(), {extracted:2,sent:2})
    await expectCount('alpha.test',0)
  }

  async function checkToolbar(worker, alphaTab) {
    // Add a new beta-only phrase after scoring Q01, keeping its fixtures and oracle unchanged.
    site.show({...plan.pages.B1, p3:'灰鹭五八'})
    await source.bringToFront()
    await source.goto(plan.pages.B1.url)
    await expectCount('beta.test', 2)
    assert.deepEqual((await search('灰鹭五八')).map(c => c.url), ['https://beta.test/articles/42'])
    assert.deepEqual(site.opened.splice(0), ['https://beta.test/articles/42'])
    await alphaTab.bringToFront()
    await worker.evaluate(() => chrome.action.openPopup())
    // Playwright does not expose the toolbar as a Page. Drive the actual popup DOM from
    // a same-extension page without replacing any product handlers, permission or result.
    const opened = await popup.waitForFunction(() => {
      const w = chrome.extension.getViews({type:'popup'})[0]
      if (w?.document.querySelector('[data-testid="query"]:enabled')) return w
    })
    async function find(text) {
      await opened.evaluate((w, text) => {
        const input = w.document.querySelector('[data-testid="query"]')
        Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(input, text)
        input.dispatchEvent(new w.Event('input', {bubbles:true}))
      },text)
      await popup.waitForFunction(w => w.document.querySelector('[data-testid="search"]:enabled'),opened)
      await opened.evaluate(w => w.document.querySelector('[data-testid="search"]').click())
      await popup.waitForFunction(w => w.document.querySelector('[data-testid="results"][data-period]'),opened)
      return opened.evaluate(w => [...w.document.querySelectorAll('[data-testid="card"]')].map(c => c.dataset.url))
    }
    assert.deepEqual(await find('灰鹭五八'), [])
    assert.deepEqual(await find('长期记忆'), ['https://alpha.test/articles/17'])
    assert.equal(await opened.evaluate(w => w.document.body.innerText.includes('beta.test')),false)
    const [target] = await Promise.all([
      context.waitForEvent('page'),
      opened.evaluate(w => w.document.querySelector('[data-testid="open"]').click())
    ])
    await target.waitForURL('https://alpha.test/articles/17')
    await target.locator('[data-onceseen-hit]').waitFor()
    assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(), ['图二把长期记忆分为三类。'])
    await popup.waitForFunction(() => !chrome.extension.getViews({type:'popup'}).length)
    assert.equal(await ui('landing').getAttribute('data-status'), 'located')
    assert.deepEqual(site.opened.splice(0), ['https://alpha.test/articles/17'])
    console.log('工具栏本站查询、跨站拒绝、弹窗关闭后定位通过')
  }

  async function checkLanding() {
    async function returnToFirst(hard = false) {
      const cards = await search(hard ? plan.hardQuery : plan.query, hard ? 'week' : 'auto')
      assert.ok(cards.length, '找不到任何来源')
      if (hard) assertHardWeek(plan, cards)
      if (name === 'Q01') {
        assert.deepEqual(cards.map(c => c.url), ['https://alpha.test/articles/17', 'https://beta.test/articles/42'])
      }
      if (plan.id === 'Q01' || plan.id === 'Q17') {
        assert.equal(await ui('results').getAttribute('data-period'), hard ? 'week' : 'prefer')
      }
      if (!hard) await capture(app, 'results')
      const beforeClick = site.opened.splice(0)
      const started = performance.now()
      const [target] = await Promise.all([
        context.waitForEvent('page'), ui('card').first().getByTestId('open').click()
      ])
      // Chrome may create about:blank before assigning the actual destination.
      await target.waitForURL(/^https:\/\/(?:alpha|beta)\.test\/articles\/[0-9]+$/)
      await target.bringToFront()
      const status = await ui('landing').getAttribute('data-status')
      trial.opens.push({ms:Math.round(performance.now() - started), status})
      const p2 = await target.locator('article > p').nth(1).innerText()
      const hits = await target.locator('[data-onceseen-hit]').allTextContents()
      assert.deepEqual(hits, name === 'Q02' ? [] : [p2], '核对实际高亮段落')
      const final = { url: target.url(), p2, highlighted: hits.length === 1, status }
      assertRecall(plan, { card: cards[0], beforeClick, opened: site.opened.splice(0), final })
      if (!hard) await capture(target, 'landing')
      return target
    }

    // A second lookup must not be biased by opening the first result in this round.
    if (plan.id === 'Q17') {
      await click('pause')
      await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
    }
    const target = await returnToFirst()
    if (plan.id === 'Q17') {
      await returnToFirst(true)
      for (const [host, n] of counts) await expectCount(host, n)
    }
    if (first) {
      await app.bringToFront()
      await click('settings')
      await click('forget-all')
      await click('confirm')
      await expectCount('alpha.test', 0)
      await click('recall')
      await target.bringToFront()
      await target.waitForFunction(() => document.hasFocus())
      assert.equal(await empty(plan.query, 'auto'), 'no-match')
      await expectCount('alpha.test', 0)
      await checkExclusions()
    }
    assert.deepEqual(site.opened, [], '后续操作不应再次打开原文')
    assert.deepEqual(site.blocked, [], '意外的站点访问')
    if (name === 'Q01') {
      // In a real content-script world the sender URL is the article's, even for an
      // identically named port. A connection alone must never yield initial UI state.
      const [worker] = context.serviceWorkers()
      assert.equal(await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
        const [probe] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => new Promise(resolve => {
            const port = chrome.runtime.connect({name:'ui'})
            port.onMessage.addListener(() => resolve('received'))
            port.onDisconnect.addListener(() => {
              void chrome.runtime.lastError
              resolve('rejected')
            })
            setTimeout(() => resolve('timeout'), 3000)
          }),
        })
        return probe.result
      }), 'rejected')
      await checkToolbar(worker, target)
      await app.bringToFront()
      assert.ok(await ui('card').count())
      assert.equal(app.url(), origin + '/recall.html')
      const duplicate = await context.newPage()
      await duplicate.goto(app.url())
      await duplicate.getByText('会话已结束', {exact:false}).waitFor()
      assert.equal(await duplicate.getByTestId('query').count(), 0, '复制地址不能继承完整查询权')
      await duplicate.close()
      await worker.evaluate(() => globalThis.labIdle('locked'))
      await app.getByText('会话已结束', {exact:false}).waitFor()
      assert.equal(await ui('query').count(), 0)
      assert.equal(await ui('card').count(), 0)
      await worker.evaluate(() => globalThis.labIdle('active'))
      await app.reload()
      await app.getByText('会话已结束', {exact:false}).waitFor()
      assert.equal(await ui('card').count(), 0)
    }
    assert.deepEqual(errors, [], '页面脚本异常')
    console.log(JSON.stringify(trial))
    console.log(name, '通过，已验证合成导航、原件、时间与实际落点')
  }
} catch (error) {
  console.error(name, { blockedRequests: site?.blocked.length, pageErrors: errors.length })
  throw error
} finally {
  await context.close()
}
