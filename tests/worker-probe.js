// Appended only to a fresh lab copy before loading the worker. Never record arguments.
(() => {
  chrome.idle.queryState = async () => 'active'
  chrome.idle.onStateChanged.addListener = listener => { globalThis.labIdle = listener }
  const counts = globalThis.labCounts = { extracted: 0, sent: 0 }
  const message = chrome.tabs.sendMessage.bind(chrome.tabs)
  chrome.tabs.sendMessage = async (...args) => {
    const reply = await message(...args)
    if (reply?.paragraphs) counts.extracted++
    return reply
  }
  const connect = chrome.runtime.connectNative.bind(chrome.runtime)
  chrome.runtime.connectNative = name => {
    const port = connect(name)
    const send = port.postMessage.bind(port)
    port.postMessage = data => {
      if (data?.paragraphs) counts.sent++
      return send(data)
    }
    return port
  }
})();
