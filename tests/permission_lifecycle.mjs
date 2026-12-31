import assert from 'node:assert/strict'
import { routeArticles } from './scenarios.mjs'

const alpha = 'alpha.test'
const beta = 'beta.test'
const oldWord = '灰鹭五八'
const newWord = '紫藤七三'

const pattern = host => 'https://' + host + '/*'
const inactive = (app, host, held = false) =>
  app.locator(`[data-testid="site-${host}"][data-enabled="false"][data-held="${held}"]`).waitFor()

// Separate local invalidation from Chrome completing an explicit removal.
export async function forgetBeforeGrant({context,app,ui,click}) {
  const [worker] = context.serviceWorkers()
  await worker.evaluate(() => {
    const permissions = chrome.permissions
    const remove = permissions.remove.bind(permissions)
    permissions.remove = async request => {
      permissions.remove = remove
      await new Promise(resolve => { globalThis.labRemove = resolve })
      delete globalThis.labRemove
      return remove(request)
    }
  })
  await click('revoke-beta.test')
  await click('confirm')
  await inactive(app,'beta.test')
  await app.getByText('正在清理记录并移除站点权限…').waitFor()
  assert.equal(await ui('card').count(),0)
  assert.equal(await ui('grant-beta.test').count(),0)
  await worker.evaluate(async () => {
    for (let i=0; i<100 && !globalThis.labRemove; i++) await new Promise(r => setTimeout(r,30))
    if (!globalThis.labRemove || !await chrome.permissions.contains({origins:['https://beta.test/*']}))
      throw Error('expected a pending browser removal')
    globalThis.labRemove()
  })
  await ui('grant-beta.test').waitFor()
  assert.equal(await worker.evaluate(() => chrome.permissions.contains({origins:['https://beta.test/*']})),false)
}

// The real content script has handed over a page. At the bridge's permission
// check, delay a genuine "yes" until Chrome has actually revoked that host.
async function holdPageProof(worker) {
  return worker.evaluate(() => {
    const permissions = chrome.permissions
    const contains = permissions.contains.bind(permissions)
    const {extracted,sent} = globalThis.labCounts
    let foregroundChecked = false
    permissions.contains = async request => {
      const answer = await contains(request)
      if (!answer || !request.origins.includes('https://alpha.test/*') ||
          globalThis.labCounts.extracted === extracted) return answer
      if (!foregroundChecked) {
        foregroundChecked = true
        return answer
      }
      permissions.contains = contains
      await new Promise(resolve => { globalThis.labReleaseProof = resolve })
      delete globalThis.labReleaseProof
      return answer
    }
    return {extracted,sent}
  })
}

export async function checkRevokedBody({context,app,popup,source,site,plan,search,empty,ui,click,expectCount,grant}) {
  const [worker] = context.serviceWorkers()
  const {A1,B1,C1} = plan.pages
  for (const verify of [false,true]) {
    const term = verify ? '松雀六三' : '工作记忆'
    assert.deepEqual((await search(term)).map(card => card.url),[verify ? A1.url : C1.url])
    const {extracted,sent} = await holdPageProof(worker)
    if (verify) {
      const [target] = await Promise.all([context.waitForEvent('page'),click('open')])
      await target.waitForURL(A1.url)
    } else {
      site.show({...A1,p3:'海桐九二'})
      await source.bringToFront()
      await source.goto(A1.url)
    }
    await worker.evaluate(async () => {
      for (let i=0;i<100 && !globalThis.labReleaseProof;i++) await new Promise(r => setTimeout(r,30))
      if (!globalThis.labReleaseProof) throw Error('missing page permission check')
    })
    assert.deepEqual(site.opened.splice(0),[A1.url])
    assert.ok(await popup.evaluate(() => chrome.permissions.remove({origins:['https://alpha.test/*']})))
    await popup.waitForFunction(async () => {
      const {removed,grants} = await chrome.storage.local.get(['removed','grants'])
      return !!removed?.['alpha.test'] && !grants?.['alpha.test']
    })
    await ui('card').waitFor({state:'detached'})
    await worker.evaluate(() => globalThis.labReleaseProof())
    await inactive(app,alpha)
    await popup.waitForFunction(async () => !(await chrome.storage.local.get('removed')).removed?.['alpha.test'])
    assert.deepEqual(await worker.evaluate(() => globalThis.labCounts),{extracted:extracted+1,sent})
    assert.equal(await ui('landing').count(),0)
    assert.deepEqual((await search('长期记忆')).map(card => card.url),[B1.url])
    await grant(alpha)
    await expectCount(alpha,0)
    assert.equal(await empty(term,'all'),'no-match')
    assert.equal(await empty('海桐九二','all'),'no-match')
    if (!verify) {
      site.show({...A1,p3:'松雀六三'})
      await source.bringToFront()
      await source.goto(A1.url)
      await expectCount(alpha,1)
      assert.deepEqual(site.opened.splice(0),[A1.url])
    }
  }
}

