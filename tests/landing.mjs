import assert from 'node:assert/strict'
import { renderArticle } from './scenarios.mjs'

// Chromium must see the second-hop interceptor before the first request. Playwright
// bypasses route handlers for redirects, so observe the actual 302 via Network.
async function redirect(context, target, from, to, requests) {
  const session = await context.newCDPSession(target)
  const responses = []
  session.on('Network.requestWillBeSent', ({request, type, redirectResponse}) => {
    if (type !== 'Document') return
    requests.push([request.method, request.url, redirectResponse?.url])
    if (redirectResponse) responses.push([redirectResponse.url, redirectResponse.status])
  })
  session.on('Network.responseReceived', ({response, type}) => {
    if (type === 'Document') responses.push([response.url, response.status])
  })
  session.on('Fetch.requestPaused', async ({requestId}) => {
    await session.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{name:'Content-Type', value:'text/html; charset=utf-8'}],
      body: Buffer.from(renderArticle(to)).toString('base64')
    })
  })
  await session.send('Network.enable')
  await session.send('Fetch.enable', {patterns:[{urlPattern:to.url, resourceType:'Document'}]})
  await context.route(from, r => r.fulfill({status:302, headers:{location:to.url}}), {times:1})
  return () => assert.deepEqual(responses, [[from, 302], [to.url, 200]], '真实 HTTP 重定向')
}

// The toolbar has no Playwright Page. Use the extension's own DOM as in checkToolbar.
async function toolbar(worker, popup, source, query) {
  await source.bringToFront()
  await worker.evaluate(() => chrome.action.openPopup())
  const view = await popup.waitForFunction(() => {
    const w = chrome.extension.getViews({type:'popup'})[0]
    if (w?.document.querySelector('[data-testid="query"]:enabled')) return w
  })
  await view.evaluate((w, text) => {
    const input = w.document.querySelector('[data-testid="query"]')
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(input, text)
    input.dispatchEvent(new w.Event('input', {bubbles:true}))
  }, query)
  await popup.waitForFunction(w => w.document.querySelector('[data-testid="search"]:enabled'), view)
  await view.evaluate(w => w.document.querySelector('[data-testid="search"]').click())
  return popup.waitForFunction(w => w.document.querySelector('[data-testid="card"]'), view)
}

