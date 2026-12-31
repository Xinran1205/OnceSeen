// Loaded only in a fresh lab copy. No article text, query or identity is logged.
(() => {
  const initial = chrome.storage.local.get('labOfflineStart').then(({labOfflineStart}) => {
    globalThis.labOfflineStart = labOfflineStart
    return labOfflineStart ? 'locked' : 'active'
  })
  chrome.idle.queryState = async () => {
    const first = await initial
    return globalThis.labScreen ?? first
  }
  chrome.idle.onStateChanged.addListener = listener => {
    globalThis.labIdle = state => {
      globalThis.labScreen = state
      listener(state)
    }
  }
  const counts = globalThis.labCounts = { extracted: 0, sent: 0 }
  const session = globalThis.labSession = { searches: 0, releases: 0 }
  const message = chrome.tabs.sendMessage.bind(chrome.tabs)
  chrome.tabs.sendMessage = async (...args) => {
    const reply = await message(...args)
    if (reply?.paragraphs) counts.extracted++
    return reply
  }
  const connect = chrome.runtime.connectNative.bind(chrome.runtime)
  let oldRemoval, replay = false
  globalThis.labReplayRemoval = () => {
    if (!oldRemoval || !globalThis.labDropped) throw Error('missing removal')
    replay = true
  }
  chrome.runtime.connectNative = name => {
    const port = connect(name)
    const send = port.postMessage.bind(port)
    globalThis.labBreak = () => send({op:'_close'})
    let drop = false
    if ((globalThis.labOfflineStart && !oldRemoval) || globalThis.labLateSearch) {
      // W01b breaks the bridge after the receipt. Q10 and W03 hold a real
      // search reply until its source is forgotten or its view is frozen.
      const add = port.onMessage.addListener.bind(port.onMessage)
      const remove = port.onMessage.removeListener.bind(port.onMessage)
      const listeners = new WeakMap()
      port.onMessage.addListener = fn => {
        const deliver = reply => {
          const hold = globalThis.labWaitForSearch
          if ((hold === true && reply.result?.cards.length === 1) ||
              (hold === 'page' && reply.result?.page) || (hold === 'history' && reply.history?.length)) {
            globalThis.labWaitForSearch = false
            globalThis.labDeliverSearch = () => {
              delete globalThis.labDeliverSearch
              fn(reply)
            }
            return
          }
          if (!drop || !reply.ok) return fn(reply)
          globalThis.labDropped = true
          send({op:'_close'})
        }
        listeners.set(fn,deliver)
        add(deliver)
      }
      port.onMessage.removeListener = fn => remove(listeners.get(fn))
    }
    port.postMessage = data => {
      if (data?.paragraphs) counts.sent++
      if (data.op === 'search') session.searches++
      if (data.op === 'release') session.releases++
      if (globalThis.labBreakOnForget && data.op === 'forget') return globalThis.labBreak()
      if (globalThis.labOfflineStart && !oldRemoval && data.removed?.['beta.test']) {
        oldRemoval = data.removed
        drop = true
      } else if (replay && data.op === 'rebuild') {
        replay = false
        data = {...data,removed:oldRemoval}
        globalThis.labReplayed = true
      }
      return send(data)
    }
    return port
  }
})();
