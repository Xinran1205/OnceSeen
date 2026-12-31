// Invoked only by run_standard.py. The private pipe carries the transient pairing digits.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { routeArticles, scenario } from './scenarios.mjs'

const { chromium } = createRequire(new URL('../extension/package.json', import.meta.url))('playwright')
const [mode, extension] = process.argv.slice(2)
const local = process.env.LOCALAPPDATA
const installed = join(local,'Programs','OnceSeen-RecallLab','extension')
assert.equal(realpathSync(local),local)
assert.equal(resolve(local,'..'),resolve(import.meta.dirname,'../.local'))
assert.match(local, /\\standard-[a-z0-9_-]{8}$/)
assert.ok(extension === installed || extension === join(local,'unlocked'))
assert.ok(['probe','seed','resume'].includes(mode) && !process.stdout.isTTY && !process.stdin.isTTY)
const origin = 'chrome-extension://jegcpgkdemfcjpbmigmlkikagjpmbomk/'
const replies = createInterface({input:process.stdin})[Symbol.asyncIterator]()
async function request(op, fields = {}) {
  process.stdout.write(JSON.stringify({op,...fields}) + '\n')
  assert.equal((await replies.next()).value,'ok')
}

const { A1, B1, C1 } = scenario('Q01').pages
const alpha = 'alpha.test', beta = 'beta.test'
const quote = '图二把长期记忆分为三类。'
const phrase = '灰鹭五八'
const url = 'https://alpha.test/articles/17'
const copy = 'https://beta.test/articles/42'
const beforeGrant = 'https://alpha.test/articles/24'
const options = {channel:'chromium', headless:true, offline:true, acceptDownloads:false, locale:'zh-CN'}
async function browser(profile, work) {
  const path = join(local,profile)
  assert.equal(existsSync(path),mode === 'resume')
  const started = performance.now()
  const context = await chromium.launchPersistentContext(path,{
    ...options, args:profile === 'blank' ? [] :
      ['--disable-extensions-except=' + extension,'--load-extension=' + extension]
  })
  context.setDefaultTimeout(12_000)
  let errors = 0
  context.on('weberror', () => errors++)
  try {
    const site = await routeArticles(context)
    const page = context.pages()[0] || await context.newPage()
    const worker = profile === 'blank' ? null :
      context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    await work({context,site,page,worker,started})
    assert.deepEqual([site.blocked.length,site.opened.length,errors],[0,0,0])
  } finally {
    await context.close()
  }
}

async function processes(context) {
  const browser = await context.browser().newBrowserCDPSession()
  const {processInfo} = await browser.send('SystemInfo.getProcessInfo')
  await browser.detach()
  return {pid:processInfo.find(p => p.type === 'browser').id, pids:processInfo.map(p => p.id)}
}

async function probe({context,page,worker}) {
  // Compare two fresh profiles with one blank tab, before starting the native host.
  await page.waitForTimeout(1000)
  await request(worker ? 'extension' : 'blank', await processes(context))
  if (!worker) return
  const state = await worker.evaluate(() => chrome.idle.queryState(60))
  if (state === 'locked') {
    await page.goto(origin + 'popup.html')
    await page.getByText('本机记录已锁定').waitFor()
    assert.equal(await page.locator('[data-testid="pair"],[data-testid="query"]').count(),0)
  }
  await request('idle',{state})
}

async function refuseOther({page}) {
  await page.goto(origin + 'popup.html')
  await page.getByTestId('pair').click()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('.pair-code,[data-testid="launch"]').count(),0)
  await page.goto(origin + 'recall.html')
  await page.getByText('会话已结束',{exact:false}).waitFor()
  assert.equal(await page.locator('[data-testid="query"],[data-testid="card"]').count(),0)
}

// Read only the visible history UI of this fresh, offline test profile. No
// history permission, database export, product hook or artificial visit dates.
async function compareHistory(context, find) {
  const history = await context.newPage()
  const all = [url,copy,beforeGrant].sort()
  const links = history.locator('history-item a:visible')
  const shown = () => links.evaluateAll(items => items.map(item => item.href).sort())
  // The browser can also list the extension's own fixed entry pages.
  // Reject unexpected URLs (including any query or fragment) without logging them.
  const entries = ['opening.html','recall.html','popup.html'].map(path => origin + path)
  const rows = []
  const cases = [
    ['title','给助手一段更长的过去',[url,copy]],
    ['body',phrase,[copy]],
    ['prior','工作记忆的容量',[beforeGrant]],
    ['absent','量子传感器',[]],
  ]
  try {
    for (const [i,[id,clue,expected]] of cases.entries()) {
      const row = {id}
      const score = (found,ms) => ({ms,count:found.length,
        correct:found.length === expected.length && found.every((u,i) => u === expected[i])})
      const native = async () => {
        await history.bringToFront()
        await history.goto('chrome://history/')
        await links.nth(2).waitFor()
        const initial = await shown()
        assert.ok(initial.every(u => entries.includes(u) || all.includes(u)), '出现意外的历史地址')
        assert.deepEqual(initial.filter(u => !entries.includes(u)),all,'必须先核对三条合成历史')
        const input = history.getByRole('searchbox')
        const started = performance.now()
        await input.fill(clue)
        await input.press('Enter')
        const heading = history.getByRole('heading',{level:2}).filter({hasText:clue})
        await heading.or(history.getByText('找不到任何结果',{exact:true})).filter({visible:true}).waitFor()
        const found = await shown()
        assert.ok(found.every(u => all.includes(u)))
        if (await heading.count()) assert.ok(found.length)
        else assert.equal(found.length,0)
        row.history = score(found, Math.round(performance.now()-started))
      }
      const local = async () => {
        const {urls,ms} = await find(clue,id === 'prior' ? [] : expected,true)
        row.local = score(urls,ms)
      }
      // Alternate the first tool, keep both observations before any click.
      for (const run of i % 2 ? [local,native] : [native,local]) await run()
      rows.push(row)
    }
    return rows
  } finally {
    await history.close()
  }
}

