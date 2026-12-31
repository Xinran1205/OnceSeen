// 隔离页面使用真实 DOM 与生命周期，只替换后台消息。配对和 documentId 另由 MV3 联调验证。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { renderArticle, scenario } from './scenarios.mjs'

const require = createRequire(new URL('../extension/package.json', import.meta.url))
const { chromium } = require('playwright')
const { buildSync } = require('esbuild')
const { A1, B1 } = scenario('Q01').pages
const original = renderArticle(A1)
let browser, script

before(async () => {
  script = buildSync({
    entryPoints: [fileURLToPath(new URL('../extension/src/content.ts', import.meta.url))],
    bundle: true, write: false, define: { chrome: 'window.testChrome' }
  }).outputFiles[0].text
  browser = await chromium.launch({ channel: 'chromium', headless: true })
})
after(async () => browser?.close())

async function fixture(t, mode = 'manual') {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  t.after(() => context.close())
  let html = original
  await context.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    : route.abort())
  const page = await context.newPage()
  // 共用一个初始化脚本，以保证消息适配器先于内容脚本加载。
  const init = function (mode) {
    let listener
    window.sent = []
    window.request = (message, sender = { id: 'test' }) => new Promise(resolve => {
      if (listener?.(message, sender, resolve) !== true) resolve(null)
    })
    window.testChrome = {
      extension: { inIncognitoContext: mode === 'private' },
      runtime: {
        id: 'test',
        onMessage: { addListener: fn => { listener = fn } },
        async sendMessage(message) {
          window.sent.push([document.readyState, message])
          if (mode !== 'manual') window.pending = window.request({ type: 'observe' })
          if (mode === 'reset') await window.request({ type: 'reset' })
        }
      }
    }
  }
  await page.addInitScript({ content: '(' + init + ')(' + JSON.stringify(mode) + ');\n' + script })
  async function load(content = original, url = A1.url) {
    html = content
    await page.goto(url)
  }
  const request = (type, index) => page.evaluate(msg => window.request(msg), { type, index })
  return { page, load, request }
}

test('新导航仅报告一次，允许后观察，定位第二段并能移除标记', async t => {
  const { page, load, request } = await fixture(t, 'observe')
  await load()
  assert.deepEqual(await page.evaluate(() => window.sent), [['loading', { type: 'arrival' }]])
  assert.deepEqual(await page.evaluate(() => window.pending), {
    title: A1.title, paragraphs: [A1.p1, A1.p2]
  })
  assert.equal(await request('observe'), null)
  assert.equal(await request('locate', 1), true)
  const hit = page.locator('[data-onceseen-hit]')
  assert.deepEqual(await hit.allTextContents(), [A1.p2])
  assert.equal(await request('locate', 0), false)
  await request('reset')
  assert.equal(await hit.count(), 0)
  assert.equal(await request('observe'), null)
})

test('隐身上下文不会通知后台或接受观察', async t => {
  const { page, load, request } = await fixture(t, 'private')
  await load()
  assert.deepEqual(await page.evaluate(() => window.sent), [])
  assert.equal(await request('observe'), null)
})

test('解析前重置后，旧页加载完成、切回前台均不再采集', async t => {
  const { page, load, request } = await fixture(t, 'reset')
  await load()
  assert.equal(await page.evaluate(() => window.pending), null)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  assert.equal(await request('observe'), null)
  assert.equal(await request('locate', 1), false)
  assert.equal(await page.evaluate(() => window.sent.length), 1)
})

test('不报告未授权地址，拒绝未知、登录、编辑、隐藏或嵌入模板', async t => {
  const { page, load, request } = await fixture(t)
  for (const url of [
    A1.url + '?secret=1', A1.url + '#edit', 'https://alpha.test/account/1',
    'https://alpha.test:9443/articles/17', 'https://news.alpha.test/articles/17'
  ]) {
    await load(original, url)
    assert.deepEqual(await page.evaluate(() => window.sent), [])
  }
  for (const variant of [
    original.replace('public', 'private'),
    original.replace('<body>', '<body class="logged-in">'),
    original.replace('</body>', '<form><input type="password"></form></body>'),
    original.replace('<p>', '<p hidden>'),
    original.replace('<p>', '<p contenteditable>'),
    original.replace('<p>', '<p><span hidden>excluded</span>'),
    original.replace('</head>', '<style>p{opacity:0}</style></head>'),
    original.replace('</article>', '<iframe></iframe></article>')
  ]) {
    await load(variant)
    assert.equal(await request('observe'), null)
  }
})

test('子框架即使加载合格模板也不能上报，前台失焦后不补报', async t => {
  const { page, load, request } = await fixture(t)
  await load()
  const child = page.waitForEvent('framenavigated', frame => frame.url() === B1.url)
  await page.evaluate(url => {
    const iframe = document.createElement('iframe')
    iframe.src = url
    document.body.append(iframe)
  }, B1.url)
  const frame = await child
  await frame.waitForLoadState()
  assert.deepEqual(await frame.evaluate(() => window.sent), [])
  await load()
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  assert.equal(await request('observe'), null)
})

test('拒绝其他发送者、已换文档、改稿、DOM 替换和重复段落', async t => {
  const { page, load, request } = await fixture(t)
  await load()
  assert.equal(await page.evaluate(() => window.request({ type: 'observe' }, { id: 'other' })), null)
  assert.equal(await page.evaluate(() => window.request({ type: 'observe' }, { id: 'test', tab: {} })), null)
  assert.equal(await request('locate', 1), false)
  for (const mutate of [
    () => { document.querySelector('h1').textContent = 'new title' },
    () => { const p = document.querySelector('p'); p.replaceWith(p.cloneNode(true)) },
    () => history.replaceState(null, '', '/articles/18'),
    () => window.dispatchEvent(new Event('pagehide'))
  ]) {
    await load()
    assert.ok(await request('observe'))
    await page.evaluate(mutate)
    assert.equal(await request('locate', 1), false)
    assert.equal(await page.locator('[data-onceseen-hit]').count(), 0)
  }
  await load(renderArticle({ ...A1, p3: A1.p2 }))
  assert.ok(await request('observe'))
  assert.equal(await request('locate', 1), false)
})

test('按 Unicode 码点核实标题、段落和总长，超限拒绝，不能截断', async t => {
  const { load, request } = await fixture(t)
  const title = '𠮷'.repeat(200)
  const p = '𠮷'.repeat(2000)
  const article = (n, text) => renderArticle({ url: B1.url, title, p1: text })
    .replace('</article>', '<p>p</p>'.repeat(n - 1) + '</article>')
  await load(article(100, p), B1.url)
  const result = await request('observe')
  assert.equal(result.paragraphs[0], p)
  assert.equal(result.paragraphs.length, 100)
  for (const variant of [
    article(101, p), article(1, p + 'a'), article(1, ''),
    article(1, p).replace('<h1>', '<h1>x'),
    article(21, p).replaceAll('<p>p</p>', '<p>' + p + '</p>')
  ]) {
    await load(variant, B1.url)
    assert.equal(await request('observe'), null)
  }
})
