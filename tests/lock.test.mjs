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
function fixture({boot,holdOther = false,respond,clock = performance} = {}) {
  const sent = [], navigated = [], content = [], frames = []
  let disconnect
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
        const onMessage = event(), onDisconnect = event()
        disconnect = () => onDisconnect.fire()
        return {
          onMessage, onDisconnect, disconnect() {},
          postMessage(message) {
            const {op,proof,removed,title,url,paragraphs} = message
            if (op === 'grant') grants[message.host] = message.epoch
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
            const send = () => onMessage.fire(reply)
            queueMicrotask(() => respond ? respond(message,reply,send) : send())
          }
        }
      }
    }
  }
  runInNewContext(worker,{ chrome, crypto, performance:clock, setTimeout, clearTimeout, setInterval() {} })
  async function view(popup = true) {
    const port = {
      name:'ui', onDisconnect:event(), onMessage:event(),
      sender:{ id:'test', tab:{id:popup ? 3 : opening.id}, documentId:'doc',
        url:origin+(popup ? 'popup.html' : 'recall.html') },
      posts:[],
      postMessage(state) { this.posts.push(this.last = structuredClone(state)) },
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
  function arrive(page = article) {
    chrome.runtime.onMessage.fire({type:'arrival'},{
      id:'test',tab:page,url:page.url,frameId:0,documentId:crypto.randomUUID(),documentLifecycle:'active'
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
  return {chrome,screen,sent,navigated,view,arrive,content,holdPermission,frames,disconnect:() => disconnect()}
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

async function clickOldVersion(t, hold) {
  t.mock.timers.enable({apis:['setTimeout']})
  let now = 0, revision = 1, deliver
  const old = {at:1,title:'旧版',quote:'长期记忆'}
  const f = fixture({
    clock:{now:() => now},
    respond({op,query},reply,send) {
      if (op === 'status') reply.revision = revision
      if (op === 'search') reply.result = {
        page:1,cursor:'first',hasMore:true,query,period:search.period,
        cards:[{...reply.result.cards[0],at:2,title:'新版',quote:'工作记忆',alternates:[{key:'old',...old}]}]
      }
      if (op === 'page') reply.result = {
        page:2,cursor:'second',hasMore:false,query:search.query,period:search.period,
        cards:[{key:'fourth',url:'https://alpha.test/articles/4',quote:'第四个来源'}]
      }
      if (op === 'verify') Object.assign(reply,{landing:'located',index:0})
      if (op === hold) deliver = send
      else send()
    }
  })
  const popup = await f.view()
  popup.onMessage.fire({type:'launch'})
  await tick()
  const full = await f.view(false)
  f.chrome.tabs.query = async () => [{...article,id:3,url:'https://beta.test/articles/42'}]
  const beta = await f.view()
  assert.equal(beta.last.current,other)
  full.onMessage.fire(search)
  await tick()
  const tab = {...opening,id:4}
  f.chrome.tabs.create = async () => hold === 'blank'
    ? new Promise(resolve => { deliver = () => resolve(tab) }) : tab
  f.chrome.tabs.get = async () => tab
  f.chrome.tabs.sendMessage = async (_,{type}) => {
    f.content.push(type)
    return type === 'observe' ? {title:old.title,paragraphs:[old.quote]} : type === 'locate'
  }
  full.onMessage.fire({type:'open',key:'old'})
  await tick()
  if (f.navigated.at(-1)[1] === article.url) {
    f.chrome.tabs.onUpdated.fire(tab.id,{status:'loading',url:article.url})
  }
  return {
    f,full,popup,beta,old,tab,
    async arrive() {
      assert.deepEqual(f.navigated.at(-1),[tab.id,article.url])
      Object.assign(tab,article,{id:4})
      f.arrive(tab)
      await tick()
    },
    advance(ms) { now += ms; t.mock.timers.tick(ms) },
    async resume(clear = false) {
      assert.ok(deliver)
      if (clear) revision++
      deliver()
      await tick()
    }
  }
}

test('点旧版后翻页，落点仍归属点击时的版本，仅原入口显示摘句，原截止时间各入口同步撤下', async t => {
  const {f,full,popup,beta,old,arrive,advance} = await clickOldVersion(t)
  full.onMessage.fire({type:'page',cursor:'first',direction:'next'})
  await tick()
  assert.equal(full.last.result.cards[0].quote,'第四个来源')
  await arrive()
  assert.ok(f.sent.includes('verify'))
  assert.ok(f.content.includes('locate'))
  assert.equal(full.last.result.page,2)
  assert.equal(full.last.landing,'located')
  assert.deepEqual(full.last.landingTarget,{url:article.url,...old,version:2})
  assert.equal(popup.last.landing,'located')
  assert.ok(!popup.posts.some(p => p.landingTarget))
  assert.ok(!beta.posts.some(p => p.landing || p.landingTarget))
  advance(60_000)
  for (const view of [full,popup]) {
    assert.equal(view.last.landing,undefined)
    assert.equal(view.last.landingTarget,undefined)
  }
})

for (const step of ['open','blank','verify']) {
  test(step + ' 回信前维护入口清理，禁止后续导航、定位与回填', async t => {
    const {f,full,popup,arrive,resume} = await clickOldVersion(t,step)
    if (step === 'verify') await arrive()
    await resume(true)
    if (step !== 'verify') assert.deepEqual(f.navigated,[[opening.id,origin+'recall.html']])
    assert.ok(!f.content.includes('locate'))
    for (const view of [full,popup]) assert.ok(!view.posts.some(p => p.landing || p.landingTarget))
    assert.equal(full.last.result,undefined)
  })
}

for (const action of ['清空','核实超时']) {
  test('原站仍在加载时' + action + '，迟到的回源页不得入库，主动重开仍可记录', async t => {
    const {f,full,tab,arrive,advance} = await clickOldVersion(t)
    if (action === '清空') {
      full.onMessage.fire({type:'forget'})
      await tick()
      assert.ok(f.sent.includes('forget'))
      assert.equal(full.last.result,undefined)
    } else {
      advance(14_001)
      assert.equal(full.last.landing,'unknown')
    }
    await arrive()
    assert.ok(!f.sent.some(op => op === 'observe' || op === 'verify'))
    assert.ok(!f.content.includes('observe'))
    f.chrome.tabs.onUpdated.fire(tab.id,{status:'complete'})
    f.chrome.tabs.onUpdated.fire(tab.id,{status:'loading',url:article.url})
    await arrive()
    assert.equal(f.sent.filter(op => op === 'observe').length,1)
  })
}

for (const cmd of [{type:'dismiss'},{...search,query:'图二'}]) {
  test('核实途中 ' + cmd.type + ' 后不回填上个查询的落点', async t => {
    const {full,popup,arrive,resume} = await clickOldVersion(t,'verify')
    await arrive()
    full.onMessage.fire(cmd)
    await tick()
    await resume()
    for (const view of [full,popup]) assert.ok(!view.posts.some(p => p.landing || p.landingTarget))
  })
}

test('首次查询仍在桥上就改词重查，旧结果不回到页面，新问题只查一次', async t => {
  let deliver
  const f = fixture({
    respond({op,query},reply,send) {
      if (op !== 'search') return send()
      reply.result.query = query
      if (query === search.query) deliver = send
      else send()
    }
  })
  t.after(() => f.screen('locked'))
  const popup = await f.view()
  popup.onMessage.fire(search)
  await tick()
  assert.ok(deliver)
  popup.onMessage.fire({type:'dismiss'})
  popup.onMessage.fire({...search,query:'图二'})
  deliver()
  await tick()
  assert.ok(!popup.posts.some(p => p.result?.query === search.query))
  assert.equal(popup.last.result.query,'图二')
  assert.equal(f.sent.filter(op => op === 'search').length,2)
})

// 回信在桥上已经生成。每项独立启动后台，核对回信后交给界面的每一帧，
// 以免旧内容先短暂出现，再被新结果或清理回执覆盖。
for (const cmd of [
  {type:'page',cursor:'first',direction:'next'},
  {type:'context',key:'selected'},
  {type:'history',key:'selected'},
]) {
  for (const action of ['正常','改词','换站与时段','清空','维护清理','撤权重授','撤权通知迟到','到期','锁屏','断桥','离页']) {
    test(cmd.type + ' 等待期间' + action + '，只允许当前查询的证据', async t => {
      let deliver, now = 0, revision = 1
      const f = fixture({
        clock:{now:() => now},
        respond({op,query,period,restrictTo},reply,send) {
          if (op === 'status') reply.revision = revision
          if (op === 'search') {
            const fresh = restrictTo === other
            reply.result = {
              query,period,restrictTo,page:1,cursor:fresh ? 'fresh' : 'first',hasMore:!fresh,
              cards:[fresh ? {key:'new',url:'https://beta.test/articles/42',quote:'乙站原段'} :
                {...reply.result.cards[0],quote:'甲站原段'}]
            }
          }
          if (op !== cmd.type) return send()
          if (op === 'page') reply.result = {
            query:search.query,period:search.period,page:2,cursor:'second',hasMore:false,
            cards:[{key:'fourth',url:'https://alpha.test/articles/4',quote:'第四个来源'}]
          }
          if (op === 'context') reply.context = [{index:0,text:'历史原段',hit:true}]
          if (op === 'history') reply.history = [{at:1,title:'相邻改稿',relation:'later'}]
          deliver = send
        }
      })
      t.after(() => f.screen('locked'))
      const popup = await f.view()
      popup.onMessage.fire({type:'launch'})
      await tick()
      const full = await f.view(false)
      const target = action === '换站与时段' ? full : popup
      const change = {...search,query:'工作记忆',restrictTo:other,period:'week'}
      target.onMessage.fire(search)
      await tick()
      assert.equal(target.last.result.cards[0].quote,'甲站原段')
      assert.equal(target.last.result.hasMore,true)
      target.onMessage.fire(cmd)
      await tick()
      assert.ok(deliver,'请求未到达桥')
      if (action === '正常') {
        deliver()
        await tick()
        const card = target.last.result.cards[0]
        if (cmd.type === 'page') assert.equal(card.quote,'第四个来源')
        if (cmd.type === 'context') assert.equal(card.context[0].text,'历史原段')
        if (cmd.type === 'history') assert.equal(card.history[0].title,'相邻改稿')
        assert.deepEqual(f.navigated,[[opening.id,origin+'recall.html']])
        return
      }

      if (action === '改词') target.onMessage.fire({type:'dismiss'})
      if (action === '换站与时段') target.onMessage.fire(change)
      if (action === '清空') full.onMessage.fire({type:'forget'})
      if (action === '维护清理') revision++
      if (action === '撤权重授') f.chrome.permissions.onRemoved.fire({origins:['https://alpha.test/*']})
      if (action === '撤权通知迟到') {
        f.chrome.permissions.contains = async ({origins}) => !origins.includes('https://alpha.test/*')
      }
      if (action === '到期') now = 60_001
      if (action === '锁屏') f.screen('locked')
      if (action === '断桥') f.disconnect()
      if (action === '离页') target.onDisconnect.fire()
      await tick()
      if (!['离页','到期','撤权通知迟到','维护清理'].includes(action)) assert.equal(target.last.result,undefined)
      const start = target.posts.length
      deliver()
      await tick()
      if (action === '撤权重授') {
        assert.ok(f.frames.some(frame => frame.removes && !frame.proves))
        full.onMessage.fire({type:'grant',host})
        await tick()
        assert.ok(popup.last.sites.some(site => site.host === host && site.enabled))
      }
      if (action === '撤权通知迟到') {
        assert.ok(f.frames.some(frame => frame.removes && !frame.proves))
        assert.ok(!target.last.sites.some(site => site.enabled || site.count !== undefined))
      }
      if (action === '清空') assert.ok(f.sent.includes('forget'))
      if (action === '维护清理') {
        assert.ok(f.sent.slice(f.sent.indexOf(cmd.type) + 1).includes('status'))
        assert.equal(target.last.result,undefined)
        assert.equal(target.last.expired,true)
      }
      if (action === '到期') assert.ok(target.last.expired)
      if (action === '离页') assert.ok(f.sent.includes('release'))
      if (action === '换站与时段') {
        assert.equal(target.last.result.cards[0].quote,'乙站原段')
        assert.equal(target.last.result.period,'week')
      }
      for (const state of target.posts.slice(start)) {
        if (action === '换站与时段' && state.result) {
          assert.equal(state.result.cursor,'fresh')
          assert.equal(state.result.hasMore,false)
        } else assert.equal(state.result,undefined)
      }
      for (const key of ['selected','fourth']) {
        target.onMessage.fire({type:'open',key})
        await tick()
      }
      assert.equal(f.sent.includes('open'),false)
      assert.equal(f.sent.filter(op => op === 'search').length,action === '换站与时段' ? 2 : 1)
      assert.deepEqual(f.navigated,[[opening.id,origin+'recall.html']])
    })
  }
}
