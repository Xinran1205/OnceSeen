import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../extension/package.json', import.meta.url))
const { buildSync } = require('esbuild')
const bundled = buildSync({
  entryPoints: [fileURLToPath(new URL('../extension/src/native.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
}).outputFiles[0].contents
const { Native, Disconnected, Refused } = await import('data:text/javascript;base64,' +
  Buffer.from(bundled).toString('base64'))

const alpha = 'alpha.test'
const beta = 'beta.test'

// 单测只模拟公开的 Chrome API。保留 local，按用例决定是否保留 session。
function fixture(t) {
  const previous = globalThis.chrome
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome
    else globalThis.chrome = previous
  })
  const area = () => {
    const data = {}
    return {
      data,
      async setAccessLevel({ accessLevel }) { assert.equal(accessLevel, 'TRUSTED_CONTEXTS') },
      async get(keys) {
        const names = Array.isArray(keys) ? keys : [keys]
        return structuredClone(Object.fromEntries(names.filter(k => k in data).map(k => [k, data[k]])))
      },
      async set(update) { Object.assign(data, structuredClone(update)) }
    }
  }
  const event = () => {
    const listeners = new Set()
    return {
      addListener: fn => listeners.add(fn),
      removeListener: fn => listeners.delete(fn),
      fire: value => listeners.forEach(fn => fn(value))
    }
  }
  const storage = { local: area(), session: area() }
  const allowed = new Set([alpha, beta])
  const sent = []
  let drop = false
  let unavailable = false
  let paired = true
  globalThis.chrome = {
    storage,
    permissions: { contains: async ({ origins }) => allowed.has(new URL(origins[0]).hostname) },
    runtime: {
      connectNative() {
        const onMessage = event()
        const onDisconnect = event()
        return {
          onMessage, onDisconnect, disconnect() {},
          postMessage(message) {
            sent.push(structuredClone(message))
            queueMicrotask(() => {
              if (drop) {
                drop = false
                onDisconnect.fire()
              } else if (unavailable && message.op === 'hello') {
                unavailable = false
                onMessage.fire({ ok:false, error:'storage' })
              } else if (!paired && message.op === 'begin') {
                onMessage.fire({ ok:true, pairCode:'123456' })
              } else {
                if (message.op === 'confirm') paired = true
                onMessage.fire({ ok:true, paired })
              }
            })
          }
        }
      }
    }
  }
  return {
    storage, allowed, sent,
    unpair() { paired = false },
    failHandshake() { unavailable = true },
    dropReply() { drop = true },
    async worker({ restart = false } = {}) {
      if (restart) storage.session = area()
      const link = new Native(() => {}, async () => {})
      await link.connect()
      return link
    }
  }
}

test('明确解绑清空后用同一配置重新配对，不能继承旧站点或提示恢复已清空的记录', async t => {
  const f = fixture(t)
  const original = await f.worker()
  const epoch = await original.authorize(alpha)
  await original.authorize(beta)
  await original.revoke(beta)
  original.close()
  f.unpair()
  const link = await f.worker({restart:true})
  assert.equal(link.paired,false)
  assert.equal(link.held[alpha],epoch)
  assert.ok(f.storage.local.data.removed[beta])
  await link.call('begin')
  await link.call('confirm')
  assert.equal(link.paired,true)
  await link.call('status')
  assert.deepEqual(f.sent.at(-1).proof,{})
  assert.deepEqual(f.sent.at(-1).removed,{})
  assert.deepEqual(link.held,{})
  link.close()
  const fresh = await f.worker()
  assert.deepEqual(fresh.held,{})
  assert.notEqual(await fresh.authorize(alpha),epoch)
})

test('库不可用时结束失败的握手，重试从新连接的序号零开始', async t => {
  const f = fixture(t)
  let closed = 0
  const link = new Native(() => closed++, async () => {})
  f.failHandshake()
  await assert.rejects(link.connect(), e => e instanceof Refused && e.message === 'storage')
  assert.equal(closed,1)
  assert.equal(link.port,undefined)
  assert.equal(link.paired,false)
  await assert.rejects(link.call('status'), Disconnected)
  await link.connect()
  await link.call('status')
  assert.deepEqual(f.sent.map(({op,seq}) => [op,seq]),[['hello',0],['hello',0],['status',1]])
})

test('桥断开和后台休眠不丢失同一扩展会话，跨会话需逐站确认', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const a = await first.authorize(alpha)
  const b = await first.authorize(beta)
  first.close()
  const resumed = await f.worker()
  await resumed.call('status')
  assert.deepEqual(f.sent.at(-1).proof, { [alpha]: a, [beta]: b })
  resumed.close()
  const fresh = await f.worker({ restart: true })
  await fresh.call('status')
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(fresh.held, { [alpha]: a, [beta]: b })
  assert.equal(await fresh.authorize(alpha), a)
  await fresh.call('grant', { host: alpha, epoch: a })
  assert.deepEqual(f.sent.at(-1).proof, { [alpha]: a })
  assert.ok(!JSON.stringify(f.sent.at(-1)).includes(b))
  fresh.close()
  const again = await f.worker()
  assert.deepEqual(again.held, { [beta]: b })
  await again.call('status')
  assert.deepEqual(f.sent.at(-1).proof, { [alpha]: a })
})