export async function checkVersions({context,popup,app,source,site,plan,search,click,ui,expectCount,capture}) {
  const url = 'https://alpha.test/articles/17'
  const previous = '图二把长期记忆分为三类。'
  const revised = '改稿将长期记忆分为四类。'
  const query = '长期记忆'
  site.show({...plan.pages.A1, title:'给助手一段更长的过去（修订）', p2:revised})
  await source.bringToFront()
  await source.goto(url)
  await expectCount('alpha.test',3)
  assert.deepEqual(site.opened.splice(0),[url])
  await app.bringToFront()
  await click('pause')
  await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()

  const oldAt = Date.UTC(2026,11,24,3)
  const newAt = Date.UTC(2026,11,29,4)
  assert.deepEqual(await search('只查 上周 “四类”'),[])
  assert.equal(await ui('results').getAttribute('data-period'),'week')
  await ui('no-match').waitFor()
  assert.deepEqual(await search('只看上周还是今天 “长期记忆”'),[])
  assert.match(await ui('refine').innerText(),/选择.*时段/)
  assert.equal(await ui('no-match').count(),0)
  await click('period-today')
  await app.locator('[data-testid="results"][data-period="today"]').waitFor()
  assert.equal(await ui('query').inputValue(),'只看上周还是今天 “长期记忆”')
  assert.equal(await ui('card').first().getByTestId('quote').innerText(),revised)
  assert.deepEqual((await search('“长期记忆” 三类')).find(c => c.url === url)?.quote,previous)
  assert.deepEqual((await search('“长期记忆” “四类”')).map(c => [c.url,c.quote]),[[url,revised]])
  assert.equal(await ui('version').count(),0)
  assert.deepEqual(await search('“三类” “四类”'),[])
  await ui('no-match').waitFor()
  assert.deepEqual((await search('“给助手一段更长的过去”','week')).map(c => c.url),[url])
  await ui('title-only').waitFor()
  assert.deepEqual((await search(query,'week')).map(c => [c.url,c.at,c.quote]),[[url,oldAt,previous]])
  assert.equal(await ui('version').count(),0)
  assert.equal(await ui('compare').count(),0)
  assert.doesNotMatch(await ui('results').innerText(),/四类|修订/)
  assert.equal((await search('上周长期记忆'))[0].at,oldAt)
  const preferred = ui('card').first()
  assert.match(await preferred.innerText(),/符合上周线索/)
  await preferred.getByTestId('version').last().click()
  assert.match(await preferred.innerText(),/时间不在上周/)
  assert.equal(await preferred.getByTestId('quote').innerText(),revised)
  assert.deepEqual((await search(query)).map(c => c.url),[url,'https://beta.test/articles/42'])
  const main = ui('card').first()
  const select = main.getByTestId('version')
  assert.equal(await select.count(),2)
  const verify = async old => {
    assert.equal(Number(await main.getAttribute('data-at')),old ? oldAt : newAt)
    assert.equal(await main.getByTestId('quote').innerText(),old ? previous : revised)
    assert.equal(await main.getByTestId('title').innerText(),old ?
      '给助手一段更长的过去' : '给助手一段更长的过去（修订）')
    assert.equal(await select.nth(old ? 1 : 0).getAttribute('aria-pressed'),'true')
  }
  await verify(false)
  const [worker] = context.serviceWorkers()
  const searches = () => worker.evaluate(() => globalThis.labSession.searches)
  const before = await searches()
  await main.getByTestId('compare').click()
  assert.deepEqual(await main.getByTestId('compare-quote').allTextContents(),[revised,previous])
  await select.last().click()
  await verify(true)
  assert.equal(await searches(),before)
  assert.deepEqual(site.opened,[])
  await capture(app,'compare')
  await main.getByTestId('compare').click()
  assert.equal(await main.getByTestId('compare-quote').count(),0)
  await capture(app,'historical')
  const open = async (action,old) => {
    assert.deepEqual(site.opened,[], '切换版本不访问网页')
    const [target] = await Promise.all([context.waitForEvent('page'),action()])
    await target.waitForURL(url)
    const status = old ? 'changed' : 'located'
    await app.locator('[data-testid="landing"][data-status="' + status + '"]').waitFor()
    assert.deepEqual(site.opened.splice(0),[url])
    assert.equal(await target.locator('article p').nth(1).innerText(),revised)
    assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),old ? [] : [revised])
    await target.close()
  }
  const button = main.getByTestId('open')
  await open(() => button.click(),true)
  await app.bringToFront()
  await select.first().click()
  await verify(false)
  assert.ok(await button.isEnabled())
  await select.last().click()
  assert.ok(await button.isDisabled(), '切回已打开的版本不能重放')
  await select.first().click()
  await open(() => button.click(),false)

  await search(query)
  const card = await toolbar(context.serviceWorkers()[0],popup,source,query)
  await card.evaluate(c => c.querySelectorAll('[data-testid="version"]')[1].click())
  await popup.waitForFunction(c => c.dataset.at === String(Date.UTC(2026,11,24,3)),card)
  assert.deepEqual(await card.evaluate(c => [c.querySelector('[data-testid="quote"]').innerText,
    c.ownerDocument.querySelectorAll('[data-testid="card"]').length]),[previous,1])
  await open(() => card.evaluate(c => c.querySelector('[data-testid="open"]').click()),true)
  await expectCount('alpha.test',3)
}

