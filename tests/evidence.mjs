// Q18. The oracle names visits and paragraphs independently of the mutable
// scenario. Only the two actual extension entry points supply the answers.
import assert from 'node:assert/strict'

const alpha = n => 'https://alpha.test/articles/' + n
const first = [alpha(33),alpha(32),alpha(31)]
const oldAt = Date.UTC(2026,11,24,3)
const newAt = Date.UTC(2026,11,29,2)
const original = ['Agent 如何保留以前的经历？','图二把长期记忆分为三类。','例如，错过末班车是一次具体经历。']
const revised = '修订后只讨论短期缓存。'
const paragraphs = root => root.getByTestId('paragraph').evaluateAll(nodes =>
  nodes.map(p => [Number(p.dataset.index),p.textContent]))

async function checkPopup({context,popup,source,site,plan,toolbar}) {
  const {opened,find} = await toolbar(context.serviceWorkers()[0],source)
  assert.deepEqual(await find(plan.query),first)
  const press = async id => {
    const button = await popup.waitForFunction(({w,id}) =>
      w.document.querySelector('[data-testid="' + id + '"]:enabled'),{w:opened,id})
    await button.evaluate(b => b.click())
  }
  await press('next-page')
  await press('context')
  await popup.waitForFunction(w => w.document.querySelector('[data-testid="context-panel"]'),opened)
  await press('history')
  await popup.waitForFunction(w => w.document.querySelector('[data-testid="reference"]'),opened)
  const answer = await opened.evaluate(w => {
    const doc = w.document
    const node = id => doc.querySelector('[data-testid="' + id + '"]')
    return {
      urls:[...doc.querySelectorAll('[data-testid="card"]')].map(n => n.dataset.url),
      at:Number(node('card').dataset.at), ref:Number(node('reference').dataset.at),
      body:[...node('context-panel').querySelectorAll('[data-testid="paragraph"]')].map(p => p.textContent),
      other:node('reference').querySelector('[data-testid="paragraph"]').textContent,
      more:!!node('next-page'), leak:doc.body.textContent.includes('beta.test'),
      overflow:doc.documentElement.scrollWidth > w.innerWidth
    }
  })
  assert.deepEqual(answer,{urls:[alpha(17)],at:oldAt,ref:newAt,body:original,
    other:revised,more:false,leak:false,overflow:false})
  await press('previous-page')
  await popup.waitForFunction(w => w.document.querySelector('[data-testid="next-page"]'),opened)
  assert.deepEqual(await opened.evaluate(w =>
    [...w.document.querySelectorAll('[data-testid="card"]')].map(n => n.dataset.url)),first)
  await opened.evaluate(w => w.close())
  await popup.waitForFunction(() => !chrome.extension.getViews({type:'popup'}).length)
  assert.deepEqual(site.opened,[])
}

