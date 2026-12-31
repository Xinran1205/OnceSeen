import assert from 'node:assert/strict'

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
  await app.reload()
  await app.getByText('会话已结束',{exact:false}).waitFor()
  await resume()

  // Headless Playwright keeps even inactive documents visible on this build.
  // Exercise the real handlers, but do not count this as a system freeze.
  await popup.bringToFront()
  await app.evaluate(() => {
    document.dispatchEvent(new Event('freeze'))
    document.dispatchEvent(new Event('resume'))
  })
  await app.bringToFront()
  await app.getByText('此页面已锁定').waitFor()
  await resume()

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