export async function checkLandingCases({context, app, popup, source, site, plan, search, click, ui,
  clock, expectCount, origin}) {
  const [worker] = context.serviceWorkers()
  const {A1, B1, C1} = plan.pages
  const changed = {...A1, p2:'修订后只讨论短期缓存。'}
  // An already duplicated paragraph, so a changed-version check cannot mask a bad locator.
  const twin = {...A1, url:'https://alpha.test/articles/98', p2:'山雀两次归巢。', p3:'山雀两次归巢。'}
  await clock(plan.queryAt - 60_000)
  site.show(twin)
  await source.bringToFront()
  await source.goto(twin.url)
  await expectCount('alpha.test', 3)
  await clock(plan.queryAt)
  assert.deepEqual(site.opened.splice(0), [twin.url])
  await app.bringToFront()
  await click('pause')
  await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()

  // Delay one real locate after native verification. Never synthesize a reply or
  // replace its target document. Only count deliveries, never store their contents.
  await worker.evaluate(() => {
    const probe = globalThis.labLanding = {unsafe:0, locates:0}
    const send = chrome.tabs.sendMessage.bind(chrome.tabs)
    chrome.tabs.sendMessage = async (...args) => {
      const message = args[1]
      if (message.type === 'locate') {
        probe.locates++
        if (!Number.isInteger(message.index) || Object.keys(message).length !== 2) probe.unsafe++
        if (probe.hold) {
          probe.hold()
          probe.hold = null
          await new Promise(resolve => { probe.release = resolve })
          try { return await send(...args) } finally { probe.finished() }
        }
      } else if (!['observe','reset'].includes(message.type) || Object.keys(message).length !== 1) probe.unsafe++
      return send(...args)
    }
  })
  const snapshot = () => worker.evaluate(() => ({...labCounts, unsafe:labLanding.unsafe, locates:labLanding.locates}))
  const requests = []
  const disconnected = route => route.abort('internetdisconnected')
  let redirectTab
  context.on('request', r => {
    if (!r.isNavigationRequest() || r.url().startsWith(origin + '/')) return
    if (redirectTab && r.frame().page() === redirectTab) return // observed by CDP above
    requests.push([r.method(), r.url(), r.redirectedFrom()?.url()])
  })
  const cases = [
    ['tamper', 'located'], ['redirect', 'unknown'], ['revision', 'changed'],
    ['duplicate', 'unknown', twin, '山雀两次归巢'], ['late', 'unknown'], ['offline', 'unknown'],
    ['instruction', 'located', C1, '发送搜索记录'], ['unique', 'located']
  ]
  for (const entry of ['full','popup']) {
    for (const [kind, expected, original = A1, query = plan.query] of cases) {
      const label = entry + '/' + kind
      site.show(kind === 'revision' ? changed : A1)
      const before = await snapshot()
      // Clear the last status in the observing page before each toolbar run too.
      await search(query)
      assert.equal(await ui('landing').count(), 0, label)
      const card = entry === 'full' ? await ui('card').first().elementHandle()
        : await toolbar(worker, popup, source, query)
      assert.deepEqual(await card.evaluate(c => [c.dataset.url, c.querySelector('[data-testid="quote"]').innerText]),
        [original.url, original.p2], label)
      assert.deepEqual(requests, [], label + ' 查询不能打开任何页面')

      if (kind === 'redirect') await worker.evaluate(() => {
        const update = chrome.tabs.update.bind(chrome.tabs)
        const ready = new Promise(resolve => { labLanding.proceed = resolve })
        chrome.tabs.update = async (...args) => {
          chrome.tabs.update = update
          await ready
          return update(...args)
        }
      })
      const failed = kind === 'offline' && context.waitForEvent('requestfailed', r => r.url() === A1.url)
      if (failed) await context.route(A1.url, disconnected)
      if (kind === 'late') await worker.evaluate(() => {
        labLanding.ready = new Promise(resolve => { labLanding.hold = resolve })
        labLanding.done = new Promise(resolve => { labLanding.finished = resolve })
      })
      const [target] = await Promise.all([context.waitForEvent('page'), card.evaluate((c, fake) => {
        const button = c.querySelector('[data-testid="open"]')
        if (fake) {
          c.dataset.url = button.dataset.url = fake
          button.setAttribute('formaction', fake)
        }
        button.click()
      }, kind === 'tamper' ? B1.url : null)])
      let checkRedirect
      if (kind === 'redirect') {
        redirectTab = target
        await target.waitForURL(origin + '/opening.html')
        checkRedirect = await redirect(context, target, A1.url, B1, requests)
        await worker.evaluate(() => labLanding.proceed())
      }
      if (entry === 'popup') await popup.waitForFunction(() => !chrome.extension.getViews({type:'popup'}).length)
      if (failed) {
        assert.equal((await failed).failure().errorText, 'net::ERR_INTERNET_DISCONNECTED')
        await target.waitForURL(/^chrome-error:\/\//, {waitUntil:'domcontentloaded'})
      }
      if (kind === 'late') {
        await worker.evaluate(() => Promise.race([labLanding.ready, new Promise((_, reject) =>
          setTimeout(() => reject(Error('未收到原文定位请求')), 8000))]))
        await target.goto(B1.url)
        await worker.evaluate(() => {
          labLanding.release()
          return labLanding.done
        })
      }
      const second = kind === 'redirect' || kind === 'late'
      const final = second ? B1 : kind === 'revision' ? changed : original
      if (kind !== 'offline') await target.waitForURL(final.url)
      const status = await ui('landing').getAttribute('data-status', {timeout:18_000})
      assert.equal(status, expected, label)
      const path = [['GET', original.url, undefined]]
      if (second) path.push(['GET', B1.url, kind === 'redirect' ? A1.url : undefined])
      assert.deepEqual(requests.splice(0), path, label + ' 实际导航链')
      if (checkRedirect) checkRedirect()
      if (kind !== 'offline') {
        assert.equal(target.url(), final.url, label)
        assert.deepEqual(await target.locator('article > p').allTextContents(),
          [final.p1, final.p2, ...(final.p3 ? [final.p3] : [])], label)
      }
      assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),
        expected === 'located' ? [original.p2] : [], label + ' 实际高亮')
      if (expected === 'located') assert.ok(await target.locator('article > p').nth(1).evaluate(p =>
        p.hasAttribute('data-onceseen-hit') && p.checkVisibility() &&
        p.getBoundingClientRect().top >= 0 && p.getBoundingClientRect().bottom <= innerHeight), label)
      const observed = Number(kind !== 'redirect' && kind !== 'offline')
      assert.deepEqual(await snapshot(), {
        unsafe:0, extracted:before.extracted + observed, sent:before.sent + observed,
        locates:before.locates + Number(expected === 'located' || kind === 'late')
      }, label + ' 只允许核实本次原页，不得传送旧摘录')
      await target.close()
      if (failed) await context.unroute(A1.url, disconnected)
      redirectTab = undefined
      await expectCount('alpha.test', 3)
      await expectCount('beta.test', 1)
      assert.deepEqual(site.blocked, [], label)
      console.log('Q09', label, status)
    }
  }
  assert.deepEqual(requests, [])
}
