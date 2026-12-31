// Run one case per fresh native test store. The caller owns the temporary host registration.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertFirstDay, assertHardWeek, assertRecall, routeArticles, scenario, setClock } from './scenarios.mjs'

const { chromium } = createRequire(new URL('../extension/package.json', import.meta.url))('playwright')
const [extension, data, name, mode, profile, evidence] = process.argv.slice(2)
const resume = mode === '--resume'
const demo = mode === '--demo' || mode === '--first' || mode === '--history'
const firstWalkthrough = mode === '--first' || mode === '--check-first'
const trial = {run:randomUUID(), name, fixture:2, queries:[], opens:[]}
const retrieval = ['Q03','Q04','Q07','Q13a','Q13b','Q13c','Q14'].includes(name)
const lifecycle = ['Q10','Q11','Q11b','Q16'].includes(name)
const recovery = ['Q12','Q12b','Q12c','W02'].includes(name)
const permissions = ['W01a','W01b','W01c','W01d','W01e','W01f'].includes(name)
assert.ok(extension && data && (retrieval || lifecycle || permissions || recovery ||
  ['Q00','Q01','Q02','Q02b','Q09','Q17','Q17b','Q18','W03'].includes(name)),
  'node tests/browser.mjs <extension dir> <test-data dir> <case>')
const dist = resolve(extension)
if (evidence) {
  const path = relative(realpathSync(resolve(import.meta.dirname,'..')),realpathSync(evidence))
  assert.ok(isAbsolute(path) || path.startsWith('..' + sep),'证据只能写到仓外临时目录')
  assert.ok(mode === '--seed' && ['Q00','Q01','Q02','Q17','Q17b'].includes(name))
}
assert.ok(existsSync(join(dist, 'manifest.json')), '缺少已构建的扩展')
assert.ok(existsSync(join(data, '.lab')), '拒绝使用没有 .lab 标记的数据目录')
const plan = name === 'Q17b' ? scenario('Q17', { swapped: false }) :
  scenario(lifecycle || permissions || recovery || ['Q02b','Q09','W03'].includes(name) ? 'Q01' : name)
const origin = 'chrome-extension://jegcpgkdemfcjpbmigmlkikagjpmbomk'
const clock = async ms => {
  const retries = await setClock(data, ms)
  if (retries) trial.clockRetries = (trial.clockRetries || 0) + retries
}

const shots = !evidence && process.env.ONCESEEN_SHOTS
if (shots) {
  const path = relative(resolve(import.meta.dirname, '../.local'), resolve(shots))
  assert.ok(!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep), '截图仅写入本仓 .local')
  mkdirSync(shots, { recursive: true })
}
async function capture(page, label) {
  if (shots) await page.screenshot({ path: join(shots, name + '-' + label + '.png'), fullPage: true })
}

