// Invoked only by run_standard.py. The private pipe carries the transient pairing digits.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { routeArticles, scenario } from './scenarios.mjs'
import { rounds, score } from './comparison.mjs'
import { checkPolicy } from './session.mjs'

const { chromium } = createRequire(new URL('../extension/package.json', import.meta.url))('playwright')
const [mode, extension, flag] = process.argv.slice(2)
const compare = flag === '--compare'
const manualLock = flag === '--manual-lock'
const local = process.env.LOCALAPPDATA
const installed = join(local,'Programs','OnceSeen-RecallLab','extension')
assert.equal(realpathSync(local),local)
assert.equal(resolve(local,'..'),resolve(import.meta.dirname,'../.local'))
assert.match(local, /\\standard-[a-z0-9_-]{8}$/)
if (mode === 'fulltext') {
  assert.equal(extension,resolve(local,'../fulltext-bookmark/build/chrome-mv3-prod'))
  const manifest = JSON.parse(readFileSync(join(extension,'manifest.json'),'utf8'))
  assert.equal(manifest.version,'2.0.2')
  assert.deepEqual(manifest.host_permissions.sort(),['http://*/*','https://*/*'])
  assert.deepEqual(manifest.permissions.sort(),['alarms','bookmarks','sidePanel','storage','unlimitedStorage','webNavigation'])
  assert.deepEqual(manifest.optional_permissions,['history'])
} else assert.ok(extension === installed || extension === join(local,'unlocked'))
if (manualLock) assert.ok(mode === 'resume' && extension === installed)
assert.ok(['fulltext','probe','seed','resume','reinstall','replacement'].includes(mode) &&
  !process.stdout.isTTY && !process.stdin.isTTY)
const origin = 'chrome-extension://jegcpgkdemfcjpbmigmlkikagjpmbomk/'
const replies = createInterface({input:process.stdin})[Symbol.asyncIterator]()
async function request(op, fields = {}) {
  process.stdout.write(JSON.stringify({op,...fields}) + '\n')
  assert.equal((await replies.next()).value,'ok')
}

