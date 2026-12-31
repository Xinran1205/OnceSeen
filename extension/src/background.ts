import {findExcerpt, sites, type Capture, type Command, type State} from './client'
import {id, Native, origin, Refused} from './native'

type View = {
  port:chrome.runtime.Port; key:string; popup:boolean; tab?:number; state:State; bound:boolean
  outside?:boolean; expires?:number; timer?:ReturnType<typeof setTimeout>; turn:number
}
type Destination = {
  view:string; host:string; expires:number; target:NonNullable<State['landingTarget']>
}
type Pending = Destination & {key:string; url:string; tab:number; stamp:number; doc?:string; muted?:boolean}
const article = /^https:\/\/(alpha\.test|beta\.test)\/articles\/[0-9]{1,16}$/
const siteOf = (url?:string) => /^https:\/\/(alpha\.test|beta\.test)\//.exec(url || '')?.[1]
const views = new Set<View>()
const launched = new Map<number,number>()
const tracked = new Map<number,string>()
// A verification tab can outlive its ticket, even after a wipe. Until its
// first document arrives it must never fall back to ordinary collection.
const verificationTabs = new Map<number,string>()
const visits = new Map<number,State['visit']>()
const capture = new Map<string,{epoch:string; state:Capture}>()
const removing = new Set<string>()
let pending: Pending | undefined
let landing: Destination & {value:State['landing']} | undefined
let landingTimer:ReturnType<typeof setTimeout> | undefined
let status: Pick<State,'paused'|'sites'|'asOf'> = {paused:false,sites:[]}
let revision = -1
let stamp = 0
let locked = true
const delay = (ms:number) => new Promise(resolve => setTimeout(resolve,ms))

function discardResult(v:View) {
  clearTimeout(v.timer)
  v.timer = undefined
  v.expires = undefined
  v.state.result = undefined
}

function invalidate(notify = true) {
  stamp++
  pending = undefined
  clearTimeout(landingTimer)
  landing = undefined
  visits.clear()
  for (const [tab, documentId] of tracked) {
    void chrome.tabs.sendMessage(tab,{type:'reset'},{documentId}).catch(() => {})
  }
  tracked.clear()
  for (const v of views) {
    v.state.expired = !!(v.state.result || v.state.expired || v.state.reading)
    discardResult(v)
    v.state.landing = undefined
    v.state.landingTarget = undefined
    v.state.repair = false
    v.state.notice = undefined
    v.state.error = undefined
    v.state.visit = undefined
    if (notify) post(v)
  }
}

function disableSite(host:string) {
  capture.delete(host)
  status.sites = status.sites.map(s => s.host === host ? {host,enabled:false} : s)
  invalidate()
}

const link = new Native(() => {
  status = {paused:false,sites:[]}
  revision = -1
  capture.clear()
  launched.clear()
  invalidate(false)
  for (const v of views) {
    const end = !v.popup || locked || v.bound
    v.bound = false
    v.state = {popup:v.popup,connected:false,paired:false,paused:false,sites:[],screenLocked:locked}
    post(v)
    if (end) retire(v)
  }
}, checkScreen, host => {
  disableSite(host)
  runBackground(async () => {
    await sync()
    await scripts()
  })
})

// onStateChanged is asynchronous. Check again at the point of use, and never
// accept an earlier answer across a disconnect (including lock then unlock).
async function checkScreen(session:number) {
  link.requireSession(session)
  let state
  try { state = await chrome.idle.queryState(60) }
  catch { /* Without an answer, the current session must end. */ }
  link.requireSession(session)
  locked = state !== 'active' && state !== 'idle'
  if (locked) {
    link.close()
    throw new Refused()
  }
}

// A delayed failure in the previous session must not close a fresh bridge.
function runBackground(task:()=>Promise<void>) {
  const session = link.session
  void task().catch(() => {
    if (session === link.session) link.close()
  })
}

function retire(v:View) {
  if (!views.delete(v)) return
  discardResult(v)
  v.state.pairCode = undefined
  if (v.bound && link.paired) void link.call('release',{view:v.key}).catch(() => {})
  v.port.disconnect()
}

function readiness(host:string):Capture {
  const registration = capture.get(host)
  return registration && registration.epoch === link.grants[host] ? registration.state : 'preparing'
}

