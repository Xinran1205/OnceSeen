import {sites, type State, type Excerpt} from './client'

type Grants = Record<string, string>
export type Reply = Partial<State> & Pick<Excerpt,'context'|'history'> & {
  ok:boolean; revision?:number; index?:number; url?:string; ttlMs?:number
}
export const id = () => crypto.randomUUID().replaceAll('-', '')
export const origin = (host:string) => 'https://' + host + '/*'
export class Disconnected extends Error {}
export class Refused extends Error {}

// Each bridge accepts one outstanding request, without resending after a timeout or a restart.
export class Native {
  port?: chrome.runtime.Port
  paired = false
  grants: Grants = {}
  held: Grants = {}
  private removed: Grants = {}
  private generation = 0
  private confirming = new Map<string,string|undefined>()
  private seq = 0
  private fail?: () => void
  private wait: Promise<unknown> = Promise.resolve()
  private storage = chrome.storage.local
  private saving: Promise<void> = Promise.resolve()
  private ready: Promise<void>
  private token = ''

  constructor(private onLost: () => void, private checkScreen:(session:number)=>Promise<void>,
              private onMissing?:(host:string)=>void) {
    this.ready = this.load()
  }

  // A close also cancels startup work queued before a port existed.
  get session() { return this.generation }

  requireSession(session:number) {
    if (session !== this.generation) throw new Disconnected()
  }

  private async load() {
    await this.storage.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
    const state = await this.storage.get(['identity','grants','removed']) as {
      identity?:string; grants?:Grants; removed?:Grants
    }
    this.token = state.identity || id() + id()
    // storage.session 跨后台休眠保留，浏览器重启或扩展停用后清空。
    // 只认同一主机、同一代次的确认，不能凭当前仍有权限恢复旧记录。
    const {confirmedGrants} = await chrome.storage.session.get('confirmedGrants') as {
      confirmedGrants?:Grants
    }
    this.removed = state.removed || {}
    for (const host of sites) {
      const epoch = state.grants?.[host]
      if (!epoch || this.removed[host] === epoch) continue
      if (confirmedGrants?.[host] === epoch) this.grants[host] = epoch
      else this.held[host] = epoch
    }
    if (!state.identity) await this.storage.set({identity:this.token})
  }

  private save() {
    const data = {grants:{...this.held,...this.grants}, removed:{...this.removed}}
    const confirmedGrants = {...this.grants}
    this.saving = this.saving.then(async () => {
      // 先持久化撤销。中断时，未写入会话的新增许可仍须确认。
      await this.storage.set(data)
      await chrome.storage.session.set({confirmedGrants})
    })
    return this.saving
  }

  // contains() may be the first evidence of a removal. Remember that fact
  // even if onRemoved arrives later, and never revoke a replacement grant.
  async permitted(host:string) {
    const session = this.session
    const epoch = this.grants[host] ?? this.held[host]
    let allowed
    try {
      allowed = await chrome.permissions.contains({origins:[origin(host)]})
      if (!allowed && epoch) await this.revoke(host,epoch)
    } catch (error) {
      if (session === this.session) this.close()
      throw error
    }
    this.requireSession(session)
    return allowed
  }

  async authorize(host:string) {
    const session = this.session
    await this.ready
    this.requireSession(session)
    if (!this.paired) throw new Refused()
    if (!sites.includes(host)) throw new Refused()
    // 先确认旧代次已封锁，避免再一次撤销覆盖尚未同步的代次。
    if (this.removed[host]) await this.call('status')
    const prior = this.grants[host] ?? this.held[host]
    const allowed = await this.permitted(host)
    await this.checkScreen(session)
    this.requireSession(session)
    if (!allowed || this.removed[host] || this.confirming.has(host) ||
        (this.grants[host] ?? this.held[host]) !== prior) throw new Refused()
    if (this.grants[host]) return this.grants[host]
    this.confirming.set(host,this.held[host])
    const epoch = this.held[host] ?? id()
    this.grants[host] = epoch
    delete this.held[host]
    try {
      await this.save()
      await this.checkScreen(session)
      this.requireSession(session)
      if (this.grants[host] !== epoch) throw new Refused()
      return epoch
    } finally {
      if (session === this.session) this.confirming.delete(host)
    }
  }

