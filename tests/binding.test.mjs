import assert from 'node:assert/strict'
import test from 'node:test'
import { scenario } from './scenarios.mjs'
import { bindCards } from './binding.mjs'

function record(name, ids) {
  const plan = name === 'Q17b' ? scenario('Q17',{swapped:false}) : scenario(name)
  const observed = plan.visits.filter(v => v.page !== 'X1').map(v => {
    const { url, title, p1, p2 } = plan.pages[v.page]
    return { event:v.id, version:v.page, at:v.at, url, title, paragraphs:[p1,p2], foreground:true }
  })
  const cards = ids.map(id => {
    const {url,at,title,paragraphs} = observed.find(v => v.event === id)
    return {url,at,title,quote:paragraphs[1]}
  })
  return { name, plan, cards, observed, authorized:true,
    period: ['Q00','Q02'].includes(name) || ids.length === 1 ? 'week' : 'prefer' }
}

test('首日上周零候选，Q02 只能引用历史版本，Q17 两个时序分别核对每张卡', () => {
  assert.deepEqual(bindCards(record('Q00',[])),[])
  const old = bindCards(record('Q02',['v1']))
  assert.equal(old[0].version,'A1')
  assert.equal(old[0].paragraph,'p2')
  for (const [name,order] of [['Q17',['v4','v1','v0']],['Q17b',['v1','v4','v0']]]) {
    const cards = bindCards(record(name,order))
    assert.deepEqual(cards.map(c => c.event),order)
    assert.deepEqual(cards.map(c => c.within),[true,false,false])
    assert.deepEqual(bindCards(record(name,order.slice(0,1))),[cards[0]])
  }
})

test('两路都漏卡、同句错站、错时序、假标签或借用同址新版，一律不能出站', () => {
  const both = record('Q01',['v1','v4'])
  assert.equal(bindCards(both).length,2)
  const invalid = [
    input => input.cards.pop(),
    input => input.cards.reverse(),
    input => { input.cards[1].url = input.cards[0].url },
    input => { input.observed[0].event = 'v4' },
    input => { input.observed[0].version = 'A2' },
    input => { input.plan.queryAt += 1 },
    input => { input.plan.previousWeek[1] += 1 },
    input => { input.plan.grantAt += 1 },
    input => { input.period = 'week' }
  ]
  for (const change of invalid) {
    const wrong = structuredClone(both)
    change(wrong)
    assert.throws(() => bindCards(wrong))
  }
  assert.throws(() => bindCards(record('Q02',['v5'])))
})

test('授权中断、非前台、同毫秒歧义、标题回退、缺段、摘录截断或重复段均拒绝', () => {
  const mutations = [
    r => { r.authorized = false },
    r => { r.observed[0].foreground = false },
    r => r.observed.push({...r.observed[0],event:'another'}),
    r => { r.cards[0].quote = r.cards[0].title },
    r => r.observed[0].paragraphs.pop(),
    r => { r.cards[0].quote = r.cards[0].quote.slice(0,-1) },
    r => r.observed[0].paragraphs.push(r.cards[0].quote),
    r => { r.cards[0].quote = r.observed[0].paragraphs[1] = '示'.repeat(301) },
    r => { r.cards[0].key = 'not-for-export' }
  ]
  for (const change of mutations) {
    const input = record('Q01',['v1','v4'])
    change(input)
    assert.throws(() => bindCards(input))
  }
})