function enabled(host:string, epoch:string) {
  return !!epoch && link.grants[host] === epoch && status.sites.some(s => s.enabled && s.host === host)
}

async function confirmSite(host:string, epoch:string, session:number) {
  if (!enabled(host,epoch)) return false
  const allowed = await link.permitted(host)
  await checkScreen(session)
  return allowed && enabled(host,epoch)
}

function post(v:View, update:Partial<State> = {}) {
  if (!views.has(v)) return
  const current = v.state.current
  const valid = link.port && link.paired && v.bound && !locked
  const answer = update.result ?? v.state.result
  const last = valid && landing && landing.expires > performance.now() &&
    link.grants[landing.host] && (!v.popup || landing.host === current)
    && (!answer?.restrictTo || landing.host === answer.restrictTo)
    && (answer?.period !== 'week' && answer?.period !== 'today' ||
        (landing.target.at >= answer.start! && landing.target.at < answer.end!)) ? landing : undefined
  v.state = {...v.state,...update, connected:!!link.port, paired:!!valid,
    paused:valid && status.paused || false,
    sites:valid ? status.sites.filter(s => !v.popup || s.host === current)
      .map(s => removing.has(s.host) ? {host:s.host,enabled:false,removing:true}
        : s.enabled ? {...s,capture:readiness(s.host)} : s) : [],
    visit:valid && v.tab && current && link.grants[current]
      ? v.outside ? 'outside' : visits.get(v.tab) : undefined,
    landing:last?.value, landingTarget:last?.view === v.key ? last.target : undefined,
    asOf:valid ? status.asOf : undefined,
  }
  if (!valid) discardResult(v)
  if (v.state.result && (v.expires ?? 0) <= performance.now()) {
    discardResult(v)
    v.state.expired = true
  }
  try { v.port.postMessage(v.state) } catch { retire(v) }
}

function clearLanding() {
  clearTimeout(landingTimer)
  if (!landing) return
  landing = undefined
  for (const v of views) post(v)
}

function notifyLanding(item:Pending, value: State['landing']) {
  if (pending !== item || stamp !== item.stamp) return
  pending = undefined
  if (item.muted || item.expires <= performance.now()) return
  landing = {host:item.host,value,expires:item.expires,target:item.target,view:item.view}
  landingTimer = setTimeout(clearLanding, Math.ceil(item.expires - performance.now()))
  for (const v of views) post(v)
}

async function sync() {
  const session = link.session
  const reply = await link.call('status')
  await checkScreen(session)
  if (reply.revision === undefined || !reply.sites || !link.paired) throw new Refused()
  if (reply.revision < revision) return
  const changed = reply.revision !== revision ||
    reply.sites.some(site => status.sites.some(old => old.host === site.host &&
      (old.enabled !== site.enabled || (old.count ?? 0) > (site.count ?? 0))))
  // A status response already in flight cannot reopen a revoked source.
  status = {sites:reply.sites.map(s => s.enabled && !link.grants[s.host]
        ? {host:s.host,enabled:false} : {...s,held:!!link.held[s.host]}), paused:!!reply.paused, asOf:reply.asOf}
  revision = reply.revision
  if (changed) invalidate()
  for (const v of views) post(v)
}

// Startup, a permission event and a settings action can converge on the
// same host. Re-read the registrations after the previous update settles.
let registrations = Promise.resolve()
function scripts(retry?:string) {
  const session = link.session
  const update = async () => {
    for (const host of sites) {
      link.requireSession(session)
      await prepare(host,session,retry === host)
    }
  }
  registrations = registrations.then(update, update)
  return registrations
}