async function exercise({context,site,page,worker,started}) {
  const seed = mode === 'seed'
  if (seed) {
    await request('prepare')
    await page.goto(origin + 'opening.html')
    await worker.evaluate(() => chrome.action.openPopup())
    const button = await page.waitForFunction(() =>
      chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('[data-testid="pair"]:enabled'))
    const [pair] = await Promise.all([context.waitForEvent('page'),button.evaluate(b => b.click())])
    await pair.waitForURL(origin + 'popup.html')
    page = pair
    for (const op of ['decline','approve']) {
      await page.getByTestId('pair').click()
      const code = await page.locator('.pair-code').innerText()
      await request(op,{code})
      if (op === 'decline') {
        await page.getByRole('alert').waitFor()
        assert.equal(await page.getByTestId('launch').count(),0)
      }
    }
  } else await page.goto(origin + 'popup.html')
  await page.getByTestId('launch').waitFor()
  const readyMs = Math.round(performance.now() - started)
  const [app] = await Promise.all([context.waitForEvent('page'),page.getByTestId('launch').click()])
  await app.waitForURL(origin + 'recall.html')
  const ui = id => app.getByTestId(id)
  const click = id => ui(id).click()
  const count = (host,n) => app.locator('[data-testid="site-' + host +
    '"][data-enabled="true"][data-count="' + n + '"]').waitFor()
  for (const host of [alpha,beta]) {
    await app.locator('[data-testid="site-' + host + '"][data-held="' + !seed + '"]').waitFor()
  }
  assert.ok(await ui('query').isDisabled())
  assert.equal(await ui('card').count(),0)
  if (seed) {
    site.show(C1)
    const prior = await context.newPage()
    await prior.goto(beforeGrant)
    await prior.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
    assert.equal(await prior.title(),'工作记忆的容量')
    await prior.close()
    assert.deepEqual(site.opened.splice(0),[beforeGrant])
    await app.bringToFront()
  }
  const {pid} = await processes(context)
  for (const host of [alpha,beta]) {
    const permission = () => page.evaluate(h => chrome.permissions.contains({origins:['https://' + h + '/*']}), host)
    assert.equal(await permission(),!seed)
    await click('grant-' + host)
    if (seed) await request('allow',{host,pid})
    await count(host,seed || host === beta ? 0 : 1)
    assert.ok(await permission())
  }
  const visits = new Map()
  if (seed) {
    const source = await context.newPage()
    for (const article of [A1,{...B1,p3:phrase}]) {
      site.show(article)
      const before = Date.now()
      await source.bringToFront()
      await source.goto(article.url)
      await source.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
      await count(new URL(article.url).hostname,1)
      visits.set(article.url,[before,Date.now()])
    }
    assert.deepEqual(site.opened.splice(0),[url,'https://beta.test/articles/42'])
    await app.bringToFront()
    await click('pause')
  } else {
    await click('settings')
    await click('rebuild')
    await app.getByText('索引已重建。').waitFor()
    await click('recall')
  }
  await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
  const queries = []
  async function find(word,expected,comparison=false) {
    await app.bringToFront()
    if (await ui('query').inputValue()) await click('clear')
    await click('period-all')
    const start = performance.now()
    await ui('query').fill(word)
    const t = performance.now()
    await click('search')
    await app.locator('[data-testid="results"][data-period="all"]').waitFor()
    if (!comparison) queries.push(Math.round(performance.now()-t))
    const urls = await ui('card').evaluateAll(items => items.map(c => c.dataset.url).sort())
    assert.deepEqual(urls,expected)
    if (!expected.length) await ui('no-match').waitFor()
    assert.deepEqual(site.opened,[])
    return {urls,ms:Math.round(performance.now()-start)}
  }
  const comparison = seed ? await compareHistory(context,find) : undefined
  await find(phrase, seed ? ['https://beta.test/articles/42'] : [])
  const originals = seed ? [url,'https://beta.test/articles/42'] : [url]
  if (seed) await browser('second',refuseOther)
  await find('长期记忆',originals)
  for (const card of await ui('card').all()) {
    assert.equal(await card.getByTestId('quote').innerText(),quote)
    if (seed) {
      const [lo,hi] = visits.get(await card.getAttribute('data-url'))
      const at = Number(await card.getAttribute('data-at'))
      assert.ok(lo <= at && at <= hi,'访问时间不在实际导航到确认之间')
    }
  }
  if (seed) {
    await ui('pause-open').waitFor()
    const original = app.locator('[data-testid="card"][data-url="' + url + '"]')
    const [target] = await Promise.all([context.waitForEvent('page'),original.getByTestId('open').click()])
    await target.waitForURL(url)
    await app.locator('[data-testid="landing"][data-status="located"]').waitFor()
    const hit = target.locator('article p').nth(1)
    assert.equal(await hit.innerText(),quote)
    assert.ok(await hit.isVisible() && await hit.getAttribute('data-onceseen-hit') !== null)
    assert.equal(await target.locator('[data-onceseen-hit]').count(),1)
    assert.deepEqual(site.opened.splice(0),[url])
    await count(alpha,1)
  }
  await request('verified',{readyMs,queries,comparison})
}

try {
  if (mode === 'probe') {
    await browser('blank',probe)
    await browser('probe',probe)
  } else await browser('profile',exercise)
} finally {
  await replies.return()
  process.stdin.destroy()
}
