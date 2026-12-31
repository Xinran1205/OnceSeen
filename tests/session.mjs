import assert from 'node:assert/strict'

// Require a browser-enforced refusal, not just an offline network error.
// Fixed synthetic probes only, never include queries, URLs from cards or keys.
export async function checkPolicy(page, worker, site) {
  async function probe(image) {
    return new Promise(resolve => {
      const timeout = setTimeout(() => resolve('no refusal'),2000)
      self.addEventListener('securitypolicyviolation',e => {
        clearTimeout(timeout)
        resolve([e.effectiveDirective,e.disposition,e.isTrusted])
      },{once:true})
      const target = 'https://alpha.test/articles/900'
      if (image) new Image().src = target
      else void fetch(target).catch(() => {})
    })
  }
  assert.deepEqual(await page.evaluate(probe,true),['img-src','enforce',true])
  assert.deepEqual(await page.evaluate(probe,false),['connect-src','enforce',true])
  assert.deepEqual(await worker.evaluate(probe,false),['connect-src','enforce',true])
  assert.equal(site.blocked.length,0)
  assert.equal(site.opened.length,0)
}

// Playwright 1.66.1 gives each target a visible-page capture. Only the CDP
// session that requested it can release it. A second CDP session alone reports
// success for "frozen" without Chrome actually firing a freeze event.
async function freezePage(app, popup, duringFreeze) {
  const owner = app._connection?.toImpl?.(app)?.delegate?._mainFrameSession?._client
  assert.ok(owner, '升级 Playwright 后需复核原始页面的焦点模拟')
  await app.evaluate(() => {
    const events = globalThis.labLifecycle = []
    for (const type of ['freeze','resume']) document.addEventListener(type, event => {
      events.push({
        type, trusted:event.isTrusted,
        locked:document.body.textContent.includes('此页面已锁定'),
        cleared:!document.querySelector('input,[data-testid="card"]') &&
          !/工作记忆|alpha\.test|beta\.test/.test(document.body.textContent)
      })
    })
  })
  await popup.bringToFront()
  await owner.send('Emulation.setFocusEmulationEnabled',{enabled:false})
  const cdp = await app.context().newCDPSession(app)
  const events = async () => (await cdp.send('Runtime.evaluate',{
    expression:'globalThis.labLifecycle', returnByValue:true
  }, {timeout:3000})).result.value
  const expected = type => ({type,trusted:true,locked:true,cleared:true})
  try {
    await cdp.send('Page.setWebLifecycleState',{state:'frozen'})
    try {
      assert.deepEqual(await events(),[expected('freeze')])
      await duringFreeze()
    } finally {
      await cdp.send('Page.setWebLifecycleState',{state:'active'})
    }
    assert.deepEqual(await events(),[expected('freeze'),expected('resume')])
  } finally {
    await cdp.detach()
  }
  await app.bringToFront()
  await app.getByText('此页面已锁定').waitFor()
}

