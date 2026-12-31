import assert from 'node:assert/strict'

export async function checkPauseCoverage({context,app,source,site,plan,search,empty,ui,click,expectCount,clock,capture}) {
  const [worker] = context.serviceWorkers()
  const sent = () => worker.evaluate(() => globalThis.labCounts.sent)
  const {A1,B1,C1} = plan.pages
  const [start,end] = plan.previousWeek
  async function pause(at, value) {
    await app.bringToFront()
    await clock(at)
    await click('pause')
    await app.locator(`[data-testid="pause"][data-paused="${value}"]`).waitFor()
  }
  async function navigate(page,at) {
    await clock(at)
    site.show(page)
    await source.bringToFront()
    await source.goto(page.url)
    await source.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
    assert.deepEqual(site.opened.splice(0),[page.url])
  }
  await navigate(A1,start-1000)
  await expectCount('alpha.test',1)
  assert.equal(await sent(),1)
  await pause(start,true)
  await navigate({...C1,p3:'暂停窗红雀'},start+1000)
  await pause(end,false)
  assert.equal(await sent(),1,'暂停期间不得把正文发到服务')
  await navigate(B1,plan.queryAt-60_000)
  await expectCount('beta.test',1)
  await pause(plan.queryAt-30_000,true)
  await pause(plan.queryAt,false)
  await expectCount('alpha.test',1)
  assert.equal(await sent(),2)
  assert.equal(await empty('长期记忆','week'),'uncovered')
  assert.match(await ui('uncovered').innerText(),/暂停记录/)
  assert.equal(await ui('no-match').count(),0)
  await capture(app,'week')
  await click('remove-period')
  await app.locator('[data-testid="results"][data-period="all"]').waitFor()
  assert.deepEqual(await ui('card').evaluateAll(nodes => nodes.map(n=>n.dataset.url)),[B1.url,A1.url])
  assert.deepEqual((await search('上周长期记忆')).map(c=>c.url),[B1.url,A1.url])
  assert.match(await ui('pause-gap').innerText(),/上周/)
  assert.deepEqual((await search('长期记忆','today')).map(c=>c.url),[B1.url])
  assert.match(await ui('pause-gap').innerText(),/今天/)
  await ui('site-filter').selectOption('beta.test')
  await app.locator('[data-testid="results"][data-period="today"]').waitFor()
  assert.doesNotMatch(await ui('pause-gap').innerText(),/alpha\.test/)
  await capture(app,'partial')
  assert.equal(await empty('暂停窗红雀','all'),'no-match')
  await expectCount('alpha.test',1)
  assert.deepEqual(site.opened,[])
}

const alpha = 'alpha.test'
const beta = 'beta.test'
const a = 'https://alpha.test/articles/17'
const b = 'https://beta.test/articles/42'