// The native grant authorizes existing records. It cannot promise that Chrome
// will inject our script into the next document. Keep failures host-local.
async function prepare(host:string, session:number, retry:boolean) {
  const name = 'observe-' + host.split('.')[0]
  const epoch = link.grants[host]
  const publish = (state:Capture) => {
    if (capture.get(host)?.epoch === epoch && readiness(host) === state) return
    capture.set(host,{epoch,state})
    for (const v of views) {
      if (!v.popup || v.state.current === host) post(v,state === 'ready' ? {} : {notice:undefined})
    }
  }
  if (enabled(host,epoch) && readiness(host) === 'failed' && !retry) return
  if (!enabled(host,epoch)) capture.delete(host)
  else if (retry) publish('preparing')
  try {
    const registered = await chrome.scripting.getRegisteredContentScripts({ids:[name]})
    link.requireSession(session)
    const found = registered.some(s => s.id === name)
    if (!await confirmSite(host,epoch,session)) {
      if (found) await chrome.scripting.unregisterContentScripts({ids:[name]})
      return
    }
    if (!found) {
      publish('preparing')
      await chrome.scripting.registerContentScripts([{
        id:name, matches:['https://' + host + '/articles/*'], js:['content.js'],
        allFrames:false, runAt:'document_start', persistAcrossSessions:true,
      }])
      if (!await confirmSite(host,epoch,session)) {
        await chrome.scripting.unregisterContentScripts({ids:[name]})
        return
      }
    }
    publish('ready')
  } catch {
    link.requireSession(session)
    if (await confirmSite(host,epoch,session)) publish('failed')
  }
}

async function bind(v:View) {
  if (!views.has(v) || v.bound || !link.paired) return
  const session = link.session
  await link.call('bind',{view:v.key,scope:v.popup ? v.state.current || '' : '*'})
  await checkScreen(session)
  if (!views.has(v)) {
    await link.call('release',{view:v.key})
    return
  }
  v.bound = true
  post(v)
}

async function start(v:View) {
  const session = link.session
  await checkScreen(session)
  if (!views.has(v)) throw new Refused()
  if (v.popup && !v.bound) {
    const [current] = await chrome.tabs.query({active:true,lastFocusedWindow:true})
    link.requireSession(session)
    v.tab = current?.id
    v.state.current = siteOf(current?.url)
    v.outside = !article.test(current?.url || '')
  }
  if (!views.has(v)) return
  await link.connect()
  link.requireSession(session)
  if (link.paired) {
    await sync()
    await bind(v)
    await scripts()
  }
  post(v)
}

// Open an empty tab first so the first target navigation can be bound to its actual tab ID.
async function blankTab() {
  const path = chrome.runtime.getURL('opening.html')
  const tab = await chrome.tabs.create({url:path,active:true})
  if (!tab.id) throw new Refused()
  for (let i=0;i<80;i++) {
    const now = await chrome.tabs.get(tab.id)
    if (now.status === 'complete' && now.active && now.url === path) return tab.id
    await delay(25)
  }
  throw new Refused()
}

function selection(v:View,key:string) {
  const {source,selected} = findExcerpt(v.state.result,key)
  if (!source || !selected || !v.expires || v.expires <= performance.now()) throw new Refused()
  return {source,selected,expires:v.expires}
}

async function open(v:View,key:string) {
  const {source,selected,expires} = selection(v,key)
  if (selected.used) throw new Refused()
  const before = stamp
  const session = link.session
  const reply = await link.call('open',{key,view:v.key},() =>
    before === stamp && views.has(v) && expires > performance.now())
  const target = reply.url
  const host = siteOf(target)
  if (!target || !host || source.url !== target || !article.test(target)) throw new Refused()
  selected.used = true
  await checkScreen(session)
  if (before !== stamp || !views.has(v) || expires <= performance.now()) throw new Refused()
  const tab = await blankTab()
  // Chrome closes the popup when it creates this tab. The bridge and the
  // original permission revision still have to survive the handoff.
  await sync()
  const allowed = await link.permitted(host)
  await checkScreen(session)
  if (!allowed || before !== stamp || !link.paired || expires <= performance.now()) throw new Refused()
  clearLanding()
  const {at,title,quote} = selected
  const version = source.alternates && [source,...source.alternates].indexOf(selected) + 1
  pending = {key,url:target,host,tab,stamp,view:v.key,expires,target:{url:target,at,title,quote,version}}
  setTimeout(() => {
    if (pending?.key === key) notifyLanding(pending,'unknown')
  }, 14000)
  verificationTabs.set(tab,'')
  await chrome.tabs.update(tab,{url:target})
}

type Read = Extract<Command,{type:'search'|'page'|'context'|'history'}>

