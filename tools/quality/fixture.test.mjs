import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from 'yaml'

// 仅核对出题底稿与示例。被测程序不得导入此文件或读取隐藏标签。
const read = path => readFileSync(new URL('../../docs/' + path, import.meta.url), 'utf8')
const base = parse(read('evaluation/fixture.yaml'))
const bilingual = base.cross_language
const [start, end] = base.previous_week.map(Date.parse)
const now = Date.parse(base.query_at)

test('各题独立，访问有先后、页面存在、地址仅限隔离测试站点', () => {
  assert.ok(start < end && end <= now)
  for (const { pages, visits, revision } of [base, bilingual]) {
    const seen = new Set()
    let last = -Infinity
    for (const event of revision ? [...visits, revision] : visits) {
      const { id, at, page, state } = event
      assert.ok(id && !seen.has(id), '重复或缺少事件编号 ' + id)
      seen.add(id)
      assert.ok(Date.parse(at) >= last && Date.parse(at) < now, id)
      last = Date.parse(at)
      assert.ok(Object.hasOwn(pages, page), id)
      const path = state === 'foreground' ? 'articles' : 'account'
      assert.ok(['foreground', 'excluded'].includes(state), id)
      assert.match(pages[page].url, new RegExp('^https://(alpha|beta)[.]test/' + path + '/[0-9]+$'), id)
    }
  }
})

for (const [name, data, visit, page] of [['Q01', base, 'v1', 'A1'], ['D09', bilingual, 'v6', 'E1']]) {
  test(name + ' 的独立答案指向上周的前台事件和正确版本原段', () => {
    assert.deepEqual(data.hidden.intended, { visit, page, paragraph: 'p2' })
    const event = data.visits.find(item => item.id === visit)
    assert.equal(event.page, page)
    assert.equal(event.state, 'foreground')
    assert.ok(start <= Date.parse(event.at) && Date.parse(event.at) < end)
    assert.ok(data.pages[page].p2.trim())
  })
}

test('同文异址、同址改稿、排除页和跨语言干扰项仍能区分错误答案', () => {
  const { A1, A2, B1 } = base.pages
  assert.equal(base.hidden.repost, 'B1')
  assert.notEqual(A1.url, B1.url)
  assert.equal(A1.p2, B1.p2)
  assert.equal(A1.url, A2.url)
  assert.notEqual(A1.p2, A2.p2)
  assert.equal(base.revision.page, 'A2')
  assert.ok(Date.parse(base.revision.at) >= end)
  assert.ok(base.visits.some(v => v.page === 'X1' && v.state === 'excluded'))
  assert.ok(bilingual.visits.some(v => v.page === 'F1' && Date.parse(v.at) >= end))
  for (const term of bilingual.hidden.scripted_terms) {
    assert.ok(bilingual.pages.E1.p2.toLowerCase().includes(term))
    assert.ok(!bilingual.query.toLowerCase().includes(term))
  }
})

test('平台示例的时间、短引文与引用顺序同 Q01 底稿相符', () => {
  const section = read('integrations/agentflow.md').split('## 一对可用于审查的合成消息')[1].split('\n## ')[0]
  const blocks = [...section.matchAll(/^```json\r?\n([\s\S]*?)^```/gm)]
  const [input, report] = blocks.map(match => JSON.parse(match[1]))
  assert.equal(report.request, input.request)
  assert.deepEqual(report.checks.map(row => row.key), ['e1', 'e2'])
  assert.deepEqual(input.evidence.map(row => row.key), ['e1', 'e2'])
  for (const [i, id, page] of [[0, 'v1', 'A1'], [1, 'v4', 'B1']]) {
    const event = base.visits.find(item => item.id === id)
    const evidence = input.evidence[i]
    assert.equal(event.page, page)
    assert.equal(evidence.event, event.state)
    assert.equal(evidence.quote, base.pages[page].p2)
    assert.equal(evidence.within, start <= Date.parse(event.at) && Date.parse(event.at) < end)
    assert.equal(evidence.within, i === 0)
    assert.equal(report.checks[i].reason, i === 0 ? 'text_and_time' : 'text_only')
  }
})
