import test from 'node:test'
import assert from 'node:assert/strict'
import {score} from './comparison.mjs'

test('集合命中保留顺序，漏页、重复、改稿混答和意外地址都不能过关', () => {
  const a = 'https://alpha.test/articles/17'
  const b = 'https://beta.test/articles/42'
  assert.deepEqual(score([b,a],17,'AB'),{ms:17,order:'BA',correct:true})
  for (const urls of [[a],[a,a,b],[]]) assert.equal(score(urls,5,'AB').correct,false)
  assert.equal(score([a],7,'').correct,false)
  assert.equal(score([],8,'').correct,true)
  assert.throws(() => score([b + '?unexpected'],12,'B'),/试验外/)
})