async function read(v:View, cmd:Read, turn:number, before:number, session:number) {
  const view = v.key
  const started = performance.now()
  const result = v.state.result
  const current = () => before === stamp && v.turn === turn && views.has(v) && link.paired
  const first = cmd.type === 'search'
  if (first) {
    if (v.popup && cmd.restrictTo !== undefined) throw new Refused()
  } else {
    if (!result?.cursor || (v.expires ?? 0) <= started) throw new Refused()
    if (cmd.type === 'page') {
      if (cmd.cursor !== result.cursor) throw new Refused()
    } else selection(v,cmd.key)
  }
  const args = first ? {view,query:cmd.query,period:cmd.period,restrictTo:cmd.restrictTo}
    : cmd.type === 'page' ? {view,cursor:cmd.cursor,direction:cmd.direction} : {view,key:cmd.key}
  const reply = await link.call(cmd.type,args,() => current() && (first || v.state.result === result))
  if (!current()) return
  // A maintenance deletion or a missing Chrome grant may predate its
  // notification. Recheck both after the evidence has crossed the bridge.
  await sync()
  if (!current()) return
  if (reply.revision !== undefined && reply.revision !== revision) throw new Refused()
  if (v.popup) {
    const [now] = await chrome.tabs.query({active:true,lastFocusedWindow:true})
    if (!now || now.id !== v.tab || siteOf(now.url) !== v.state.current) return retire(v)
  }
  await checkScreen(session)
  if (!current()) return
  if (first) {
    if (!reply.result || reply.result.restrictTo !== cmd.restrictTo || !reply.ttlMs) throw new Refused()
    const deadline = v.expires = started + reply.ttlMs
    v.timer = setTimeout(() => {
      if (v.expires === deadline && v.state.result) post(v)
    }, Math.max(0, Math.ceil(deadline - performance.now())))
    post(v,{result:reply.result})
  } else if (result && v.state.result === result && (v.expires ?? 0) > performance.now()) {
    if (cmd.type === 'page') {
      const page = reply.result
      if (!page?.cursor || page.cursor === result.cursor || page.query !== result.query ||
          page.restrictTo !== result.restrictTo || page.period !== result.period ||
          page.start !== result.start || page.end !== result.end ||
          page.page !== (result.page ?? 1) + (cmd.direction === 'next' ? 1 : -1)) throw new Refused()
      post(v,{result:page})
    } else {
      const {selected} = selection(v,cmd.key)
      if (!Array.isArray(reply[cmd.type])) throw new Refused()
      if (cmd.type === 'context') selected.context = reply.context
      else selected.history = reply.history
      post(v)
    }
  }
}

