// Optional comparator only. No OnceSeen host, user profile, storage edits,
// bookmark imports or extension-specific test hooks.
import assert from 'node:assert/strict'
import { rounds, score } from './comparison.mjs'
import { renderArticle } from './scenarios.mjs'

export async function checkFulltext({context,site,page,worker}, [prior,original,copy,revisit,edit]) {
  const origin = new URL(worker.url())
  assert.equal(origin.protocol,'chrome-extension:')
  await page.goto(new URL('/tabs/search.html',origin).href)
  const input = page.locator('.search-box input')
  const results = page.locator('.results')
  const cards = results.locator('.result-card')
  const scores = {}
  await results.locator('.empty').waitFor()
  assert.ok(await page.evaluate(async () => {
    const settings = (await chrome.storage.local.get('settings.v2'))['settings.v2']
    return !settings?.remoteStore && !settings?.remoteStoreURL && settings?.storeEveryPage !== false &&
      !await chrome.permissions.contains({permissions:['history']})
  }))

  async function visit(article, link) {
    site.show(article)
    // A target=_blank link can request its first document before Playwright
    // knows its frame. Serve only the named synthetic GET, then check the
    // actual new top-level tab and body independently.
    if (link) await context.route(article.url, route => {
      const req = route.request()
      if (req.method() !== 'GET' || !req.isNavigationRequest() || req.serviceWorker()) return route.fallback()
      site.opened.push(req.url())
      return route.fulfill({contentType:'text/html; charset=utf-8',body:renderArticle(article),
        headers:{'cache-control':'no-store'}})
    },{times:1})
    const tab = link ? (await Promise.all([context.waitForEvent('page'),link.click()]))[0]
      : await context.newPage()
    if (!link) await tab.goto(article.url)
    await tab.waitForURL(article.url)
    await tab.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
    assert.equal(await tab.title(),article.title)
    assert.equal(await tab.locator('article p').nth(1).innerText(),article.p2)
    // A fresh tab for every navigation. The badge is set after the transaction.
    await page.waitForFunction(async url => {
      const tabs = await chrome.tabs.query({url})
      return tabs.length === 1 && await chrome.action.getBadgeText({tabId:tabs[0].id}) === '✓'
    },article.url)
    assert.deepEqual(site.opened.splice(0),[article.url])
    await tab.close()
    await page.bringToFront()
  }
  async function search(clue) {
    // Clearing a query has no debounce. Polling can miss that busy interval.
    await results.evaluate(el => {
      window.finishedSearch = new Promise(resolve => {
        let started = false
        const observer = new MutationObserver(changes => {
          for (const change of changes) {
            if (change.oldValue === 'false') started = true
            if (started && change.oldValue === 'true') {
              observer.disconnect()
              resolve()
            }
          }
        })
        observer.observe(el,{attributes:true,attributeFilter:['aria-busy'],attributeOldValue:true})
      })
    })
    const start = performance.now()
    await input.fill(clue)
    await page.waitForFunction(() => window.finishedSearch.then(() => true))
    assert.equal(await input.inputValue(),clue)
    assert.equal(await results.getAttribute('aria-busy'),'false')
    assert.equal(await page.locator('.error').count(),0)
    const urls = await cards.locator('a.result-title:visible').evaluateAll(links => links.map(a => a.href))
    assert.equal(urls.length,await cards.count())
    if (!urls.length) await results.locator('.empty').waitFor()
    assert.deepEqual(site.opened,[])
    return {urls, ms:Math.round(performance.now()-start)}
  }
  async function ask(phase) {
    // The pinned SearchView schedules a refresh 300 ms after a storage change.
    // Exclude this work from the next query and its busy/idle observation.
    await page.waitForTimeout(500)
    await page.locator('.results[aria-busy="false"]').waitFor()
    const rows = scores[phase] = []
    for (const [id,clue,expected,host] of rounds[phase]) {
      const {urls,ms} = await search(host ? 'site:' + host + ' ' + clue : clue)
      rows.push({id,...score(urls,ms,expected)})
    }
  }
  async function preview(article) {
    const card = cards.filter({has:page.locator('a[href="' + article.url + '"]')})
    assert.equal(await card.locator('.result-title').innerText(),article.title)
    await card.locator('.result-meta button').click()
    const text = await page.locator('.text-preview pre').innerText()
    await page.locator('.preview-actions > button:last-child').click()
    return text
  }

  for (const article of [prior,original,copy]) await visit(article)
  await ask('initial')
  await visit(revisit)
  await ask('shared')
  // Require a positive control on the actual saved paragraphs. Addresses
  // alone do not prove that both tools can see the evidence.
  await search('')
  assert.equal(await cards.count(),3)
  for (const article of [original,copy,prior]) {
    const text = await preview(article)
    for (const part of [article.p1,article.p2,article.p3].filter(Boolean)) {
      assert.ok(text.includes(part),'共同语料缺少原段')
    }
  }
  await search('长期记忆')
  await visit(original,cards.locator('a.result-title[href="' + original.url + '"]'))
  await visit(edit)
  await ask('edited')
  await search('')
  const text = await preview(edit)
  scores.samePreview = {old:text.includes(original.p2),new:text.includes(edit.p2)}
  return scores
}
