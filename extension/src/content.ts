// 只接收两站的静态合成模板。页面不能指定来源、访问时间、授权或工具。
const articleURL = /^https:\/\/(?:alpha|beta)\.test\/articles\/[0-9]+$/

function elementsOnly(parent: Element) {
  return Array.from(parent.childNodes).every(node =>
    node.nodeType === Node.ELEMENT_NODE ||
    (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()))
}

function extract() {
  const { documentElement: root, head, body } = document
  if (!head || !body || document.designMode === 'on' || root.childElementCount !== 2 ||
      root.getAttributeNames().some(name => name !== 'lang') ||
      head.hasAttributes() || body.hasAttributes() || !elementsOnly(body) ||
      Array.from(head.children).some(node =>
        !node.matches('title, meta[charset], link[rel="icon"][href="data:,"]'))) return null

  const article = body.firstElementChild
  if (body.childElementCount !== 1 || !article?.matches('article[data-onceseen="public"]') ||
      article.attributes.length !== 1 || article.childElementCount < 2 ||
      article.childElementCount > 101 || !elementsOnly(article)) return null

  // 所有字段的结构和可见性均合格后才取正文。
  const fields = Array.from(article.children)
  if (fields.some((node, i) => node.tagName !== (i === 0 ? 'H1' : 'P') ||
      node.hasAttributes() || node.childNodes.length !== 1 ||
      node.firstChild?.nodeType !== Node.TEXT_NODE ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return null

  let total = 0
  const texts: string[] = []
  for (const [i, field] of fields.entries()) {
    const limit = i === 0 ? 200 : 2000
    const raw = field.textContent
    if (!raw || raw.length > 2 * limit) return null
    const text = raw.trim()
    const count = Array.from(text).length
    if (!count || count > limit) return null
    if (i > 0) total += count
    if (total > 40_000) return null
    texts.push(text)
  }
  return { title: texts[0], paragraphs: texts.slice(1) }
}

function watchNavigation() {
  const url = location.href
  if (window !== window.top || chrome.extension.inIncognitoContext ||
      document.readyState !== 'loading' || document.visibilityState !== 'visible' ||
      !articleURL.test(url)) return

  let active = true
  let requested = false
  let pending: ((value: ReturnType<typeof extract>) => void) | undefined
  let observed = false
  let hit: HTMLElement | undefined
  const changes = new MutationObserver(reset)
  const watch = () => changes.observe(document, {
    subtree: true, childList: true, characterData: true, attributes: true
  })
  const foreground = () => active && location.href === url &&
    document.visibilityState === 'visible' && document.hasFocus()

  function reset() {
    active = false
    observed = false
    changes.disconnect()
    if (hit) {
      hit.removeAttribute('data-onceseen-hit')
      hit.style.removeProperty('outline')
      if (!hit.style.length) hit.removeAttribute('style')
      hit = undefined
    }
    pending?.(null)
    pending = undefined
  }

  function observe() {
    if (!foreground()) return reset()
    const content = extract()
    if (!content) return reset()
    // 交出文本后只保留观察资格。任何 DOM 变化都会使资格失效，即使改后又恢复。
    watch()
    observed = true
    pending?.(content)
    pending = undefined
    window.setTimeout(() => { if (observed) reset() }, 30_000)
  }

  function locate(index: number) {
    if (!observed || !Number.isInteger(index)) return false
    if (!foreground() || changes.takeRecords().length) {
      reset()
      return false
    }
    const paragraphs = extract()?.paragraphs
    if (!paragraphs || index < 0 || index >= paragraphs.length) return false
    const quote = paragraphs[index]
    const target = document.querySelectorAll<HTMLParagraphElement>('article > p').item(index)
    if (!target || paragraphs.filter(p => p === quote).length !== 1) return false

    // 页面只收到段号，不向当前页面注入历史引文。
    observed = false
    changes.disconnect()
    hit = target
    hit.setAttribute('data-onceseen-hit', '')
    hit.style.outline = '3px solid #d28a16'
    watch()
    hit.scrollIntoView({ block: 'center', behavior: 'instant' })
    return true
  }

  window.addEventListener('pagehide', reset)
  window.addEventListener('blur', reset)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') reset()
  })
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return
    if (message?.type === 'reset') {
      reset()
      reply(true)
    } else if (message?.type === 'observe') {
      if (!active || requested) return reply(null)
      requested = true
      pending = reply
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', observe, { once: true })
      } else observe()
      return true
    } else if (message?.type === 'locate') reply(locate(message.index))
  })

  // 文档起始时只通知一次，后台随即绑定当前授权代次。加载慢也不在切回前台时补报。
  void chrome.runtime.sendMessage({ type: 'arrival' }).catch(reset)
}

watchNavigation()