// Exercise the same successful query before each independent loss of authority.
export async function checkSession({context,popup,app,origin,site}) {
  const url = origin + '/recall.html'
  async function query() {
    const input = app.getByTestId('query')
    assert.equal(await input.inputValue(),'')
    assert.equal(await app.getByTestId('card').count(),0)
    await input.fill('工作记忆')
    await app.getByTestId('search').click()
    assert.equal(await app.getByTestId('card').getAttribute('data-url'),'https://alpha.test/articles/24')
    assert.equal(app.url(),url)
    const session = await context.newCDPSession(app)
    const history = await session.send('Page.getNavigationHistory')
    await session.detach()
    assert.ok(history.entries.every(e => ['about:blank',origin+'/opening.html',url].includes(e.url)))
  }
  async function resume() {
    assert.equal(await app.getByTestId('query').count(),0)
    assert.equal(await app.getByTestId('card').count(),0)
    assert.doesNotMatch(await app.locator('body').innerText(),/工作记忆|alpha\.test/)
    await popup.bringToFront()
    await popup.reload()
    const [fresh] = await Promise.all([
      context.waitForEvent('page'),popup.getByTestId('launch').click()
    ])
    await fresh.waitForURL(url)
    app = fresh
    await query()
  }
  await app.getByTestId('clear').click()
  await query()
  await checkPolicy(app,context.serviceWorkers()[0],site)
  await app.reload()
  await app.getByText('会话已结束',{exact:false}).waitFor()
  await resume()

  // Freeze with a visible card, then repeat with an actual hit still in transit.
  const [beforeRestart] = context.serviceWorkers()
  async function holdHit() {
    await beforeRestart.evaluate(() => { globalThis.labWaitForSearch = true })
    await app.getByTestId('search').click()
    await beforeRestart.evaluate(async () => {
      for (let i=0; i<100 && !globalThis.labDeliverSearch; i++) await new Promise(r => setTimeout(r,30))
      if (!globalThis.labDeliverSearch) throw Error('缺少待返回的真实命中')
    })
    assert.equal(await app.getByTestId('card').count(),0)
  }
  for (const late of [false,true]) {
    const before = await beforeRestart.evaluate(() => globalThis.labSession)
    if (late) await holdHit()
    await freezePage(app,popup,async () => {
      if (late) await beforeRestart.evaluate(() => globalThis.labDeliverSearch())
      const frozen = await beforeRestart.evaluate(async n => {
        for (let i=0; i<100 && globalThis.labSession.releases===n; i++) await new Promise(r => setTimeout(r,30))
        return globalThis.labSession
      },before.releases)
      assert.deepEqual(frozen,{searches:before.searches + Number(late), releases:before.releases + 1})
    })
    // Reconnecting the same document cannot issue a fresh grant.
    const stale = app
    assert.equal(await stale.evaluate(() => new Promise(resolve => {
      const port = chrome.runtime.connect({name:'ui'})
      port.onMessage.addListener(() => resolve('received'))
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError; resolve('rejected') })
      setTimeout(() => resolve('timeout'),3000)
    })), 'rejected')
    await resume()
    // Only the explicit search from the new view reached the native bridge.
    assert.equal(await beforeRestart.evaluate(() => globalThis.labSession.searches),
      before.searches + Number(late) + 1)
    assert.equal(await stale.getByTestId('card').count(),0)
  }

  // Simulate only Chrome's lock signal. A real hit arrives before the lock
  // notification, or the old listener fires after a fresh session was opened.
  for (const notified of [false,true]) {
    const stale = app
    const before = await beforeRestart.evaluate(() => globalThis.labSession.searches)
    await holdHit()
    await beforeRestart.evaluate(notified => {
      if (notified) globalThis.labIdle('locked')
      else {
        globalThis.labScreen = 'locked'
        globalThis.labDeliverSearch()
      }
    },notified)
    await stale.getByText('会话已结束',{exact:false}).waitFor()
    await stale.getByText('无法确认屏幕已解锁',{exact:false}).waitFor()
    await beforeRestart.evaluate(() => globalThis.labIdle('active'))
    await resume()
    if (notified) await beforeRestart.evaluate(() => globalThis.labDeliverSearch())
    assert.equal(await beforeRestart.evaluate(() => globalThis.labSession.searches),before + 2)
    assert.equal(await stale.locator('input,[data-testid="card"]').count(),0)
    assert.doesNotMatch(await stale.locator('body').innerText(),/工作记忆|alpha\.test/)
    await stale.getByText('会话已结束',{exact:false}).waitFor()
  }

  const browser = await context.browser().newBrowserCDPSession()
  const {targetInfos} = await browser.send('Target.getTargets')
  const workers = targetInfos.filter(t => t.type === 'service_worker' && t.url === origin + '/background.js')
  assert.equal(workers.length,1)
  await browser.send('Target.closeTarget',{targetId:workers[0].targetId})
  await browser.detach()
  await app.getByText('会话已结束',{exact:false}).waitFor()
  await resume()

  // Drop an actual clear request before native delivery. An empty-looking locked
  // screen must not imply success. A fresh query still finds the old article.
  const worker = context.serviceWorkers().find(w => w.url() === origin + '/background.js')
  await worker.evaluate(() => { globalThis.labBreakOnForget = true })
  await app.getByTestId('settings').click()
  await app.getByTestId('forget-all').click()
  await app.getByTestId('confirm').click()
  await app.getByText('清理尚未确认完成',{exact:false}).waitFor()
  await resume()
  assert.deepEqual(site.opened,[])
}