export async function checkHistory(args) {
  const {context,app,site,plan,search,click,ui,expectCount,capture,trial,demo} = args
  const [worker] = context.serviceWorkers()
  const queries = () => worker.evaluate(() => globalThis.labSession.searches)
  async function holdEvidence(kind, clickId) {
    // Hold the actual native reply, not a synthetic replacement for the text.
    await worker.evaluate(k => { globalThis.labWaitForSearch = k },kind)
    await click(clickId)
    await worker.evaluate(async () => {
      for (let i=0;i<100 && !globalThis.labDeliverSearch;i++) await new Promise(r => setTimeout(r,30))
      if (!globalThis.labDeliverSearch) throw Error('未收到应暂缓交付的历史证据')
    })
  }
  const deliver = () => worker.evaluate(() => globalThis.labDeliverSearch())
  const urls = () => ui('card').evaluateAll(nodes => nodes.map(n => n.dataset.url))
  const card = ui('card').first()
  const at = async () => Number(await card.getAttribute('data-at'))
  const open = async (url,expectedAt,body,hit) => {
    assert.deepEqual(site.opened,[], '查阅不应触发导航')
    const started = performance.now()
    const [target] = await Promise.all([context.waitForEvent('page'),card.getByTestId('open').click()])
    await target.waitForURL(url)
    const status = hit ? 'located' : 'changed'
    await app.locator(`[data-testid="landing"][data-at="${expectedAt}"][data-status="${status}"]`).waitFor()
    trial.opens.push({ms:Math.round(performance.now() - started),status})
    assert.deepEqual(site.opened.splice(0),[url])
    assert.deepEqual(await target.locator('article > p').allTextContents(),body)
    assert.deepEqual(await target.locator('[data-onceseen-hit]').allTextContents(),hit ? [hit] : [])
    await target.close()
    await app.bringToFront()
  }

  await app.bringToFront()
  await click('pause')
  await app.locator('[data-testid="pause"][data-paused="true"]').waitFor()
  assert.equal(await queries(),0)
  assert.deepEqual((await search(plan.query)).map(c => c.url),first)
  assert.equal(await ui('version').count(),2)
  assert.equal(await ui('previous-page').count(),0)
  assert.equal(await ui('title-only').count(),3)
  assert.equal(await ui('context').count(),0)
  assert.match(await ui('results').innerText(),/有多篇文章符合线索.*其他词/,'前三处同站同分')
  await ui('next-page').waitFor()
  await capture(app,'first')
  if (demo) {
    console.log('合成记录已暂停。继续查找，核对甲站 17 的上下文和同址记录。打开原页看看旧句还能否定位。')
    console.log('试搜“潮间带”核对两版，再从记录设置全部清除。关闭完整搜索页结束演示，最长 10 分钟。')
    return
  }
  const started = performance.now()
  await click('next-page')
  await ui('previous-page').waitFor()
  trial.nextPageMs = Math.round(performance.now() - started)
  assert.deepEqual(await urls(),[alpha(17),'https://beta.test/articles/42'])
  assert.equal(await ui('next-page').count(),0)
  assert.equal(await ui('query').inputValue(),plan.query)
  assert.equal(await ui('results').getAttribute('data-period'),'prefer')
  assert.doesNotMatch(await ui('results').innerText(),/有多篇文章符合线索|哪个站点/,
    '两处同文中只有甲站符合上周线索，不能沿用第一页的并列提示')
  assert.equal(await at(),oldAt)
  assert.equal(Number(await ui('card').last().getAttribute('data-at')),Date.UTC(2026,11,29,1))
  assert.equal(await card.getByTestId('quote').innerText(),original[1])
  assert.equal(await ui('version').count(),0)
  await card.getByTestId('context').click()
  await ui('context-panel').waitFor()
  assert.deepEqual(await paragraphs(ui('context-panel')),original.map((p,i) => [i,p]))
  await card.getByTestId('history').click()
  const ref = ui('reference')
  assert.equal(Number(await ref.getAttribute('data-at')),newAt)
  assert.deepEqual(await paragraphs(ref),[[1,revised]])
  assert.deepEqual(await paragraphs(ui('selected')),[[1,original[1]]])
  assert.match(await ref.innerText(),/只读参考/)
  assert.equal(await ref.locator('a,button').count(),0)
  await capture(app,'reference')
  await open(alpha(17),oldAt,[original[0],revised,original[2]])
  await click('previous-page')
  await ui('next-page').waitFor()
  assert.deepEqual(await urls(),first)
  await click('next-page')
  await ui('previous-page').waitFor()
  assert.equal(await at(),oldAt)
  assert.ok(await card.getByTestId('open').isDisabled(),'翻页不能恢复已用凭据')
  assert.equal(await queries(),1,'翻页和展开不能重发查询')
  await holdEvidence('page','previous-page')
  await ui('site-filter').selectOption('beta.test')
  await ui('card').first().waitFor({state:'detached'})
  await deliver()
  await app.locator('[data-testid="card"][data-url="https://beta.test/articles/42"]:only-of-type').waitFor()
  assert.equal(await ui('previous-page').count(),0)
  assert.equal(await ui('next-page').count(),0)
  assert.equal(await ui('reference').count(),0)
  await checkPopup(args)

  assert.deepEqual(await search('蓝杉九四七','all'),[], '排除页不能进入结果')
  assert.deepEqual(await search('“长期记忆” “短期缓存”'),[])
  await ui('no-match').waitFor()
  assert.equal((await search('只查上周 “图二把长期记忆分为三类”')).length,1)
  assert.equal(await at(),oldAt)
  await click('history')
  await ui('history-panel').waitFor()
  assert.equal(await ref.count(),0)
  assert.doesNotMatch(await ui('results').innerText(),/短期缓存|12\/29|beta\.test/)
  assert.deepEqual((await search('只查上周图二')).map(c => c.url),[alpha(33),alpha(24),alpha(17)])
  assert.equal(await ui('next-page').count(),0, '本周另外两处不得影响上周的页数')
  await search('“具体经历”','week')
  await click('context')
  await ui('context-panel').waitFor()
  assert.deepEqual(await paragraphs(ui('context-panel')),[[1,original[1]],[2,original[2]]])

  // Same first paragraph, different second paragraphs. The middle visit has
  // two distinct neighbours, even though both share a stored text version.
  const tide = ['潮间带观察笔记。','白鹭停在礁石上。']
  const last = Date.UTC(2026,11,29,3)
  const middle = Date.UTC(2026,11,29,0)
  assert.deepEqual((await search('潮间带')).map(c => c.url),[alpha(91)])
  assert.equal(await at(),last)
  await click('context')
  await ui('context-panel').waitFor()
  assert.deepEqual(await paragraphs(ui('context-panel')),[[0,tide[0]],[1,tide[1]]])
  await ui('version').last().click()
  assert.equal(await at(),middle)
  await click('history')
  await ui('history-panel').waitFor()
  assert.deepEqual(await ref.evaluateAll(nodes => nodes.map(n => Number(n.dataset.at)).sort()),
    [Date.UTC(2026,11,28,23),last])
  for (const item of await ref.all()) assert.deepEqual(await paragraphs(item),[[1,tide[1]]])
  assert.match(await ui('history-panel').innerText(),/退潮后露出一片贝壳/)
  await open(alpha(91),middle,tide)
  await ui('version').first().click()
  assert.equal(await at(),last)
  assert.equal(Number(await ui('landing').getAttribute('data-at')),middle)
  assert.match(await ui('landing').innerText(),/本次列表第 2 版/)
  await open(alpha(91),last,tide,tide[0])

  // Exactly 40,000 characters of article text. No truncation or accidental
  // spill of the fourth paragraph into either the result or its expansion.
  await search('“陶轮铭文” “泥泥”')
  await click('context')
  await ui('context-panel').waitFor()
  assert.deepEqual(await paragraphs(ui('context-panel')),[
    [0,'泥'.repeat(2000)],[1,'陶轮铭文' + '纹'.repeat(1995) + '末'],[2,'釉'.repeat(2000)]])
  assert.match(await ui('context-panel').innerText(),/同版引文/)
  assert.doesNotMatch(await ui('results').innerText(),/瓷/)
  assert.equal(await app.evaluate(() => document.documentElement.scrollWidth > innerWidth),false)
  assert.deepEqual(await worker.evaluate(() => globalThis.labCounts),{extracted:15,sent:15},
    '12 次前台记录和 3 次点击核实。展开本地证据不应读取网站')
  await expectCount('alpha.test',11)
  await expectCount('beta.test',1)
  await search('潮间带')
  await holdEvidence('history','history')
  await click('settings')
  await click('forget-all')
  await click('confirm')
  await deliver()
  await expectCount('alpha.test',0)
  await expectCount('beta.test',0)
  await click('recall')
  assert.equal(await ui('history-panel').count(),0)
  assert.deepEqual(await search(plan.query),[])
  await ui('no-match').waitFor()
  assert.equal(await ui('next-page').count(),0)
  assert.deepEqual(site.opened,[])
}