test('暂锁中的站点丢失浏览器权限，下一次操作先同步撤销，不能恢复旧代次', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const old = await first.authorize(alpha)
  first.close()
  const link = await f.worker({ restart: true })
  f.allowed.delete(alpha)
  await link.call('status')
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: old })
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(link.held, {})
  await assert.rejects(link.authorize(alpha), Refused)
  f.allowed.add(alpha)
  assert.notEqual(await link.authorize(alpha), old)
})

test('离线撤权跨重启保留到确认，丢回信不自动重发，重授只启用新代次', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const old = await first.authorize(alpha)
  first.close()
  const offline = await f.worker({ restart: true })
  offline.close()
  await offline.revoke(alpha)
  assert.deepEqual(f.storage.local.data.removed, { [alpha]: old })
  assert.deepEqual(f.storage.local.data.grants, {})
  const retry = await f.worker({ restart: true })
  f.dropReply()
  await assert.rejects(retry.call('status'), Disconnected)
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: old })
  assert.deepEqual(f.storage.local.data.removed, { [alpha]: old })
  assert.equal(f.sent.filter(m => m.op === 'status').length, 1)
  const restored = await f.worker()
  await restored.call('status')
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: old })
  assert.deepEqual(f.storage.local.data.removed, {})
  const next = await restored.authorize(alpha)
  assert.notEqual(next, old)
  await restored.call('status')
  assert.deepEqual(f.sent.at(-1).proof, { [alpha]: next })
  assert.deepEqual(f.sent.at(-1).removed, {})
})

test('同一代次同时出现在待撤权和持久许可时，撤权优先于会话缓存', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const a = await first.authorize(alpha)
  first.close()
  f.storage.local.data.removed = { [alpha]: a }
  const link = await f.worker()
  await link.call('status')
  assert.deepEqual(link.held, {})
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: a })
  assert.notEqual(await link.authorize(alpha), a)
})

test('尚未同步的撤权必须先确认，重授不得覆盖旧代次', async t => {
  const f = fixture(t)
  const link = await f.worker()
  const a = await link.authorize(alpha)
  link.close()
  await link.revoke(alpha)
  await link.connect()
  f.dropReply()
  await assert.rejects(link.authorize(alpha), Disconnected)
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: a })
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(f.storage.local.data.removed, { [alpha]: a })
  assert.deepEqual(link.grants, {})
  await link.connect()
  const next = await link.authorize(alpha)
  assert.notEqual(next, a)
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: a })
  assert.deepEqual(f.storage.local.data.removed, {})
})

test('验权中途撤销或确认站点，正在处理的请求不得借用新旧许可', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const a = await first.authorize(alpha)
  const b = await first.authorize(beta)
  first.close()
  const link = await f.worker({ restart: true })
  await link.authorize(alpha)
  const started = Promise.withResolvers()
  const checked = Promise.withResolvers()
  const contains = chrome.permissions.contains
  chrome.permissions.contains = async request => {
    if (new URL(request.origins[0]).hostname !== alpha) return contains(request)
    started.resolve()
    return checked.promise
  }
  const pending = link.call('status')
  await started.promise
  await link.revoke(alpha)
  assert.equal(await link.authorize(beta), b)
  checked.resolve(true)
  await pending
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(f.sent.at(-1).removed, { [alpha]: a })
  await link.call('status')
  assert.deepEqual(f.sent.at(-1).proof, { [beta]: b })
})

test('启动仍在排队时锁定，旧启动不发握手，新启动可用', async t => {
  const f = fixture(t)
  const link = new Native(() => {}, async () => {})
  const pending = link.connect()
  link.close()
  await assert.rejects(pending, Disconnected)
  assert.deepEqual(f.sent, [])
  await link.connect()
  assert.deepEqual(f.sent.map(m => m.op), ['hello'])
})

test('确认旧授权时断桥重连，迟到的许可检查不能解锁原记录', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const epoch = await first.authorize(alpha)
  first.close()
  const link = await f.worker({ restart: true })
  const checked = Promise.withResolvers()
  const started = Promise.withResolvers()
  const contains = chrome.permissions.contains
  chrome.permissions.contains = () => {
    started.resolve()
    return checked.promise
  }
  const pending = link.authorize(alpha)
  await started.promise
  link.close()
  await link.connect()
  checked.resolve(true)
  await assert.rejects(pending, Disconnected)
  chrome.permissions.contains = contains
  await link.call('status')
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(link.held, { [alpha]: epoch })
  assert.equal(await link.authorize(alpha), epoch)
})

test('确认仍在写入时锁屏，重连和后台重启都不能借用未完成的确认', async t => {
  const f = fixture(t)
  const first = await f.worker()
  const epoch = await first.authorize(alpha)
  first.close()
  const link = await f.worker({ restart: true })
  const started = Promise.withResolvers()
  const saved = Promise.withResolvers()
  const write = f.storage.session.set
  f.storage.session.set = async data => {
    started.resolve()
    await saved.promise
    return write(data)
  }
  const pending = link.authorize(alpha)
  await started.promise
  link.close()
  await link.connect()
  const status = link.call('status')
  saved.resolve()
  await assert.rejects(pending, Disconnected)
  await status
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.deepEqual(link.held, { [alpha]: epoch })
  link.close()
  const again = await f.worker()
  await again.call('status')
  assert.deepEqual(f.sent.at(-1).proof, {})
  assert.equal(await again.authorize(alpha), epoch)
})