// 只在本次临时配置里操作准确扩展的可见开关。另用只读 API 核对实际获准的全部主机。
async function siteControls({context, popup, origin}, action) {
  const id = new URL(origin).hostname
  assert.equal(await popup.evaluate(() => chrome.runtime.id), id)
  const page = await context.newPage()
  try {
    await page.goto('chrome://extensions/?id=' + id)
    await page.getByRole('heading', { name: 'OnceSeen · 曾见', exact: true }).waitFor()
    const toggle = (host, checked) => page.getByRole('switch', {
      name: pattern(host), exact: true, checked, disabled: false
    })
    const check = (...hosts) => popup.waitForFunction(async expected => {
      const { origins } = await chrome.permissions.getAll()
      return origins.length === expected.length && expected.every(item => origins.includes(item))
    }, hosts.map(pattern))
    await action(page, toggle, check)
  } finally {
    await page.close()
  }
}

export async function prepareSiteControls(options) {
  // Chrome 161 的总开关默认开启，此时不能单独切换乙站。关闭会同时撤销两站，
  // 所以必须在空库操作，逐站恢复并再次确认产品许可，之后才从头重放浏览经历。
  const {app, click, expectCount} = options
  for (const host of [alpha, beta]) await expectCount(host, 0)
  await siteControls(options, async (page, toggle, check) => {
    await check(alpha, beta)
    await page.getByRole('switch', { name: /^自动允许访问以下网站/, checked: true }).click()
    await check()
    for (const host of [alpha, beta]) await inactive(app, host)
    await toggle(alpha, false).click()
    await check(alpha)
    await toggle(beta, false).click()
    await check(alpha, beta)
  })
  await app.bringToFront()
  for (const host of [alpha, beta]) {
    await inactive(app, host)
    await click('grant-' + host)
    await expectCount(host, 0)
  }
}

export async function setBetaAccess(options, enabled) {
  await siteControls(options, async (_, toggle, check) => {
    await toggle(alpha, true).waitFor()
    await toggle(beta, !enabled).click()
    await toggle(beta, enabled).waitFor()
    await toggle(alpha, true).waitFor()
    if (enabled) await check(alpha, beta)
    else await check(alpha)
  })
}

async function checkOtherProfile(context, dist, origin) {
  // 同一扩展 ID 与本机程序，另一个由 Playwright 管理的空配置文件。
  const other = await context.browser().browserType().launchPersistentContext('', {
    channel: 'chromium', headless: true, offline: true, acceptDownloads: false,
    args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist]
  })
  try {
    other.setDefaultTimeout(12_000)
    const site = await routeArticles(other)
    const page = other.pages()[0] ?? await other.newPage()
    await page.goto(origin + '/popup.html')
    await page.getByTestId('pair').waitFor()
    assert.equal(await page.getByTestId('launch').count(), 0)
    await page.goto(origin + '/recall.html')
    await page.getByText('会话已结束', { exact: false }).waitFor()
    assert.equal(await page.getByTestId('query').count(), 0)
    assert.equal(await page.getByTestId('card').count(), 0)
    assert.deepEqual([...site.opened, ...site.blocked], [])
  } finally {
    await other.close()
  }
}

