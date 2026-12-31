import assert from 'node:assert/strict'
import { routeArticles } from './scenarios.mjs'

const alpha = 'alpha.test'
const beta = 'beta.test'
const oldWord = '灰鹭五八'
const newWord = '紫藤七三'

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
  assert.ok(['W01a', 'W01b', 'W01c'].includes(name))
  const worker = context.serviceWorkers()[0]
  const betaOrigin = { origins: ['https://beta.test/*'] }
  const station = (host, held) =>
    app.locator(`[data-testid="site-${host}"][data-enabled="false"][data-held="${held}"]`).waitFor()
  const urls = async word => (await search(word, 'all')).map(card => card.url)
  const unchangedAlpha = async () => {
    await expectCount(alpha, 2)
    assert.deepEqual(await urls('工作记忆'), [plan.pages.C1.url])
    assert.deepEqual(await urls('长期记忆'), [plan.pages.A1.url])
  }

  if (!resume) {
    // 只建立本站弹窗需要的前台标签，不新增甲站事件。三组各自证明旧词存在。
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

    if (name !== 'W01a') {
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
    assert.ok(await popup.evaluate(p => chrome.permissions.remove(p), betaOrigin))
    assert.equal(await popup.evaluate(p => chrome.permissions.contains(p), betaOrigin), false)
    if (name === 'W01b') {
      // 退出浏览器前，必须已持久记录失效代次，不能靠恢复时仍缺权限来猜。
      await popup.waitForFunction(async host => {
        const { removed, grants } = await chrome.storage.local.get(['removed', 'grants'])
        return !!removed?.[host] && !grants?.[host]
      }, beta)
      return
    }
    await station(beta, false)
    assert.equal(await ui('card').count(), 0)
    assert.equal(await empty(oldWord, 'all'), 'no-match')
    await unchangedAlpha()
    await grant(beta)
    await expectCount(beta, 0)
    assert.equal(await empty(oldWord, 'all'), 'no-match')
    return
  }

  // W01a 在上次关闭前已重新授权。W01b 只恢复了 Chrome 权限，
  // 已确认的撤销不允许被当成“可继续使用”的旧许可。
  assert.notEqual(name, 'W01c')
  assert.ok(await popup.evaluate(p => chrome.permissions.contains(p), betaOrigin))
  await station(alpha, true)
  await station(beta, name === 'W01a')
  assert.ok(await ui('query').isDisabled())
  await grant(alpha)
  await expectCount(alpha, 2)
  await grant(beta)
  await expectCount(beta, 0)
  await unchangedAlpha()
  assert.equal(await empty(oldWord, 'all'), 'no-match')
  if (name === 'W01b') {
    clock(plan.queryAt + 60_000)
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