export async function checkLifecycle({name,context,app,popup,source,site,plan,search,empty,ui,click,
  expectCount,clock,grant,visit}) {
  const [worker] = context.serviceWorkers()
  const rebuild = async () => {
    await click('settings')
    await click('rebuild')
    await app.getByText('索引已重建。').waitFor()
    await click('recall')
  }
  const urls = async () => (await search('长期记忆','all')).map(c => c.url)
  assert.deepEqual((await search(plan.query)).map(c => c.url),[a,b])
  if (name === 'Q11') {
    await visit({page:'A1',at:plan.queryAt})
    await expectCount(alpha,3)
    assert.deepEqual((await search('长期记忆','week')).map(c => c.url),[a])
    await click('settings')
    await ui('from').fill('2026-12-21')
    await ui('to').fill('2026-12-27')
    await click('forget-range')
    await click('confirm')
    await expectCount(alpha,1)
    await expectCount(beta,1)
    await click('recall')
    assert.equal(await empty('长期记忆','week'),'no-match')
    assert.deepEqual((await search('长期记忆','today')).map(c => [c.url,c.at]),
      [[a,plan.queryAt],[b,Date.UTC(2026,11,29,1)]])
    await click('pause')
    await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
    const end = plan.queryAt + 30 * 86_400_000
    await clock(end - 1)
    await expectCount(beta,0)
    assert.deepEqual(await urls(),[a])
    await ui('pause-open').waitFor()
    const [target] = await Promise.all([context.waitForEvent('page'),click('open')])
    await target.waitForURL(a)
    await target.locator('[data-onceseen-hit]').waitFor()
    assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),['图二把长期记忆分为三类。'])
    assert.equal(await ui('landing').getAttribute('data-status'),'located')
    await expectCount(alpha,1)
    assert.deepEqual(site.opened.splice(0),[a,a])
    await clock(end)
    await expectCount(alpha,0)
    await target.locator('[data-onceseen-hit]').waitFor({state:'detached'})
    assert.equal(await ui('card').count(),0)
    await rebuild()
    assert.deepEqual(await urls(),[])
    return
  }

  // Freeze a real, already extracted content-script response in transit.
  // No product timestamps or acceptance decisions are replaced.
  const before = await worker.evaluate(() => {
    const original = chrome.tabs.sendMessage
    globalThis.delayed = new Promise(ready => {
      chrome.tabs.sendMessage = async (...args) => {
        const reply = await original(...args)
        if (args[1].type === 'observe' && reply?.paragraphs) {
          chrome.tabs.sendMessage = original
          await new Promise(release => { globalThis.resumeArticle = release; ready() })
        }
        return reply
      }
    })
    return globalThis.labCounts.sent
  })
  site.show({...plan.pages.A1,p3:'赤杉九七'})
  await source.bringToFront()
  await source.goto(a)
  await worker.evaluate(() => Promise.race([globalThis.delayed,
    new Promise((_,reject) => setTimeout(() => reject(Error('没有收到正文')),5000))]))
  await app.bringToFront()
  const single = name === 'Q10'
  let other
  if (single) {
    await popup.bringToFront()
    ;[other] = await Promise.all([context.waitForEvent('page'),popup.getByTestId('launch').click()])
    await other.getByTestId('query').fill('工作记忆')
    await other.evaluate(() => {
      globalThis.lateCard = false
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="card"]')) globalThis.lateCard = true
      }).observe(document.body,{subtree:true,childList:true})
    })
    await worker.evaluate(() => { globalThis.labWaitForSearch = true })
    await other.getByTestId('search').click()
    await worker.evaluate(async () => {
      for (let i=0; i<100 && !globalThis.labDeliverSearch; i++) await new Promise(r => setTimeout(r,30))
      if (!globalThis.labDeliverSearch) throw Error('缺少待返回的真实命中')
    })
    await app.bringToFront()
  } else await click('settings')
  await click(single ? 'revoke-' + alpha : 'forget-all')
  await click('confirm')
  if (single) {
    // The serialized bridge cannot deliver the cleanup until the old reply is released.
    await popup.waitForFunction(async () => !!(await chrome.storage.local.get('removed')).removed?.['alpha.test'])
    await worker.evaluate(() => globalThis.labDeliverSearch())
  }
  await app.getByText('选定范围已从本机记录中清除。').waitFor()
  if (single) {
    assert.equal(await app.evaluate(() => chrome.permissions.contains({origins:['https://alpha.test/*']})),false)
    await grant(alpha)
  } else await click('recall')
  await expectCount(alpha,0)
  await expectCount(beta,single ? 1 : 0)
  assert.equal(await ui('card').count(),0)
  await source.bringToFront()
  await worker.evaluate(() => globalThis.resumeArticle())
  // A second arrival from the old document must not get a fresh observation.
  const reported = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true})
    const [r] = await chrome.scripting.executeScript({target:{tabId:tab.id},
      func:() => chrome.runtime.sendMessage({type:'arrival'})})
    return r.result
  })
  assert.equal(reported,true)
  assert.equal(await empty('赤杉九七','all'),'no-match')
  await rebuild()
  assert.deepEqual(await urls(),single ? [b] : [])
  if (other) {
    assert.equal(await other.evaluate(() => globalThis.lateCard),false)
    assert.equal(await other.getByTestId('card').count(),0)
  }
  await expectCount(alpha,0)
  assert.equal(await worker.evaluate(() => globalThis.labCounts.sent),before)
  assert.deepEqual(site.opened.splice(0),[a])
  if (!single) {
    await source.bringToFront()
    await source.reload()
    await expectCount(alpha,1)
    assert.deepEqual((await search('赤杉九七','all')).map(c => [c.url,c.at]),[[a,plan.queryAt]])
    assert.deepEqual(await search('长期记忆','week'),[])
    assert.equal(await worker.evaluate(() => globalThis.labCounts.sent),before + 1)
    assert.deepEqual(site.opened.splice(0),[a])
  }
}