const { A1, B1, C1, A2 } = scenario('Q02').pages
const alpha = 'alpha.test', beta = 'beta.test'
const quote = '图二把长期记忆分为三类。'
const phrase = '灰鹭五八'
const url = 'https://alpha.test/articles/17'
const copy = 'https://beta.test/articles/42'
const beforeGrant = 'https://alpha.test/articles/24'
const options = {channel:'chromium', headless:true, offline:true, acceptDownloads:false, locale:'zh-CN'}
async function browser(profile, work) {
  const path = join(local,profile)
  const existing = ['resume','reinstall','replacement'].includes(mode)
  assert.equal(existsSync(path),existing)
  if (existing) assert.equal(realpathSync(path),path)
  const started = performance.now()
  const context = await chromium.launchPersistentContext(path,{
    ...options, args:['--host-resolver-rules=MAP * ~NOTFOUND',
      ...(profile === 'blank' ? [] : ['--disable-extensions-except=' + extension,'--load-extension=' + extension])]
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
  await request('idle',{state})
  if (state === 'locked') {
    await page.goto(origin + 'popup.html')
    await page.getByText('本机记录已锁定').waitFor()
    await page.getByText('无法确认屏幕已解锁',{exact:false}).waitFor()
    assert.equal(await page.locator('[data-testid="pair"],[data-testid="query"]').count(),0)
  }
}

// Run only in the original, paused extension after a real successful query.
// The caller waits for a person to lock/unlock. Check that the old UI is
// already clear *during* the lock, before any reload or new query can hide it.
async function checkManualLock(context, app, page) {
  const screen = () => app.evaluate(() => chrome.idle.queryState(60))
  const stale = async () => {
    await app.getByText('无法确认屏幕已解锁',{exact:false}).waitFor()
    assert.equal(await app.locator('input,[data-testid="card"],[data-testid="open"]').count(),0)
    assert.doesNotMatch(await app.locator('body').innerText(),/长期记忆|alpha\.test|beta\.test/)
  }
  assert.equal(await app.getByTestId('query').inputValue(),'长期记忆')
  assert.equal(await app.getByTestId('quote').innerText(),quote)
  await request('lock_ready',{state:await screen()})
  await stale()
  await request('lock_hidden',{state:await screen()})

  await app.waitForFunction(async () => ['active','idle'].includes(await chrome.idle.queryState(60)))
  await stale()
  await page.bringToFront()
  await page.evaluate(() => chrome.action.openPopup())
  const button = await page.waitForFunction(() =>
    chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('[data-testid="launch"]:enabled'))
  const [fresh] = await Promise.all([context.waitForEvent('page'),button.evaluate(b => b.click())])
  await fresh.waitForURL(origin + 'recall.html')
  assert.equal(await fresh.getByTestId('query').inputValue(),'')
  assert.equal(await fresh.getByTestId('card').count(),0)
  assert.equal(await fresh.getByTestId('pause').getAttribute('data-paused'),'true')
  await fresh.getByTestId('query').fill('长期记忆')
  await fresh.getByTestId('search').click()
  assert.equal(await fresh.getByTestId('card').getAttribute('data-url'),url)
  assert.equal(await fresh.getByTestId('quote').innerText(),quote)
  await stale()
  await request('lock_recovered',{state:await screen()})
}

async function refuseOther({page}) {
  await page.goto(origin + 'popup.html')
  if (mode === 'replacement') {
    // The original profile still has browser permissions. Neither those
    // permissions nor its old pairing may authorize the new collection.
    for (const host of [alpha,beta]) {
      assert.ok(await page.evaluate(h => chrome.permissions.contains({origins:['https://' + h + '/*']}),host))
    }
  }
  await page.getByTestId('pair').click()
  const alert = page.getByRole('alert')
  await alert.waitFor()
  const message = await alert.innerText()
  assert.ok(message.includes('原来的 Chrome 配置') && message.includes('解除配对并清空'))
  assert.ok(!/alpha\.test|beta\.test|长期记忆|灰鹭五八|紫藤七三/.test(message))
  assert.equal(await page.locator('.pair-code,[data-testid="launch"],[data-testid="query"]').count(),0)
  await page.goto(origin + 'recall.html')
  await page.getByText('会话已结束',{exact:false}).waitFor()
  assert.equal(await page.locator('[data-testid="query"],[data-testid="card"]').count(),0)
}

// Read only the visible history UI of this fresh, offline test profile. No
// history permission, database export, product hook or artificial visit dates.
async function compareHistory(context, find, phase) {
  const history = await context.newPage()
  const all = [url,copy,beforeGrant].sort()
  const links = history.locator('history-item a:visible')
  const shown = () => links.evaluateAll(items => items.map(item => item.href))
  // The browser can also list the extension's own fixed entry pages.
  // Reject unexpected URLs (including any query or fragment) without logging them.
  const entries = ['opening.html','recall.html','popup.html'].map(path => origin + path)
  const rows = []
  try {
    for (const [i,[id,clue,expected,host]] of rounds[phase].entries()) {
      const row = {id}
      const native = async () => {
        await history.bringToFront()
        await history.goto('chrome://history/')
        await links.nth(2).waitFor()
        const initial = await shown()
        assert.ok(initial.every(u => entries.includes(u) || all.includes(u)), '出现意外的历史地址')
        const visits = initial.filter(u => !entries.includes(u))
        assert.deepEqual(phase === 'initial' ? visits.sort() : [...new Set(visits)].sort(),all,
          '必须先核对三个合成地址')
        const input = history.getByRole('searchbox')
        const started = performance.now()
        const terms = host ? host + ' ' + clue : clue
        await input.fill(terms)
        await input.press('Enter')
        const heading = history.getByRole('heading',{level:2}).filter({hasText:terms})
        await heading.or(history.getByText('找不到任何结果',{exact:true})).filter({visible:true}).waitFor()
        const found = await shown()
        assert.ok(found.every(u => all.includes(u)))
        if (await heading.count()) assert.ok(found.length)
        else assert.equal(found.length,0)
        row.history = score([...new Set(found)], Math.round(performance.now()-started), expected)
      }
      const local = async () => {
        const {urls,ms} = await find(clue,undefined,host)
        row.local = score(urls,ms,expected)
        if (id === 'prior') assert.deepEqual(urls,[], '不能补录或拿其他页代替授权前的访问')
        else assert.ok(row.local.correct, '本机找回集合有变化')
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
  const replacement = mode === 'replacement'
  const pairing = seed || replacement
  if (pairing) {
    await request('prepare')
    await page.goto(origin + 'opening.html')
    await worker.evaluate(() => chrome.action.openPopup())
    const button = await page.waitForFunction(() =>
      chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('[data-testid="pair"]:enabled'))
    const [pair] = await Promise.all([context.waitForEvent('page'),button.evaluate(b => b.click())])
    await pair.waitForURL(origin + 'popup.html')
    page = pair
    for (const op of seed ? ['decline','approve'] : ['approve']) {
      await page.getByTestId('pair').click()
      const code = await page.locator('.pair-code').innerText()
      await request(op,{code})
      if (op === 'decline') {
        await page.getByRole('alert').filter({hasText:'未确认配对'}).waitFor()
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
    '"][data-enabled="true"][data-capture="ready"][data-count="' + n + '"]').waitFor()
  for (const host of [alpha,beta]) {
    await app.locator('[data-testid="site-' + host + '"][data-enabled="false"][data-held="' + !pairing + '"]').waitFor()
  }
  assert.ok(await ui('query').isDisabled())
  assert.equal(await ui('card').count(),0)
  if (pairing) assert.equal(await ui('pause').getAttribute('data-paused'),'false')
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
    assert.equal(await permission(),!pairing)
    if (replacement && host === beta) continue
    await click('grant-' + host)
    if (pairing) await request('allow',{host,pid})
    await count(host,pairing || host === beta ? 0 : compare ? 3 : 1)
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
  await app.locator('[data-testid="pause"][data-paused="' + !replacement + '"]').waitFor()
  if (seed) await checkPolicy(app,worker,site)
  const queries = []
  async function find(word,expected,host) {
    await app.bringToFront()
    if (await ui('query').inputValue()) await click('clear')
    await click('period-all')
    const start = performance.now()
    if (host) await ui('site-filter').selectOption(host)
    await ui('query').fill(word)
    const t = performance.now()
    await click('search')
    await app.locator('[data-testid="results"][data-period="all"]').waitFor()
    if (expected) queries.push(Math.round(performance.now()-t))
    const urls = await ui('card').evaluateAll(items => items.map(c => c.dataset.url))
    if (expected) assert.deepEqual([...urls].sort(),expected)
    if (!urls.length) await ui('no-match').waitFor()
    assert.deepEqual(site.opened,[])
    return {urls,ms:Math.round(performance.now()-start)}
  }
  if (replacement) {
    // A real grant and rebuild must not revive the previous owner's alpha article.
    await find('长期记忆',[])
    site.show({...A1,p2:'紫藤七三'})
    const visit = await context.newPage()
    await visit.goto(url)
    await count(alpha,1)
    assert.deepEqual(site.opened.splice(0),[url])
    await find('紫藤七三',[url])
    await browser('profile',refuseOther)
    await find('紫藤七三',[url])
    assert.equal(await ui('quote').innerText(),'紫藤七三')
    await find('长期记忆',[])
    await count(alpha,1)
    await request('verified',{queries})
    return
  }
  const comparison = seed ? {initial:await compareHistory(context,find,'initial')} : undefined
  async function compareAfterVisit(phase,article,n) {
    await app.bringToFront()
    await click('pause')
    await app.locator('[data-paused="false"]').waitFor()
    site.show(article)
    const visit = await context.newPage()
    await visit.goto(article.url)
    await count(alpha,n)
    await visit.close()
    assert.deepEqual(site.opened.splice(0),[article.url])
    await app.bringToFront()
    await click('pause')
    await app.locator('[data-paused="true"]').waitFor()
    comparison[phase] = await compareHistory(context,find,phase)
  }
  await find(phrase, seed ? ['https://beta.test/articles/42'] : [])
  const originals = seed ? [url,'https://beta.test/articles/42'] : [url]
  if (seed || mode === 'reinstall') await browser('second',refuseOther)
  // Finish the shared round before opening any result can refresh its timestamp.
  if (seed && compare) await compareAfterVisit('shared',C1,2)
  await find('长期记忆',originals)
  for (const card of await ui('card').all()) {
    assert.equal(await card.getByTestId('quote').innerText(),quote)
    if (seed) {
      const [lo,hi] = visits.get(await card.getAttribute('data-url'))
      const at = Number(await card.getAttribute('data-at'))
      assert.ok(lo <= at && at <= hi,'访问时间不在实际导航到确认之间')
    }
  }
  if (manualLock) await checkManualLock(context,app,page)
  if (seed) {
    await ui('pause-open').waitFor()
    const original = app.locator('[data-testid="card"][data-url="' + url + '"]')
    await original.getByTestId('context').click()
    await original.getByTestId('context-panel').waitFor()
    assert.deepEqual(await original.getByTestId('paragraph').allTextContents(),[A1.p1,quote])
    await original.getByTestId('history').click()
    await original.getByTestId('history-panel').waitFor()
    assert.equal(await original.getByTestId('reference').count(),0)
    assert.deepEqual(site.opened,[])
    const [target] = await Promise.all([context.waitForEvent('page'),original.getByTestId('open').click()])
    await target.waitForURL(url)
    await app.locator('[data-testid="landing"][data-status="located"]').waitFor()
    const hit = target.locator('article p').nth(1)
    assert.equal(await hit.innerText(),quote)
    assert.ok(await hit.isVisible() && await hit.getAttribute('data-onceseen-hit') !== null)
    assert.equal(await target.locator('[data-onceseen-hit]').count(),1)
    assert.deepEqual(site.opened.splice(0),[url])
    await count(alpha,compare ? 2 : 1)
    if (compare) {
      await target.close()
      await compareAfterVisit('edited',A2,3)
    }
  }
  await request('verified',{readyMs,queries,comparison})
}

try {
  if (mode === 'fulltext') {
    const {checkFulltext} = await import('./fulltext.mjs')
    await browser('fulltext',async args => {
      await args.page.waitForTimeout(1000)
      await request('fulltext_blank',await processes(args.context))
      const scores = await checkFulltext(args,[C1,A1,{...B1,p3:phrase},C1,A2])
      await request('scores',{scores})
    })
  } else if (mode === 'probe') {
    await browser('blank',probe)
    await browser('probe',probe)
  } else await browser(mode === 'replacement' ? 'second' : 'profile',exercise)
} finally {
  await replies.return()
  process.stdin.destroy()
}