  async revoke(host:string, observed?:string) {
    await this.ready
    if (!sites.includes(host)) throw new Refused()
    const epoch = this.grants[host] ?? this.held[host]
    if (epoch && (!observed || epoch === observed)) {
      this.removed[host] = epoch
      delete this.grants[host]
      delete this.held[host]
      const saved = this.save()
      if (observed) this.onMissing?.(host)
      await saved
    }
  }

  close() {
    const port = this.port
    this.generation++
    this.port = undefined
    this.paired = false
    // A session write may already be in progress. Restore the previous hold
    // immediately, then serialize the correction before any fresh proof.
    if (this.confirming.size) {
      for (const [host,held] of this.confirming) {
        if (!this.grants[host]) continue // A concurrent revocation wins.
        delete this.grants[host]
        if (held) this.held[host] = held
      }
      this.confirming.clear()
      void this.save().catch(() => {}) // A failed save keeps this.saving rejected.
    }
    this.fail?.()
    port?.disconnect()
    this.onLost()
  }

  private exchange(data:object):Promise<Reply> {
    const port = this.port
    if (!port) throw new Disconnected()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.close(), 15000)
      const fail = () => done()
      const done = (reply?: Reply) => {
        if (this.fail !== fail) return
        clearTimeout(timeout)
        this.fail = undefined
        port.onMessage.removeListener(done)
        if (!reply) reject(new Disconnected())
        else if (!reply.ok) reject(new Refused(reply.error))
        else resolve(reply)
      }
      port.onMessage.addListener(done)
      this.fail = fail
      try { port.postMessage({...data, v:1, seq:this.seq++}) }
      catch { this.close() }
    })
  }

  private serialize(fn:()=>Promise<Reply>) {
    const next = this.wait.then(fn)
    this.wait = next.catch(() => undefined)
    return next
  }

  connect() {
    const session = this.session
    return this.serialize(async () => {
      await this.ready
      await this.checkScreen(session)
      this.requireSession(session)
      if (!this.port) {
        const port = this.port = chrome.runtime.connectNative('com.onceseen.recall_lab')
        this.seq = 0
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError
          if (port === this.port) this.close()
        })
        try {
          const hello = await this.exchange({op:'hello',token:this.token})
          this.requireSession(session)
          this.paired = !!hello.paired
        } catch (error) {
          if (this.port === port) this.close()
          throw error
        }
      }
      return {ok:true, paired:this.paired}
    })
  }

  call(op:string, args:object = {}, valid?:(proof:Readonly<Grants>)=>boolean) {
    const expected = this.port
    const session = this.session
    return this.serialize(async () => {
      if (!expected || this.port !== expected) throw new Disconnected()
      if (op === 'begin' || op === 'confirm') {
        await this.checkScreen(session)
        if (this.port !== expected) throw new Disconnected()
        const reply = await this.exchange({op})
        await this.checkScreen(session)
        if (this.port !== expected) throw new Disconnected()
        if (op === 'confirm' && reply.paired) {
          // A successful new pairing starts with an empty native collection.
          // The same Chrome profile can still have the former pairing's flags.
          this.grants = {}
          this.held = {}
          this.removed = {}
          await this.save()
          if (this.port !== expected) throw new Disconnected()
          this.paired = true
        }
        return reply
      }
      if (!this.paired) throw new Refused()
      const proof = {...this.grants}
      for (const host of Object.keys({...this.held,...proof})) await this.permitted(host)
      // A queued call may have waited on the previous request, permissions
      // and local storage. Check again before taking the final proof snapshot.
      let saved
      do {
        saved = this.saving
        await saved
        await this.checkScreen(session)
      } while (saved !== this.saving)
      if (this.port !== expected) throw new Disconnected()
      // 验权异步期间可能收到撤权，也可能确认了其他站点。只发送本次核过且仍有效的代次。
      for (const host of Object.keys(proof)) {
        if (this.grants[host] !== proof[host]) delete proof[host]
      }
      // Never use an invalidated body to deliver a revocation. The worker
      // syncs that separately with a content-free status request.
      if ((op === 'observe' || op === 'verify') && !valid) throw new Refused()
      if (valid && !valid(proof)) throw new Refused()
      const removed = {...this.removed}
      const reply = await this.exchange({...args, op, proof, removed})
      if (Object.keys(removed).length) {
        for (const host of Object.keys(removed)) {
          if (this.removed[host] === removed[host]) delete this.removed[host]
        }
        await this.save()
      }
      if (this.port !== expected) throw new Disconnected()
      return reply
    })
  }
}
