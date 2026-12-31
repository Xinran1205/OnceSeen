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
const other = 'beta.test'
const article = { id:1, url:'https://alpha.test/articles/1', active:true, windowId:3 }
const opening = { id:2, url:origin+'opening.html', active:true, status:'complete' }
const search = {type:'search',query:'记忆',period:'all'}

function event() {
  const listeners = new Set()
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    fire: (...args) => listeners.forEach(fn => fn(...args))
  }
}

// 只替换 Chrome 的异步边界。分别控制锁定通知、主动查询和新标签真正接入的时刻。
function fixture({boot,holdOther = false} = {}) {
  const sent = [], navigated = [], content = [], frames = []
  const grants = {[host]:'sample',[other]:'another'}
  const session = {confirmedGrants:{...grants}}
  if (holdOther) delete session.confirmedGrants[other]
  const scripts = Object.keys(session.confirmedGrants).map(h => ({id:'observe-' + h.split('.')[0]}))
  const chrome = {
    idle:{ queryState:async () => 'active', onStateChanged:event() },
    storage:{
      local:{
        async setAccessLevel() {},
        async set() {},
        get:async keys => boot && !keys.includes('identity') ? boot.promise : {identity:'demo',grants}
      },
      session:{
        get:async () => structuredClone(session),
        set:async data => Object.assign(session,structuredClone(data))
      }
    },
    tabs:{
      onUpdated:event(), onRemoved:event(), query:async () => [article],
      create:async () => opening, get:async tab => tab === article.id ? article : opening,
      async sendMessage(tab,{type}) {
        content.push(type)
        if (type === 'observe') return {title:'合成文章',paragraphs:['长期记忆']}
      },
      update:async (tab,{url}) => navigated.push([tab,url])
    },
    windows:{get:async () => ({focused:true})},
    scripting:{
      getRegisteredContentScripts:async () => [...scripts],
      registerContentScripts:async additions => scripts.push(...additions),
      unregisterContentScripts:async ({ids}) => {
        for (const id of ids) {
          const index = scripts.findIndex(s => s.id === id)
          assert.notEqual(index,-1)
          scripts.splice(index,1)
        }
      }
    },
    permissions:{ contains:async () => true, onRemoved:event() },
    runtime:{
      id:'test', getURL:path => origin+path, onMessage:event(), onConnect:event(),
      connectNative() {
        const onMessage = event()
        return {
          onMessage, onDisconnect:event(), disconnect() {},
          postMessage({op,proof,removed,title,url,paragraphs}) {
            sent.push(op)
            frames.push({op,proves:proof?.[host] === grants[host],removes:removed?.[host] === grants[host],
              carriesPage:title !== undefined || url !== undefined || paragraphs !== undefined})
            const reply = {ok:true,paired:true,revision:1,sites:[host,other].map(host => ({
              host,enabled:proof?.[host] === grants[host]
            }))}
            if (reply.sites[0].enabled) reply.sites[0].count = sent.filter(op => op === 'observe').length
            if (op === 'search') {
              reply.result = {cards:[{key:'selected',url:article.url}]}
              reply.ttlMs = 60_000
            }
            if (op === 'open') reply.url = article.url
            queueMicrotask(() => onMessage.fire(reply))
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
  function arrive() {
    chrome.runtime.onMessage.fire({type:'arrival'},{
      id:'test',tab:article,url:article.url,frameId:0,documentId:crypto.randomUUID(),documentLifecycle:'active'
    },() => {})
  }
  // 前台核实只检查甲站。等待乙站意味着原生调用已进入两站核权阶段。
  // 不发 onStateChanged，放行时只有主动查询才能发现锁定。
  function holdPermission(site) {
    const gate = Promise.withResolvers()
    let reached = false
    chrome.permissions.contains = async ({origins}) => {
      if (!origins.includes('https://' + site + '/*')) return true
      reached = true
      return gate.promise
    }
    return async () => {
      await tick()
      assert.ok(reached,'没有到达预期的站点核权阶段')
      chrome.idle.queryState = async () => 'locked'
      gate.resolve(true)
      await tick()
    }
  }
  return {chrome,screen,sent,navigated,view,arrive,content,holdPermission,frames}
}

test('读取启动设置或当前标签期间锁屏，两次迟到均不能启动桥', async () => {
  const settings = Promise.withResolvers(), current = Promise.withResolvers()
  const f = fixture({boot:settings})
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

test('原生查询等待核权时锁屏，不发送问题，重新进入后只执行新查询', async t => {
  const f = fixture()
  t.after(() => f.screen('locked'))
  const popup = await f.view()
  popup.onMessage.fire(search)
  await tick()
  assert.equal(popup.last.result.cards[0].url,article.url)
  const finish = f.holdPermission(other)
  popup.onMessage.fire(search)
  await finish()
  const searches = () => f.sent.filter(op => op === 'search').length
  assert.equal(searches(),1)
  assert.ok(popup.closed && popup.last.screenLocked && !popup.last.result)
  f.screen('active')
  const fresh = await f.view()
  assert.equal(searches(),1)
  fresh.onMessage.fire(search)
  await tick()
  assert.equal(searches(),2)
  assert.equal(fresh.last.result.cards[0].url,article.url)
})

test('已取得打开许可，空白页等待站点核权时锁屏，不导航到原站', async t => {
  const f = fixture()
  t.after(() => f.screen('locked'))
  const popup = await f.view()
  popup.onMessage.fire(search)
  await tick()
  const [card] = popup.last.result.cards
  assert.equal(card.url,article.url)
  let finish
  f.chrome.tabs.create = async () => {
    finish = f.holdPermission(host)
    return opening
  }
  popup.onMessage.fire({type:'open',key:card.key})
  await tick()
  assert.equal(f.sent.filter(op => op === 'open').length,1)
  assert.ok(finish,'未进入空白页')
  await finish()
  assert.deepEqual(f.navigated,[])
  assert.ok(popup.closed && popup.last.screenLocked && !popup.last.result)
  f.screen('active')
  assert.equal((await f.view()).last.paired,true)
  assert.deepEqual(f.navigated,[])
})

for (const [site,stage,reads] of [[host,'前台取文',1],[other,'原生写入',2]]) {
  test(stage + '等待核权时锁屏，不再取文或提交，解锁后仅记录新导航', async () => {
    const f = fixture()
    const popup = await f.view()
    const observed = actions => actions.filter(op => op === 'observe').length
    f.arrive()
    await tick()
    assert.equal(observed(f.sent),1)
    const finish = f.holdPermission(site)
    f.arrive()
    await finish()
    assert.equal(observed(f.content),reads)
    assert.equal(observed(f.sent),1)
    assert.ok(popup.closed && popup.last.screenLocked)
    f.screen('active')
    assert.equal((await f.view()).last.paired,true)
    assert.equal(observed(f.sent),1)
    f.arrive()
    await tick()
    assert.equal(observed(f.sent),2)
  })
}

test('恢复旧许可写入会话时锁屏，迟到的写入不得让重连跳过再次确认', async () => {
  const f = fixture({holdOther:true})
  async function launch() {
    const popup = await f.view()
    popup.onMessage.fire({type:'launch'})
    await tick()
    const app = await f.view(false)
    assert.equal(app.last.sites.find(s => s.host === host).enabled,true)
    const site = app.last.sites.find(s => s.host === other)
    assert.ok(site.held && !site.enabled)
    return app
  }
  const app = await launch()
  const storage = f.chrome.storage.session
  const save = storage.set
  const gate = Promise.withResolvers()
  let writing = false
  storage.set = async data => {
    if (data.confirmedGrants[other]) {
      writing = true
      await gate.promise
    }
    await save(data)
  }
  const confirm = {type:'grant',host:other}
  app.onMessage.fire(confirm)
  await tick()
  assert.ok(writing,'未到达许可写入阶段')
  f.chrome.idle.queryState = async () => 'locked'
  gate.resolve()
  await tick()
  assert.ok(app.closed && app.last.screenLocked)
  assert.equal(f.sent.includes('grant'),false)
  assert.deepEqual((await storage.get()).confirmedGrants,{[host]:'sample'})
  f.screen('active')
  const fresh = await launch()
  fresh.onMessage.fire(confirm)
  await tick()
  assert.equal(fresh.last.sites.find(s => s.host === other).enabled,true)
  assert.equal(f.sent.filter(op => op === 'grant').length,1)
  assert.deepEqual((await storage.get()).confirmedGrants,{[host]:'sample',[other]:'another'})
})

for (const notified of [false,true]) {
  test('交文后原生发包前' + (notified ? '收到撤权通知' : '核权发现撤销') + '，只同步清理，不再发送正文', async t => {
    const f = fixture()
    t.after(() => f.screen('locked'))
    const popup = await f.view()
    f.arrive()
    await tick()
    assert.equal(popup.last.visit,'saved')
    assert.equal(popup.last.sites.find(site => site.host === host).count,1)
    assert.deepEqual(f.frames.filter(frame => frame.carriesPage),[
      {op:'observe',proves:true,removes:false,carriesPage:true}
    ])
    popup.onMessage.fire(search)
    await tick()
    assert.equal(popup.last.result.cards[0].url,article.url)
    const start = f.frames.length

    // Allow the final foreground check after the content script responds.
    // Hold the bridge's subsequent permission check with the text in memory.
    const gate = Promise.withResolvers()
    let checkedPage = false, checkingBridge = false
    const origins = ['https://' + host + '/*']
    f.chrome.permissions.contains = async request => {
      if (!request.origins.includes(origins[0])) return true
      if (f.content.filter(type => type === 'observe').length < 2) return true
      if (!checkedPage) {
        checkedPage = true
        return true
      }
      checkingBridge = true
      return gate.promise
    }
    f.arrive()
    await tick()
    assert.ok(checkingBridge,'尚未到达第二次取文后的原生核权')
    if (notified) {
      f.chrome.permissions.onRemoved.fire({origins})
      await tick()
      assert.equal(popup.last.result,undefined)
      assert.ok(!popup.last.sites.some(site => site.host === host &&
        (site.enabled || site.capture === 'ready' || site.count !== undefined)),
        '等待清理回信时不能显示本站仍已就绪或泄露旧记录数')
    }
    gate.resolve(notified) // A delayed previous "yes" cannot override a removal.
    await tick()
    const after = f.frames.slice(start)
    assert.equal(after.some(frame => frame.carriesPage),false)
    assert.ok(after.some(frame => frame.op === 'status' && frame.removes && !frame.proves))
    assert.equal(popup.last.result,undefined)
    assert.equal(popup.last.visit,undefined)
    assert.ok(!popup.last.sites.some(site => site.host === host && site.enabled))
    assert.equal((await f.chrome.storage.session.get()).confirmedGrants[host],undefined)
  })
}

test('忘记本站期间所有入口立即藏起旧记录，Chrome 移除权限完成前拒绝再次授权', async t => {
  const f = fixture()
  t.after(() => f.screen('locked'))
  const popup = await f.view()
  popup.onMessage.fire({type:'launch'})
  await tick()
  const app = await f.view(false)
  popup.onMessage.fire(search)
  await tick()
  assert.equal(popup.last.result.cards[0].url,article.url)
  const gate = Promise.withResolvers()
  let removing = false
  f.chrome.permissions.remove = async () => {
    removing = true
    return gate.promise
  }
  app.onMessage.fire({type:'revoke',host})
  await tick()
  assert.ok(removing)
  assert.equal(popup.last.result,undefined)
  for (const view of [app,popup]) {
    const site = view.last.sites.find(s => s.host === host)
    assert.ok(!site.enabled && site.removing && site.count === undefined)
  }
  popup.onMessage.fire({type:'grant',host})
  await tick()
  assert.ok(!f.sent.includes('grant'))
  f.chrome.permissions.contains = async ({origins}) => !origins.includes('https://' + host + '/*')
  f.chrome.permissions.onRemoved.fire({origins:['https://' + host + '/*']})
  gate.resolve(true)
  await tick()
  assert.match(app.last.notice,/清除/)
  for (const view of [app,popup]) {
    const site = view.last.sites.find(s => s.host === host)
    assert.ok(!site.enabled && !site.removing && !site.held)
  }
})

for (const rejected of [false,true]) {
  test('注册' + (rejected ? '失败' : '成功') + '时权限已消失，即使撤权通知尚未到达也不提示成功', async () => {
    const f = fixture({holdOther:true})
    const popup = await f.view()
    popup.onMessage.fire({type:'launch'})
    await tick()
    const app = await f.view(false)
    const api = f.chrome.scripting
    const register = api.registerContentScripts
    api.registerContentScripts = async additions => {
      f.chrome.permissions.contains = async ({origins}) => !origins.includes('https://beta.test/*')
      if (rejected) throw Error('registration refused')
      await register(additions)
    }
    app.onMessage.fire({type:'grant',host:other})
    await tick()
    assert.ok(f.sent.includes('grant'))
    assert.equal(app.last.busy,false)
    assert.equal(app.last.notice,undefined)
    const beta = app.last.sites.find(s => s.host === other)
    assert.ok(!beta.enabled && !beta.held)
    assert.deepEqual((await api.getRegisteredContentScripts()).map(s => s.id),['observe-alpha'])
    assert.deepEqual((await f.chrome.storage.session.get()).confirmedGrants,{[host]:'sample'})
  })
}