// Restart tests reuse only the profile owned by this trial's temporary bundle.
if (profile) {
  assert.equal(resolve(profile), resolve(dist,'../profile'))
  assert.equal(existsSync(profile), resume)
}
await clock(resume ? plan.queryAt : name === 'Q00' ? plan.visits[0].at : plan.grantAt)
const context = await chromium.launchPersistentContext(profile || '', {
  channel: 'chromium', headless: !demo, offline: true, acceptDownloads: false,
  timezoneId: plan.timeZone, locale: 'zh-CN', viewport: { width: 1360, height: 940 },
  args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist,
    ...(name === 'Q09' ? ['--disable-auto-reload'] : [])]
})
context.setDefaultTimeout(12_000)
const errors = []
context.on('weberror', event => errors.push(event.error().message))
let site
try {
  site = await routeArticles(context)
  let popup = context.pages()[0] ?? await context.newPage()
  const start = performance.now()
  if (resume && name === 'W01b') {
    await popup.goto(origin + '/opening.html')
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    assert.equal(await worker.evaluate(async () => {
      const {labOfflineStart} = await chrome.storage.local.get('labOfflineStart')
      return !!labOfflineStart && !globalThis.labBreak
    }),true)
    // Restore only Chrome's permission while the native service is still absent.
    await popup.evaluate(() => {
      const button = document.createElement('button')
      button.onclick = async () => {
        button.dataset.done = String(await chrome.permissions.request({origins:['https://beta.test/*']}))
      }
      document.body.append(button)
    })
    await popup.locator('button').click()
    if (!await popup.evaluate(() => chrome.permissions.contains({origins:['https://beta.test/*']}))) {
      await choosePermission('beta.test','allow')
    }
    await popup.locator('button[data-done="true"]').waitFor()
    await worker.evaluate(() => globalThis.labIdle('active'))
    await popup.waitForFunction(async () => {
      const {removed} = await chrome.storage.local.get('removed')
      return !!removed?.['beta.test']
    })
    for (let i=0; i<100 && !await worker.evaluate(() => globalThis.labDropped); i++) {
      await new Promise(resolve => setTimeout(resolve,50))
    }
    assert.equal(await worker.evaluate(() => globalThis.labDropped),true)
  }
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
  if (!resume) {
    await popup.getByTestId('pair').waitFor()
    trial.readyMs = Math.round(performance.now() - start)
    await popup.getByTestId('pair').click()
  }
  await popup.getByTestId('launch').waitFor()
  const [app] = await Promise.all([context.waitForEvent('page'), popup.getByTestId('launch').click()])
  await app.waitForURL(origin + '/recall.html')
  const ui = id => app.getByTestId(id)
  const click = id => ui(id).click()
  if (!resume) {
    // The URL can commit before the page has obtained its native session.
    // Verify the initial choice before another tab takes the foreground.
    await ui('grant-alpha.test').waitFor()
    for (const host of ['alpha.test','beta.test']) {
      assert.equal(await ui('site-' + host).getAttribute('data-enabled'),'false')
    }
  }
  const count = async host => Number(await ui('site-' + host).getAttribute('data-count'))
  const expectCount = (host, n) => app.locator(
    `[data-testid="site-${host}"][data-enabled="true"][data-capture="ready"][data-count="${n}"]`
  ).waitFor({ state: 'attached' })

  async function grant(host, choice = 'allow') {
    await app.locator(`[data-testid="grant-${host}"]:enabled`).waitFor()
    const permission = () => popup.evaluate(host =>
      chrome.permissions.contains({origins:['https://' + host + '/*']}), host)
    const prior = await permission()
    if (prior) {
      assert.ok(resume || ['--demo','--check-demo','--history','--check-history'].includes(mode), '新配置不能预授主机权限')
      return click('grant-' + host)
    }
    await click('grant-' + host)
    // Chrome may restore an earlier, explicitly granted optional permission without prompting.
    if (choice === 'allow' && await permission()) return
    await choosePermission(host,choice)
    assert.equal(await permission(), choice === 'allow')
    if (choice === 'deny') {
      await app.getByText('未允许该站点，不会记录。').waitFor()
      assert.equal(await ui('site-' + host).getAttribute('data-enabled'),'false')
    }
  }

  async function choosePermission(host,choice) {
    const browser = await context.browser().newBrowserCDPSession()
    const {processInfo} = await browser.send('SystemInfo.getProcessInfo')
    await browser.detach()
    const pid = processInfo.find(p => p.type === 'browser').id
    await promisify(execFile)(resolve(import.meta.dirname,'../.venv/Scripts/python.exe'),
      ['-B',join(import.meta.dirname,'permission_prompt.py'),String(pid),host,choice],
      {windowsHide:true, timeout:20_000})
  }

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
        title: await item.getByTestId('title').innerText(),
        quote: await item.getByTestId('title-only').count() ? null : await item.getByTestId('quote').innerText()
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
    await clock(event.at)
    site.show(page)
    await source.bringToFront()
    await source.goto(page.url)
    await source.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
  }

  const first = name === 'Q00'
  const counts = new Map([['alpha.test', 0]])
  let binding
  if (!resume && name !== 'W01e') await seed()
  async function seed() {
    if (first) await visit(plan.visits[0])
    else counts.set('beta.test', 0)
    await app.bringToFront()
    await clock(plan.grantAt)
    if (firstWalkthrough) {
      assert.equal(await popup.evaluate(async () => (await chrome.permissions.getAll()).origins.length),0)
      assert.deepEqual(site.opened,[plan.pages.A1.url])
      assert.ok(await ui('query').isDisabled())
      assert.equal(await ui('card').count(),0)
      await capture(app,'first')
      console.log('空库演示。允许 alpha.test，等「已就绪」后搜“记忆”。切到文章标签刷新一次，再搜同一个词。关闭完整搜索页结束，最长 10 分钟。')
      if (demo) return
    }
    if (first) await grant('alpha.test','deny')
    for (const host of counts.keys()) {
      await grant(host)
      await expectCount(host, 0)
    }
    if (name === 'W01d') {
      const {prepareSiteControls} = await import('./permission_lifecycle.mjs')
      await prepareSiteControls({context,app,popup,origin,click,expectCount})
    }
    if (evidence) {
      const {startBinding} = await import('./binding.mjs')
      binding = await startBinding(name,plan,app,[...counts.keys()])
    }

    let beforeCount
    if (first) {
      await source.bringToFront()
      await source.waitForFunction(() => document.hasFocus())
      assert.equal(await empty(plan.query, 'auto'), 'no-match')
      assert.match(await ui('no-match').innerText(),/还没有记录/)
      assert.doesNotMatch(await ui('no-match').innerText(),/已查找/)
      beforeCount = await count('alpha.test')
    }
    if (name === 'Q11b') return
    for (const event of plan.visits) {
      if (event.at < plan.grantAt) continue
      if (firstWalkthrough) {
        await clock(event.at)
        await source.bringToFront()
        await source.reload()
      } else await visit(event)
      if (event.page !== 'X1') {
        const host = new URL(plan.pages[event.page].url).hostname
        counts.set(host, counts.get(host) + 1)
        // Keep the article in front until the service confirms the event.
        await expectCount(host, counts.get(host))
        if (binding) await binding.observe(source,event)
      }
    }
    await clock(plan.queryAt)
    assert.deepEqual(site.opened.splice(0), plan.visits.map(v => plan.pages[v.page].url))
    if (firstWalkthrough) {
      const [worker] = context.serviceWorkers()
      const searches = () => worker.evaluate(() => globalThis.labSession.searches)
      await app.bringToFront()
      assert.equal(await ui('query').inputValue(),plan.query)
      assert.equal(await searches(),1)
      assert.doesNotMatch(await ui('results').innerText(),/没有匹配|还没有记录/)
      await ui('new-records').waitFor()
      await capture(app,'refresh')
      await click('retry')
      assert.equal(await ui('quote').innerText(),plan.pages.A1.p2)
      assert.equal(await ui('new-records').count(),0)
      assert.equal(await searches(),2)
    }
    if (first) {
      assertFirstDay({
        beforeCount, afterCount: await count('alpha.test'),
        previousWeek: await empty(plan.hardQuery, 'week'),
        today: await empty('量子传感器', 'today')
      })
      assert.match(await ui('no-match').innerText(),/已查找，没有匹配/)
    } else if (name !== 'Q18') {  // Q18 measures the first lookup with a cold index validation cache.
      assert.equal(await empty('蓝杉九四七', 'all'), 'no-match', '排除页不能进入结果')
    }
  }

  if (name === 'Q01') {
    for (const clue of ['图','上周']) {
      assert.deepEqual(await search(clue),[])
      await ui('refine').waitFor()
      assert.equal(await ui('no-match').count(),0)
    }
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

  async function waitForExit() {
    if (!app.isClosed()) await app.waitForEvent('close', {timeout:600_000}).catch(e => {
      if (e.name !== 'TimeoutError' && !app.isClosed()) throw e
    })
  }
  if (mode === '--first') {
    await waitForExit()
  } else if (name === 'Q18') {
    const {checkHistory} = await import('./evidence.mjs')
    await checkHistory({context,app,popup,source,site,plan,search,click,ui,expectCount,capture,toolbar,trial,demo})
    if (demo) await waitForExit()
  } else if (mode === '--demo' || mode === '--check-demo') {
    const revised = '改稿将长期记忆分为四类。'
    const {url,p2} = plan.pages.B1
    site.show({...plan.pages.B1, p2:revised})
    await source.bringToFront()
    await source.goto(url)
    await expectCount('beta.test',2)
    assert.deepEqual(site.opened.splice(0),[url])
    await app.bringToFront()
    await click('pause')
    await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
    assert.equal((await search(plan.query))[0].url, 'https://alpha.test/articles/17')
    assert.equal(await ui('version').count(), 2)
    console.log('合成记录已暂停。选择 beta.test，点「对照引文」，分别打开两版核对。关闭完整搜索页结束演示，最长 10 分钟。')
    if (!demo) {
      await ui('site-filter').selectOption('beta.test')
      await app.locator('[data-testid="results"][data-period="prefer"]').waitFor()
      assert.equal(await ui('card').count(),1)
      await click('compare')
      assert.deepEqual((await ui('compare-quote').allTextContents()).sort(),[p2,revised].sort())
      await capture(app,'compare')
      for (const [hour,quote,status] of [[9,p2,'changed'],[12,revised,'located']]) {
        await ui('version').filter({hasText:hour === 9 ? '09:00' : '12:00'}).click()
        assert.equal(await ui('quote').innerText(),quote)
        assert.deepEqual(site.opened,[])
        const [target] = await Promise.all([context.waitForEvent('page'),click('open')])
        await target.waitForURL(url)
        await app.locator('[data-testid="landing"][data-status="' + status + '"]').waitFor()
        assert.equal(await target.locator('article p').nth(1).innerText(),revised)
        assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),
          status === 'located' ? [revised] : [])
        assert.deepEqual(site.opened.splice(0),[url])
        await target.close()
        await app.bringToFront()
      }
      await expectCount('beta.test',2)
      await ui('site-filter').selectOption('')
      await app.locator('[data-testid="results"][data-period="prefer"]').waitFor()
      await click('period-week')
      await app.locator('[data-testid="results"][data-period="week"]').waitFor()
      assert.equal(await ui('card').getAttribute('data-url'),plan.pages.A1.url)
      assert.deepEqual(site.blocked,[])
      assert.deepEqual(errors,[])
      setTimeout(() => void app.close(), 300)
    }
    await waitForExit()
  } else if (name === 'Q02b') {
    const {checkVersions} = await import('./landing.mjs')
    await checkVersions({context,popup,app,source,site,plan,search,click,ui,expectCount,capture})
  } else if (name === 'W03') {
    const {checkSession} = await import('./session.mjs')
    await checkSession({context,popup,app,origin,site})
  } else if (retrieval) {
    const {checkRetrieval} = await import('./retrieval.mjs')
    await checkRetrieval({name,app,plan,search,empty,site,ui})
    if (name === 'Q03') {
      for (const host of ['beta.test','alpha.test','']) {
        await ui('site-filter').selectOption(host)
        await app.locator('[data-testid="results"][data-period="prefer"]').waitFor()
        const addresses = await ui('card').evaluateAll(items => items.map(c => c.dataset.url).sort())
        const both = ['https://alpha.test/articles/17','https://beta.test/articles/42']
        assert.deepEqual(addresses,host ? both.filter(url => new URL(url).host === host) : both)
        assert.equal((await ui('results').innerText()).includes('哪个站点'), !host)
        assert.equal(await ui('query').inputValue(),plan.query)
      }
      const {forgetBeforeGrant} = await import('./permission_lifecycle.mjs')
      await forgetBeforeGrant({context,app,ui,click})
      await grant('beta.test')
      await expectCount('beta.test',0)
      assert.deepEqual((await search('长期记忆','week')).map(c => c.url),['https://alpha.test/articles/17'])
      assert.match(await ui('partial-week').innerText(),/beta\.test 未覆盖/)
      await ui('site-filter').selectOption('beta.test')
      await ui('uncovered').waitFor()
      assert.equal(await ui('card').count(),0)
      await ui('site-filter').selectOption('alpha.test')
      await ui('card').waitFor()
      assert.equal(await ui('partial-week').count(),0)
      assert.deepEqual(site.opened,[])
    }
  } else if (name === 'Q11b') {
    const {checkPauseCoverage} = await import('./lifecycle.mjs')
    await checkPauseCoverage({context,app,source,site,plan,search,empty,ui,click,expectCount,clock,capture})
  } else if (lifecycle) {
    const {checkLifecycle} = await import('./lifecycle.mjs')
    await checkLifecycle({name,context,app,popup,source,site,plan,search,empty,ui,click,expectCount,clock,grant,visit})
  } else if (name === 'W01e') {
    const {checkFirstVisit} = await import('./first_visit.mjs')
    await checkFirstVisit({context,app,popup,source,site,plan,search,empty,ui,click,expectCount,grant,capture,clock,toolbar})
  } else if (name === 'W01f') {
    const {checkRevokedBody} = await import('./permission_lifecycle.mjs')
    await checkRevokedBody({context,app,popup,source,site,plan,search,empty,ui,click,expectCount,grant})
  } else if (permissions) {
    const {checkPermissions} = await import('./permission_lifecycle.mjs')
    await checkPermissions({name,resume,context,app,popup,source,site,plan,search,empty,ui,click,expectCount,
      clock,grant,origin,dist,checkToolbar})
    if (name === 'W01b' && !resume) {
      await popup.evaluate(() => chrome.storage.local.set({labOfflineStart:true}))
    }
    if (name === 'W01b' && resume) {
      assert.equal(await context.serviceWorkers()[0].evaluate(() => globalThis.labReplayed),true)
    }
  } else if (name === 'Q09') {
    const {checkLandingCases} = await import('./landing.mjs')
    await checkLandingCases({context,app,popup,source,site,plan,search,click,ui,clock,expectCount,origin})
  } else if (recovery) {
    await checkRecovery()
  } else await checkLanding()
  assert.deepEqual(site.blocked, [])
  assert.deepEqual(errors, [], '页面脚本异常')
  if (binding) writeFileSync(join(evidence,name + '.json'),JSON.stringify(await binding.finish()),{flag:'wx'})
  console.log(JSON.stringify(trial))
  console.log(name, mode || '', demo ? '演示结束' : '通过')

  async function checkRecovery() {
    const a = 'https://alpha.test/articles/17'
    const b = 'https://beta.test/articles/42'
    const urls = async () => (await search(plan.query)).map(c => c.url)
    if (!resume) {
      assert.deepEqual(await urls(), [a,b])
      return
    }

    // Chrome reports both host permissions present. Neither may recover the previous
    // records without a fresh decision from the paired profile.
    for (const host of ['alpha.test','beta.test']) {
      await app.locator(`[data-testid="site-${host}"][data-held="true"]`).waitFor()
    }
    assert.ok(await ui('query').isDisabled())
    assert.equal(await ui('card').count(), 0)
    await grant('beta.test')
    await expectCount('beta.test',1)
    assert.deepEqual(await urls(), [b])
    if (name === 'Q12b') {
      // Only beta is proven. Repairing it must not touch the damaged alpha partition.
      await click('settings')
      await click('rebuild')
      await app.getByText('已重建可查站点的索引。锁定的站点未处理。').waitFor()
      await click('recall')
    }
    await grant('alpha.test')
    const damaged = name !== 'W02'
    await expectCount('alpha.test',damaged ? 2 : 1)
    if (damaged) {
      // Prove that the site filter is applied before checking/searching a
      // broken partition, not by hiding one card after a global query.
      await ui('site-filter').selectOption('beta.test')
      await ui('query').fill(plan.query)
      await click('search')
      await ui('card').waitFor()
      assert.equal(await ui('card').getAttribute('data-url'),b)
      await click('clear')
      await ui('query').fill(plan.query)
      await click('search')
      const error = app.getByRole('alert')
      await error.waitFor()
      assert.equal(await ui('no-match').count(), 0)
      assert.equal(await ui('card').count(), 0)
      assert.equal(await ui('open').count(), 0)
      await capture(app,'error')
      await ui('site-filter').selectOption('beta.test')
      await click('search')
      await ui('card').waitFor()
      assert.equal(await ui('card').getAttribute('data-url'),b)
      assert.equal(await error.count(),0)
      await ui('site-filter').selectOption('')
      await error.waitFor()
      assert.equal(await ui('card').count(),0)
      if (name === 'Q12c') {
        assert.match(await error.innerText(), /重建索引无法修复原记录/)
        assert.equal(await error.getByTestId('rebuild').count(), 0)
        await expectCount('alpha.test',2)
        await click('revoke-alpha.test')
        await click('confirm')
        await app.locator('[data-testid="site-alpha.test"][data-enabled="false"]').waitFor()
        assert.deepEqual(await urls(), [b])
        assert.deepEqual(site.opened, [])
        return
      }
      await error.getByTestId('rebuild').click()
    } else {
      assert.deepEqual(await search('长期记忆','week'), [])
      await click('settings')
      await click('rebuild')
    }
    await app.getByText('索引已重建。').waitFor()
    if (!damaged) await click('recall')
    assert.deepEqual(await urls(), damaged ? [a,b] : [b])
    assert.equal((await search('工作记忆'))[0].url,'https://alpha.test/articles/24')
    assert.deepEqual(site.opened, [])
  }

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

  async function toolbar(worker, alphaTab) {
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
    return {opened,find}
  }

  async function checkToolbar(worker, alphaTab) {
    // Add a new beta-only phrase after scoring Q01, keeping its fixtures and oracle unchanged.
    site.show({...plan.pages.B1, p3:'灰鹭五八'})
    await source.bringToFront()
    await source.goto(plan.pages.B1.url)
    await expectCount('beta.test', 2)
    assert.deepEqual((await search('灰鹭五八')).map(c => c.url), ['https://beta.test/articles/42'])
    assert.deepEqual(site.opened.splice(0), ['https://beta.test/articles/42'])
    const {opened,find} = await toolbar(worker,alphaTab)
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
      if (binding) await binding.capture(cards)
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
      if (binding) await binding.landed(target,status)
      if (!hard) await capture(target, 'landing')
      return target
    }

    if (binding && first) {
      const cards = await search(plan.hardQuery,'week')
      assert.equal(cards.length,0)
      await ui('uncovered').waitFor()
      await binding.capture(cards)
      assert.deepEqual(site.opened,[])
      return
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
    if (name === 'Q01' && !binding) {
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

  }
} catch (error) {
  // Do not log page text, queries, origins, document ids or pairing material.
  const views = await Promise.all(context.pages().filter(p => p.url() === origin + '/recall.html')
    .map(p => p.evaluate(() => ({
      visibility:document.visibilityState,
      paired:!!document.querySelector('[data-testid="settings"]'),
      grants:document.querySelectorAll('[data-testid^="grant-"]').length,
      alert:!!document.querySelector('[role="alert"]'),
      locked:!!document.querySelector('h1')?.textContent.includes('锁定')
    })).catch(() => null)))
  console.error(name, { blockedRequests: site?.blocked.length, pageErrors: errors.length, views })
  throw error
} finally {
  await context.close()
}
