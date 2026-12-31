// Frozen questions and independent address labels. Never pass expected answers
// or the other arm's results into an extension. Preserve order for ranking.
import assert from 'node:assert/strict'

const labels = new Map([
  ['https://alpha.test/articles/17','A'],
  ['https://beta.test/articles/42','B'],
  ['https://alpha.test/articles/24','C'],
])
export const rounds = {
  initial: [
    ['title','给助手一段更长的过去','AB'],
    ['body','灰鹭五八','B'],
    ['prior','工作记忆的容量','C'],
    ['absent','量子传感器',''],
  ],
  shared: [
    ['caption','长期记忆','AB'],
    ['distinct','灰鹭五八','B'],
    ['distractor','工作记忆','C'],
    ['same','Agent','AB'],
    ['site','长期记忆','A','alpha.test'],
    ['absent','量子传感器',''],
  ],
  edited: [
    ['old','"长期记忆"','AB'],
    ['new','"短期缓存"','A'],
    ['mixed','"长期记忆" "短期缓存"',''],
  ],
}

export function score(urls, ms, expected) {
  assert.ok(urls.every(url => labels.has(url)), '对照中出现试验外的地址')
  const found = urls.map(url => labels.get(url))
  return {ms, order:found.join(''), correct:found.sort().join('') === expected}
}
