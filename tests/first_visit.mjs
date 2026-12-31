import assert from 'node:assert/strict'

const host = 'alpha.test'
const origins = ['https://alpha.test/*']

// Delay only one dynamic registration. Permission prompts, removals, later
// script registration, article navigations and native commits are real.
async function holdRegistration(worker) {
  await worker.evaluate(() => {
    const api = chrome.scripting
    const register = api.registerContentScripts.bind(api)
    api.registerContentScripts = async scripts => {
      if (!scripts.some(s => s.id === 'observe-alpha')) return register(scripts)
      api.registerContentScripts = register
      const fail = await new Promise(resolve => { globalThis.labResumeRegistration = resolve })
      delete globalThis.labResumeRegistration
      if (fail) throw Error('synthetic registration failure')
      return register(scripts)
    }
  })
}

async function waitForRegistration(worker) {
  await worker.evaluate(async () => {
    for (let i=0;i<100 && !globalThis.labResumeRegistration;i++) await new Promise(r => setTimeout(r,30))
    if (!globalThis.labResumeRegistration) throw Error('registration did not start')
  })
}

export async function checkFirstVisit({context,app,popup,source,site,plan,search,empty,ui,click,expectCount,
  grant,capture,clock,toolbar:openToolbar}) {
  const [worker] = context.serviceWorkers()
  const row = ui('site-' + host)
  const registered = () => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts())
    .some(script => script.id === 'observe-alpha'))
  const counts = () => worker.evaluate(() => globalThis.labCounts)
  const {A1} = plan.pages
  async function visit(page) {
    site.show(page)
    await source.bringToFront()
    await source.goto(page.url)
    assert.deepEqual(site.opened.splice(0),[page.url])
    await source.waitForFunction(() => document.hasFocus())
  }
  async function toolbar(expected, text) {
    await worker.evaluate(() => chrome.action.openPopup())
    const item = await popup.waitForFunction(expected => {
      const view = chrome.extension.getViews({type:'popup'})[0]
      const node = view?.document.querySelector('[data-testid="visit"]')
      if (node?.dataset.visit === expected) return node
    },expected)
    assert.match(await item.evaluate(node => node.innerText),text)
    await item.evaluate(node => node.ownerDocument.defaultView.close())
    await popup.waitForFunction(() => !chrome.extension.getViews({type:'popup'}).length)
  }
  async function defer() {
    await holdRegistration(worker)
    await grant(host)
    await waitForRegistration(worker)
    assert.equal(await registered(),false)
  }
  await defer()
  // Revocation while registration is still in Chrome must win over the old completion.
  assert.ok(await popup.evaluate(origins => chrome.permissions.remove({origins}),origins))
  await app.locator('[data-testid="site-alpha.test"][data-enabled="false"]').waitFor()
  await worker.evaluate(() => globalThis.labResumeRegistration(false))
  await app.locator('[data-testid="grant-alpha.test"]:enabled').waitFor()
  assert.doesNotMatch(await ui('results').innerText(),/已授权|已就绪/)
  await popup.waitForFunction(async () => !(await chrome.scripting.getRegisteredContentScripts()).length)
  assert.equal(await row.getAttribute('data-enabled'),'false')

  await defer()
  await visit({...A1,p2:'漏采朱鹮'})
  await app.bringToFront()
  assert.match(await row.innerText(),/准备中/)
  await worker.evaluate(() => globalThis.labResumeRegistration(true))
  await ui('retry-alpha.test').waitFor()
  assert.match(await row.innerText(),/无法记录/)
  assert.equal(await registered(),false)
  assert.equal(await empty('漏采朱鹮','all'),'no-match')
  assert.match(await ui('results').innerText(),/无法记录/)
  await capture(app,'registration')
  const epoch = () => popup.evaluate(async () => (await chrome.storage.local.get('grants')).grants['alpha.test'])
  const before = await epoch()
  assert.ok(before)
  await click('retry-alpha.test')
  await app.locator('[data-testid="site-alpha.test"][data-capture="ready"]').waitFor()
  assert.equal(await registered(),true)
  assert.equal(await epoch(),before)
  await source.bringToFront()
  await source.waitForFunction(() => document.hasFocus())
  await toolbar(undefined,/未确认本页已记录/)
  assert.equal(await empty('漏采朱鹮','all'),'no-match')
  assert.deepEqual(await counts(),{extracted:0,sent:0})
  await clock(plan.previousWeek[0] + 60_000)
  await visit(A1)
  await expectCount(host,1)
  await toolbar('saved',/已记录，可在本站查找/)
  await visit(plan.pages.X1)
  await toolbar('outside',/此地址不在公开文章范围/)
  const unknown = 'https://alpha.test/articles/91'
  await source.route(unknown,route => route.fulfill({contentType:'text/html; charset=utf-8',
    body:'<!doctype html><link rel="icon" href="data:,"><article><h1>未知模板</h1><p>无效银杉</p></article>'}))
  await source.goto(unknown)
  await toolbar('skipped',/未记录/)
  await expectCount(host,1)
  assert.deepEqual(await counts(),{extracted:1,sent:1})
  assert.equal(await empty('无效银杉','all'),'no-match')
  // Now fail registration again, this time with an actual record. Reading
  // that version must still work, without starting a replacement grant.
  await worker.evaluate(() => chrome.scripting.unregisterContentScripts({ids:['observe-alpha']}))
  await holdRegistration(worker)
  await grant('beta.test')
  await waitForRegistration(worker)
  await worker.evaluate(() => globalThis.labResumeRegistration(true))
  await expectCount('beta.test',0)
  await ui('retry-alpha.test').waitFor()
  await visit({...plan.pages.B1,p2:'正常银杏'})
  await expectCount('beta.test',1)
  await toolbar('saved',/已记录，可在本站查找/)
  assert.deepEqual((await search('正常银杏')).map(c => c.url),[plan.pages.B1.url])
  assert.deepEqual((await search('长期记忆')).map(c => c.url),[A1.url])
  assert.equal(await registered(),false)
  await click('retry-alpha.test')
  await expectCount(host,1)
  assert.equal(await epoch(),before)
  assert.deepEqual((await search('记忆')).map(c => c.url),[A1.url])
  assert.equal(await ui('quote').innerText(),A1.p2)
  const [target] = await Promise.all([context.waitForEvent('page'),click('open')])
  await target.waitForURL(A1.url)
  await app.locator('[data-testid="landing"][data-status="located"]').waitFor()
  assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),[A1.p2])
  await toolbar('verification',/没有新增记录/)
  await expectCount(host,1)
  assert.deepEqual(site.opened.splice(0),[A1.url])
  await app.bringToFront()
  await checkNewVisit({app,popup,worker,plan,empty,click,ui,clock,visit,expectCount,source,openToolbar})
  await click('revoke-' + host)
  await click('confirm')
  await ui('grant-' + host).waitFor()
  assert.equal(await ui('card').count(),0)
  assert.equal(await empty('长期记忆','all'),'no-match')
  assert.deepEqual((await search('正常银杏')).map(c => c.url),[plan.pages.B1.url])
}