async function act(v:View, cmd:Command) {
  const replacing = cmd.type === 'search' || cmd.type === 'dismiss' || cmd.type === 'forget' || cmd.type === 'revoke'
  if (locked || v.state.busy && !(replacing && v.state.reading)) return
  const turn = ++v.turn
  const before = stamp
  if (replacing) {
    discardResult(v)
    if (pending) pending.muted = true
    clearLanding()
  }
  const reading = cmd.type === 'page' || cmd.type === 'context' || cmd.type === 'history'
  if (cmd.type === 'context' || cmd.type === 'history') {
    const {selected} = findExcerpt(v.state.result,cmd.key)
    if (selected) delete selected[cmd.type]
  }
  if (cmd.type === 'dismiss') {
    post(v,{busy:false,reading:false,error:undefined,expired:false})
    if (v.bound && link.paired) void link.call('dismiss',{view:v.key}).catch(() => {})
    return
  }
  post(v,{busy:true,reading:reading || cmd.type === 'search',notice:undefined,error:undefined,expired:false,repair:false})
  const view = v.key
  const session = link.session
  try {
    await checkScreen(session)
    if (!views.has(v)) return
    if (cmd.type === 'refresh' && v.popup) return await start(v)
    if (cmd.type === 'pair' && v.popup && !link.paired) {
      let reply = await link.call('begin')
      while (reply.pairCode && views.has(v)) {
        post(v,{pairCode:reply.pairCode})
        await delay(400)
        await checkScreen(session)
        if (!views.has(v)) return
        reply = await link.call('confirm')
      }
      await start(v)
      return
    }
    if (!v.bound || !link.paired) throw new Refused()
    if (cmd.type === 'launch' && v.popup) {
      const tab = await blankTab()
      // Opening the blank tab normally closes the toolbar. Bind the handoff
      // to this bridge, not to the continued existence of the popup.
      await checkScreen(session)
      if (!link.paired) throw new Refused()
      launched.set(tab,performance.now()+5000)
      await chrome.tabs.update(tab,{url:chrome.runtime.getURL('recall.html')})
      return
    }
    if (v.popup) {
      const [current] = await chrome.tabs.query({active:true,lastFocusedWindow:true})
      link.requireSession(session)
      if (!views.has(v) || !current || current.id !== v.tab || !v.state.current ||
          siteOf(current.url) !== v.state.current) throw new Refused()
    }
    if (cmd.type === 'search' || reading) {
      await read(v,cmd,turn,before,session)
    } else if (cmd.type === 'open') {
      await open(v,cmd.key)
    } else {
      let epoch
      if (cmd.type === 'grant') {
        if (removing.has(cmd.host) || (v.popup && (cmd.host !== v.state.current || link.held[cmd.host]))) throw new Refused()
        epoch = await link.authorize(cmd.host)
        link.requireSession(session)
        await link.call('grant',{view,host:cmd.host,epoch})
      } else if (cmd.type === 'prepare') {
        if ((v.popup && cmd.host !== v.state.current) || !sites.includes(cmd.host) ||
            readiness(cmd.host) !== 'failed') throw new Refused()
        epoch = link.grants[cmd.host]
        if (!epoch) throw new Refused()
      } else if (v.popup) throw new Refused()
      else if (cmd.type === 'revoke' && sites.includes(cmd.host)) {
        // Invalidate at once, but never offer a new grant in a second view
        // while the first view is still removing Chrome's old permission.
        const host = cmd.host
        if (removing.has(host)) throw new Refused()
        removing.add(host)
        try {
          disableSite(host)
          await link.revoke(host)
          link.requireSession(session)
          await sync()
          link.requireSession(session)
          await chrome.permissions.remove({origins:[origin(host)]})
          link.requireSession(session)
          if (await link.permitted(host)) throw new Refused()
        } finally {
          removing.delete(host)
          for (const view of views) post(view)
        }
        link.requireSession(session)
      } else if (cmd.type === 'forget') {
        invalidate()
        await link.call('forget',{view,host:cmd.host,start:cmd.start,end:cmd.end,
          all:cmd.start === undefined && cmd.end === undefined && cmd.host === undefined})
      } else if (cmd.type === 'pause') {
        await link.call('pause',{view,paused:cmd.paused})
      } else if (cmd.type === 'rebuild') {
        await link.call('rebuild',{view})
      } else throw new Refused()
      await sync()
      await scripts(cmd.type === 'prepare' ? cmd.host : undefined)
      await checkScreen(session)
      if (cmd.type === 'grant' || cmd.type === 'prepare') {
        if (!epoch || readiness(cmd.host) !== 'ready' || !await confirmSite(cmd.host,epoch,session)) return
        post(v,{notice:cmd.host + (status.paused
          ? ' 已就绪。恢复记录后请重新打开受支持的文章。'
          : ' 已就绪。请在前台重新打开受支持的文章，当前页面不会补录。')})
        return
      }
      post(v,{notice:cmd.type === 'rebuild' ? status.sites.some(s => s.held)
          ? '已重建可查站点的索引。锁定的站点未处理。' : '索引已重建。'
        : cmd.type === 'pause' ?
          cmd.paused ? '记录已暂停，已有文章仍可查询。' : '已恢复记录，暂停期间不会补录。'
        : '选定范围已从本机记录中清除。'})
    }
  } catch (error) {
    const storage = error instanceof Refused && error.message === 'storage'
    const source = error instanceof Refused && error.message === 'source'
    // The service discards all outstanding keys on a storage failure.
    if (storage || source) invalidate()
    if (turn !== v.turn) return
    const repair = storage && (cmd.type === 'search' || cmd.type === 'rebuild')
    const clearing = cmd.type === 'forget' || cmd.type === 'revoke'
    post(v,{result:undefined,repair,error:clearing ?
      '清理尚未确认完成。请检查本机存储和连接，再从维护入口核实。' :
      source ? '无法核实本机保存的原文或地址，已停止查找。重建索引无法修复原记录。请保留原文件。' :
      repair ? '本机索引或存储异常，暂时无法查找。请检查可用空间并重建索引。' :
      storage ? '本机存储异常，请检查可用空间并重新连接。' :
      cmd.type === 'pair' ? v.state.pairCode
        ? '未确认配对。若刚才已取消或配对码已过期，可重新发起并核对新码。'
        : '无法开始配对。请先结束其他配对操作。若曾配对，请回到原来的 Chrome 配置。只有确定放弃全部旧记录时，才从开始菜单的「曾见 · 合成试验维护」选择「解除配对并清空全部记录」，再重新配对。卸载程序会保留配对。' :
      reading ? '原结果已失效，请重新查找。' : '操作未完成，请检查配对、站点权限和当前结果，再重新尝试。'})
  } finally {
    if (turn === v.turn) post(v,{busy:false,reading:false,pairCode:undefined})
  }
}

chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender
  const popup = sender?.url === chrome.runtime.getURL('popup.html')
  const tab = sender?.tab?.id
  // Chrome omits documentId and frameId for toolbar popups. Check the live
  // extension context as well as the exact origin before accepting any command.
  const toolbar = popup && !sender?.tab && sender?.origin === chrome.runtime.getURL('').slice(0,-1)
  if (port.name !== 'ui' || !sender || (!sender.documentId && !toolbar) || sender.id !== chrome.runtime.id ||
      sender.tab?.incognito || (sender.frameId ?? 0) !== 0 || (!popup && (
        sender.url !== chrome.runtime.getURL('recall.html') || !tab ||
        (launched.get(tab) ?? 0) <= performance.now()))) {
    port.disconnect()
    return
  }
  if (tab) launched.delete(tab)
  const v:View = {port,key:id(),popup,bound:false,turn:0,state:{
    popup,connected:false,paired:false,paused:false,sites:[],
  }}
  views.add(v)
  port.onDisconnect.addListener(() => retire(v))
  let verified = !toolbar
  port.onMessage.addListener((cmd:Command) => {
    if (!verified || locked || !views.has(v)) return
    if (cmd.type === 'pair' && popup && !sender.tab && !link.paired) {
      // A real toolbar popup closes when the Windows consent dialog takes focus.
      void chrome.tabs.create({url:chrome.runtime.getURL('popup.html')})
    } else void act(v,cmd)
  })
  async function startVerified() {
    if (toolbar) {
      const matches = await chrome.runtime.getContexts({
        contextTypes:[chrome.runtime.ContextType.POPUP], incognito:false,
        documentUrls:[chrome.runtime.getURL('popup.html')], frameIds:[0]
      })
      if (matches.length !== 1) return retire(v)
      verified = true
    }
    await start(v)
  }
  void startVerified().catch(error => post(v,{error:
    error instanceof Refused && error.message === 'storage' ?
      '本机数据不可用，可能缺失、版本不符或清理未完成。请保留原文件。' : '本机程序尚未连接。'}))
})

async function foreground(tab:number,url:string,host:string) {
  const current = await chrome.tabs.get(tab)
  return current.active && !current.incognito && current.url === url &&
    (await chrome.windows.get(current.windowId)).focused && await link.permitted(host)
}

function reportVisit(tab:number, documentId:string, value:State['visit']) {
  if (tracked.get(tab) !== documentId) return
  visits.set(tab,value)
  for (const v of views) if (v.tab === tab) post(v)
}

