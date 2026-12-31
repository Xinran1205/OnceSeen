import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from './check.mjs'

function check(fixture) {
  return inspect(new Set(Object.keys(fixture)), name => fixture[name])
}

test('nested references, Chinese headings, duplicates, image and code example', () => {
  const result = check({
    'docs/a.md': '# 原文\n# 原文\n[重复](#原文-1)\n[首页][root]\n\n[root]: ../README.md#agent-搜索\n\n![图](x.png)\n\n```\n[x](no.md)\n```',
    'docs/x.png': '',
    'README.md': '# `Agent` 搜索'
  })
  assert.deepEqual(result, { markdown: 2, links: 3, skills: 0, errors: [] })
})

test('wrong case, missing fragment, outside tree and wrong skill name fail', () => {
  const result = check({
    'a.md': '[a](A.md) [b](#gone) [c](../b.md) [web](https://example.org)',
    'skills/test/SKILL.md': '---\nname: wrong\ndescription: example\n---\n'
  })
  assert.equal(result.errors.length, 4)
  for (const part of ['A.md', '#gone', '../b.md', 'SKILL.md']) {
    assert.ok(result.errors.some(line => line.includes(part)))
  }
})

test('duplicate YAML fixture keys cannot silently replace an earlier example', () => {
  const result = check({ 'fixture.yaml': 'a: first\na: second\n', 'ok.yml': 'a: 1\nb: 2\n' })
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /^fixture\.yaml /)
})