async function checkNewVisit({app,popup,worker,plan,empty,click,ui,clock,visit,expectCount,source,openToolbar}) {
  for (const [minutes,paused] of [[2,true],[3,false]]) {
    await clock(plan.previousWeek[0] + minutes * 60_000)
    await click('pause')
    await app.locator(`[data-testid="pause"][data-paused="${paused}"]`).waitFor()
  }
  await clock(plan.queryAt)
  const clue = '只查上周的羽叶红枫'
  const searches = () => worker.evaluate(() => globalThis.labSession.searches)
  const paragraph = '羽叶红枫今日入库。'
  const before = await searches()
  assert.equal(await empty(clue,'auto'),'no-match')
  // Hold a real in-flight observation until both UIs have searched the previous week.
  await worker.evaluate(() => {
    const original = chrome.tabs.sendMessage
    chrome.tabs.sendMessage = async (...args) => {
      const reply = await original(...args)
      if (args[1].type === 'observe' && reply?.paragraphs) {
        chrome.tabs.sendMessage = original
        await new Promise(resolve => { globalThis.resumeVisit = resolve })
      }
      return reply
    }
  })
  await visit({...plan.pages.A1,p2:paragraph})
  const {opened:view,find} = await openToolbar(worker,source)
  assert.deepEqual(await find(clue),[])
  const details = () => app.evaluate(() => {
    const read = doc => doc.querySelector('[data-testid="results"]').innerText
    return [read(document),read(chrome.extension.getViews({type:'popup'})[0].document)]
  })
  const original = await details()
  for (const result of original) {
    assert.match(result,/2026\/12\/21.*2026\/12\/27/)
    assert.match(result,/上周曾暂停/)
    assert.match(result,/去掉时间/)
  }
  await worker.evaluate(() => globalThis.resumeVisit())
  await expectCount(host,2)
  await popup.waitForFunction(w => w.document.querySelector('[data-visit="saved"]'),view)
  assert.equal(await searches(),before + 2)
  assert.deepEqual(await details(),original)
  await view.evaluate(w => w.document.querySelector('[data-testid="remove-period"]').click())
  const quote = await popup.waitForFunction(w => w.document.querySelector('[data-testid="quote"]'),view)
  assert.equal(await quote.evaluate(p => p.innerText),paragraph)
  await view.evaluate(w => w.close())
  await app.bringToFront()
  await click('remove-period')
  assert.equal(await ui('quote').innerText(),paragraph)
  assert.equal(await searches(),before + 4)
}
