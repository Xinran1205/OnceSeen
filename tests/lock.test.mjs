import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const require = createRequire(new URL('../extension/package.json', import.meta.url))
const { buildSync } = require('esbuild')
const worker = buildSync({
  entryPoints: [fileURLToPath(new URL('../extension/src/background.ts', import.meta.url))],
  bundle: true, format: 'iife', write: false
}).outputFiles[0].text
const tick = () => new Promise(resolve => setImmediate(resolve))
const origin = 'chrome-extension://test/'
const host = 'alpha.test'
const article = { id:1, url:'https://alpha.test/articles/1' }
const opening = { id:2, url:origin+'opening.html', active:true, status:'complete' }

function event() {
  const listeners = new Set()
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    fire: value => listeners.forEach(fn => fn(value))
  }
}

// 只替换 Chrome 的异步边界。分别控制锁定通知、主动查询和新标签真正接入的时刻。
function fixture(boot) {
  const sent = [], navigated = []
  const grants = {[host]:'sample'}
  const chrome = {
    idle:{ queryState:async () => 'active', onStateChanged:event() },
    storage:{
      local:{
        async setAccessLevel() {},
        get:async keys => boot && !keys.includes('identity') ? boot.promise : {identity:'demo',grants}
      },
      session:{ get:async () => ({confirmedGrants:grants}) }
    },
    tabs:{
      onUpdated:event(), onRemoved:event(), query:async () => [article],
      create:async () => opening, get:async () => opening,
      update:async (tab,{url}) => navigated.push([tab,url])
    },
    scripting:{ getRegisteredContentScripts:async () => [{id:'observe-alpha'}] },
    permissions:{ contains:async () => true, onRemoved:event() },
    runtime:{
      id:'test', getURL:path => origin+path, onMessage:event(), onConnect:event(),
      connectNative() {
        const onMessage = event()
        return {
          onMessage, onDisconnect:event(), disconnect() {},
          postMessage({op}) {
            sent.push(op)
            queueMicrotask(() => onMessage.fire({
              ok:true, paired:true, revision:1, sites:[{host,enabled:true}]
            }))
          }
        }
      }
    }
  }
  runInNewContext(worker,{ chrome, crypto, performance, setTimeout, clearTimeout, setInterval() {} })
  async function view(popup = true) {
    const port = {
      name:'ui', onDisconnect:event(), onMessage:event(),
      sender:{ id:'test', tab:{id:popup ? 3 : opening.id}, documentId:'doc',
        url:origin+(popup ? 'popup.html' : 'recall.html') },
      postMessage(state) { this.last = structuredClone(state) },
      disconnect() { this.closed = true }
    }
    chrome.runtime.onConnect.fire(port)
    await tick()
    return port
  }
  function screen(state) {
    chrome.idle.queryState = async () => state
    chrome.idle.onStateChanged.fire(state)
  }
  return {chrome,screen,sent,navigated,view}
}

test('读取启动设置或当前标签期间锁屏，两次迟到均不能启动桥', async () => {
  const settings = Promise.withResolvers(), current = Promise.withResolvers()
  const f = fixture(settings)
  f.chrome.tabs.query = () => current.promise
  const popup = await f.view()
  f.screen('locked')
  current.resolve([article])
  settings.resolve({grants:{[host]:'sample'}})
  await tick()
  assert.deepEqual(f.sent,[])
  assert.ok(popup.closed && popup.last.screenLocked)
  f.screen('active')
  assert.equal((await f.view()).last.paired,true)
})

test('首次进入已锁定，不读取当前标签或连接本机', async () => {
  const f = fixture()
  let reads = 0
  f.chrome.idle.queryState = async () => 'locked'
  f.chrome.tabs.query = async () => { reads++; return [article] }
  const popup = await f.view()
  assert.equal(reads,0)
  assert.deepEqual(f.sent,[])
  assert.ok(popup.closed && popup.last.screenLocked)
  f.screen('active')
  assert.equal((await f.view()).last.paired,true)
})

for (const delayed of ['create','onConnect']) {
  test('完整页启动在 ' + delayed + ' 等待期间锁屏，解锁后须重新点击', async () => {
    const f = fixture()
    const created = Promise.withResolvers()
    if (delayed === 'create') f.chrome.tabs.create = () => created.promise
    const popup = await f.view()
    assert.equal(popup.last.paired,true)
    popup.onMessage.fire({type:'launch'})
    await tick()
    const opened = [[opening.id,origin+'recall.html']]
    const expected = delayed === 'create' ? [] : opened
    assert.deepEqual(f.navigated,expected)
    f.screen('locked')
    f.screen('active')
    created.resolve(opening)
    await tick()
    assert.deepEqual(f.navigated,expected)
    assert.equal((await f.view(false)).closed,true)
    assert.equal(f.sent.filter(op => op === 'bind').length,1)
    const fresh = await f.view()
    fresh.onMessage.fire({type:'launch'})
    await tick()
    assert.deepEqual(f.navigated,[...expected,...opened])
    assert.equal((await f.view(false)).last.paired,true)
  })
}

test('锁屏通知尚未到达，发出查询前发现锁屏或无法验证，旧页均失效', async () => {
  for (const check of [async () => 'locked', async () => { throw Error('unavailable') }]) {
    const f = fixture()
    const popup = await f.view()
    assert.equal(popup.last.paired,true)
    f.chrome.idle.queryState = check
    popup.onMessage.fire({type:'search',query:'记忆',period:'all'})
    await tick()
    assert.equal(f.sent.includes('search'),false)
    assert.ok(popup.closed && popup.last.screenLocked)
    f.screen('idle')
    assert.equal((await f.view()).last.paired,true)
    assert.equal(f.sent.includes('search'),false)
  }
})