export async function checkPermissions({
  name, resume, context, app, popup, source, site, plan, search, empty, ui, click,
  expectCount, clock, grant, origin, dist, checkToolbar
}) {
  assert.ok(['W01a', 'W01b', 'W01c', 'W01d'].includes(name))
  const settings = name === 'W01d'
  const online = name === 'W01a' || settings
  const worker = context.serviceWorkers()[0]
  const betaOrigin = { origins: ['https://beta.test/*'] }
  const urls = async word => (await search(word, 'all')).map(card => card.url)
  const unchangedAlpha = async () => {
    await expectCount(alpha, 2)
    assert.deepEqual(await urls('工作记忆'), [plan.pages.C1.url])
    assert.deepEqual(await urls('长期记忆'), [plan.pages.A1.url])
  }

  if (!resume) {
    // 只建立本站弹窗需要的前台标签，不新增甲站事件。各组独立证明旧词存在。
    await click('pause')
    await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
    const alphaTab = await context.newPage()
    await alphaTab.goto(plan.pages.A1.url)
    assert.deepEqual(site.opened.splice(0), [plan.pages.A1.url])
    await app.bringToFront()
    await click('pause')
    await app.locator('[data-testid="pause"][data-paused="false"]').waitFor()
    await checkToolbar(worker, alphaTab)
    await expectCount(alpha, 2)
    await expectCount(beta, 2)
    assert.deepEqual(await urls(oldWord), [plan.pages.B1.url])

    if (!online) {
      await worker.evaluate(() => globalThis.labBreak())
      await app.getByText('会话已结束', { exact: false }).waitFor()
      assert.equal(await ui('card').count(), 0)
      assert.equal(await ui('query').count(), 0)
    }
    if (name === 'W01c') {
      // 断桥没有撤权，同一扩展会话须可从新入口再次查到旧记录。
      await popup.bringToFront()
      await popup.reload()
      const [fresh] = await Promise.all([
        context.waitForEvent('page'), popup.getByTestId('launch').click()
      ])
      await fresh.waitForURL(origin + '/recall.html')
      await fresh.locator('[data-testid="site-beta.test"][data-enabled="true"][data-count="2"]').waitFor()
      assert.equal(await fresh.getByTestId('query').inputValue(), '')
      assert.equal(await fresh.getByTestId('card').count(), 0)
      await fresh.getByTestId('query').fill(oldWord)
      await fresh.getByTestId('search').click()
      assert.equal(await fresh.getByTestId('card').getAttribute('data-url'), plan.pages.B1.url)
      await checkOtherProfile(context, dist, origin)
      return
    }

    // 只动浏览器权限，不走产品里的“忘记本站”。
    if (settings) await setBetaAccess({context, popup, origin}, false)
    else assert.ok(await popup.evaluate(p => chrome.permissions.remove(p), betaOrigin))
    assert.equal(await popup.evaluate(p => chrome.permissions.contains(p), betaOrigin), false)
    if (name === 'W01b') {
      // 退出浏览器前，必须已持久记录失效代次，不能靠恢复时仍缺权限来猜。
      await popup.waitForFunction(async host => {
        const { removed, grants } = await chrome.storage.local.get(['removed', 'grants'])
        return !!removed?.[host] && !grants?.[host]
      }, beta)
      return
    }
    await inactive(app, beta)
    assert.equal(await ui('card').count(), 0)
    assert.equal(await empty(oldWord, 'all'), 'no-match')
    await unchangedAlpha()
    if (settings) {
      await setBetaAccess({context, popup, origin}, true)
      await inactive(app, beta)
      assert.equal(await empty(oldWord, 'all'), 'no-match')
      await inactive(app, beta)
      await click('grant-' + beta)
    } else await grant(beta)
    await expectCount(beta, 0)
    assert.equal(await empty(oldWord, 'all'), 'no-match')
    return
  }

  // W01a/d 在上次关闭前已重新授权。W01b 只恢复了 Chrome 权限，
  // 已确认的撤销不允许被当成“可继续使用”的旧许可。
  assert.notEqual(name, 'W01c')
  assert.ok(await popup.evaluate(p => chrome.permissions.contains(p), betaOrigin))
  await inactive(app, alpha, true)
  await inactive(app, beta, online)
  assert.ok(await ui('query').isDisabled())
  await grant(alpha)
  await expectCount(alpha, 2)
  await grant(beta)
  await expectCount(beta, 0)
  await unchangedAlpha()
  assert.equal(await empty(oldWord, 'all'), 'no-match')
  if (name === 'W01b') {
    await clock(plan.queryAt + 60_000)
    site.show({ ...plan.pages.B1, p3: newWord })
    await source.bringToFront()
    await source.goto(plan.pages.B1.url)
    await expectCount(beta, 1)
    assert.deepEqual(site.opened.splice(0), [plan.pages.B1.url])
    assert.deepEqual(await urls(newWord), [plan.pages.B1.url])
  }
  await click('settings')
  if (name === 'W01b') await worker.evaluate(() => globalThis.labReplayRemoval())
  await click('rebuild')
  await app.getByText('索引已重建。').waitFor()
  await click('recall')
  await expectCount(beta, name === 'W01b' ? 1 : 0)
  assert.equal(await empty(oldWord, 'all'), 'no-match')
  if (name === 'W01b') assert.deepEqual(await urls(newWord), [plan.pages.B1.url])
  await expectCount(alpha, 2)
  assert.deepEqual(await urls('工作记忆'), [plan.pages.C1.url])
  assert.deepEqual(site.opened, [])
}