async function arrive(sender:chrome.runtime.MessageSender) {
  const tab = sender.tab?.id
  const url = sender.url
  const documentId = sender.documentId
  const host = url && article.exec(url)?.[1]
  if (!tab || !documentId || !host || !url || sender.id !== chrome.runtime.id ||
      sender.tab?.incognito || sender.frameId !== 0 ||
      sender.documentLifecycle !== 'active' || locked) return
  if (!link.port || !link.paired) return
  const item = pending?.tab === tab ? pending : undefined
  const verification = verificationTabs.get(tab)
  if (verification === '' || verification === documentId) {
    verificationTabs.set(tab,documentId)
    if (!item) return
  } else if (verification) verificationTabs.delete(tab)
  if (item && (item.url !== url || item.doc)) return notifyLanding(item,'unknown')
  if (item) item.doc = documentId
  const before = stamp
  const session = link.session
  const version = revision
  const epoch = link.grants[host]
  if (status.paused && !item || readiness(host) !== 'ready' ||
      !status.sites.some(s => s.host === host && s.enabled)) return
  const valid = async () => {
    const active = await foreground(tab,url,host)
    await checkScreen(session)
    return active && before === stamp && readiness(host) === 'ready' &&
      link.paired && (!item || pending === item)
  }
  if (!await valid()) return
  tracked.set(tab,documentId)
  reportVisit(tab,documentId,item ? 'verification' : 'checking')
  const target = {documentId}
  const page = await chrome.tabs.sendMessage(tab,{type:'observe'},target)
  if (!page || !await valid() || tracked.get(tab) !== documentId) {
    if (item) notifyLanding(item,'unknown')
    else reportVisit(tab,documentId,'skipped')
    return
  }
  const args = {url,title:page.title,paragraphs:page.paragraphs}
  const current = (proof:Readonly<Record<string,string>>) => !!epoch && proof[host] === epoch &&
    before === stamp && tracked.get(tab) === documentId && readiness(host) === 'ready' &&
    (item ? pending === item : !status.paused)
  if (item) {
    const answer = await link.call('verify',{...args,key:item.key},current)
    await sync()
    if (!await valid()) return
    let value = answer.landing
    if (value === 'located') {
      const done = await chrome.tabs.sendMessage(tab,{type:'locate',index:answer.index},target)
      if (!done || !await valid()) value = 'unknown'
    }
    notifyLanding(item,value || 'unknown')
  } else {
    await link.call('observe',{...args,event:documentId.replaceAll('-','').toLowerCase(),revision:version},current)
    if (before !== stamp || tracked.get(tab) !== documentId) return
    await sync()
    reportVisit(tab,documentId,'saved')
  }
}

chrome.runtime.onMessage.addListener((msg,sender,reply) => {
  if (msg?.type !== 'arrival') return
  reply(true)
  void arrive(sender).catch(() => {
    if (pending && pending.tab === sender.tab?.id) notifyLanding(pending,'unknown')
    else if (sender.tab?.id && sender.documentId) reportVisit(sender.tab.id,sender.documentId,'unconfirmed')
  })
})

chrome.tabs.onUpdated.addListener((tab,change) => {
  if (change.status !== 'loading' && !change.url) return
  visits.delete(tab)
  tracked.delete(tab)
  for (const v of views) if (v.popup && v.tab === tab && v.state.current) retire(v)
  if (pending?.tab === tab && (pending.doc && change.status === 'loading' || change.url && change.url !== pending.url &&
      change.url !== 'about:blank')) notifyLanding(pending,'unknown')
})
chrome.tabs.onRemoved.addListener(tab => {
  verificationTabs.delete(tab)
  tracked.delete(tab)
  visits.delete(tab)
  launched.delete(tab)
  if (pending?.tab === tab) notifyLanding(pending,'unknown')
})

chrome.permissions.onRemoved.addListener(change => {
  for (const host of sites) {
    if (!change.origins?.includes(origin(host))) continue
    disableSite(host)
    runBackground(async () => {
      await link.revoke(host)
      if (link.paired) await sync()
      await scripts()
    })
  }
})
chrome.idle.onStateChanged.addListener(state => {
  locked = state !== 'active' && state !== 'idle'
  if (locked) link.close()
  else if (!link.port) runBackground(boot)
})

async function boot() {
  const session = link.session
  const {grants,removed} = await chrome.storage.local.get(['grants','removed'])
  if (!Object.keys(grants || {}).length && !Object.keys(removed || {}).length) return
  await checkScreen(session)
  await link.connect()
  link.requireSession(session)
  if (link.paired) {
    await sync()
    await scripts()
  }
}
runBackground(boot)
setInterval(() => {
  if (link.paired && (views.size || pending)) runBackground(sync)
}, 5000)
