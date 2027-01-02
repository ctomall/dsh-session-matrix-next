import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assignConstraintIds,
  extractConstraintJsonText,
  formatConstraintBlock,
  formatConstraintJson,
  hasConstraintBlock,
  parseConstraintDocument,
  stripConstraintBlock,
  upsertConstraintBlock,
} from '../host/domain/constraint-file.js'

const sample = [
  {
    id: 'c1',
    type: 'guideline',
    title: '读取规范',
    description: '',
    enabled: true,
    reviewRequired: false,
    scope: { roles: [], paths: [], actions: [], taskTypes: [] },
    docRef: { path: 'AGENTS.md', hash: null },
  },
]

test('constraint block round-trips while preserving surrounding document text', () => {
  for (const original of ['', '# Title\n', '# Title\n\n', '# Title', '# Title\n\n\n', 'lead\r\n\r\n']) {
    const inserted = upsertConstraintBlock(original, sample)
    assert.equal(stripConstraintBlock(inserted.text), original, JSON.stringify(original))
    assert.equal(hasConstraintBlock(inserted.text), true)
    const parsed = parseConstraintDocument(inserted.text)
    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.constraints, sample)
    assert.equal(parsed.jsonText, formatConstraintJson(sample))
  }
})

test('constraint block replacement keeps the lead-newline marker stable', () => {
  const first = upsertConstraintBlock('# Title\n', sample)
  const second = upsertConstraintBlock(first.text, [])
  assert.match(second.text, /lead-newlines="1"/)
  assert.deepEqual(parseConstraintDocument(second.text).constraints, [])
  assert.equal(stripConstraintBlock(second.text), '# Title\n')
  assert.equal(extractConstraintJsonText(second.text), formatConstraintJson([]))
})

test('constraint block parser accepts raw JSON and top-level arrays', () => {
  const raw = '<!-- session-matrix:constraints:begin -->\n```json\n' + formatConstraintJson(sample) + '\n```\n<!-- session-matrix:constraints:end -->'
  assert.deepEqual(parseConstraintDocument(raw).constraints, sample)
  const array = '<!-- session-matrix:constraints:begin -->\n' + JSON.stringify(sample) + '\n<!-- session-matrix:constraints:end -->'
  assert.deepEqual(parseConstraintDocument(array).constraints, sample)
  const bare = '<!-- session-matrix:constraints:begin -->\n' + JSON.stringify({ constraints: sample }) + '\n<!-- session-matrix:constraints:end -->'
  assert.deepEqual(parseConstraintDocument(bare).constraints, sample)
})

test('constraint block parser reports malformed markers, unknown fields, and invalid JSON', () => {
  const partial = '# Title\n<!-- session-matrix:constraints:begin -->\n'
  assert.equal(parseConstraintDocument(partial).present, true)
  assert.match(parseConstraintDocument(partial).error, /标记/)
  const unknown = '<!-- session-matrix:constraints:begin -->\n```json\n{"constraints":[],"extra":1}\n```\n<!-- session-matrix:constraints:end -->'
  assert.match(parseConstraintDocument(unknown).error, /不支持的字段/)
  const badFormat = '<!-- session-matrix:constraints:begin -->\n```json\n{"format":"other/1","constraints":[]}\n```\n<!-- session-matrix:constraints:end -->'
  assert.match(parseConstraintDocument(badFormat).error, /format/)
  const invalid = '<!-- session-matrix:constraints:begin -->\n```json\n{"constraints":[ }\n```\n<!-- session-matrix:constraints:end -->'
  assert.match(parseConstraintDocument(invalid).error, /JSON 解析失败/)
  const noJson = '<!-- session-matrix:constraints:begin -->\n## 只写标题\n<!-- session-matrix:constraints:end -->'
  assert.match(parseConstraintDocument(noJson).error, /未找到约束 JSON/)
  assert.throws(() => upsertConstraintBlock(partial, []), error => error.code === 'constraint_file_malformed')
})

test('constraint block text is stable and contains the marker language', () => {
  const block = formatConstraintBlock(sample, { leadNewlines: 2 })
  assert.match(block, /lead-newlines="2"/)
  assert.match(block, /```json/)
  assert.equal(block.split('\n').at(-1), '<!-- session-matrix:constraints:end -->')
})

test('missing constraint IDs are deterministic, unique, and explicit IDs are preserved', () => {
  const input = [
    { type: 'deny', title: 'A' },
    { type: 'deny', title: 'A' },
    { id: 'explicit', type: 'gate', title: 'B' },
    { type: 'require', title: 'C' },
  ]
  const first = assignConstraintIds(input)
  const second = assignConstraintIds(input)
  assert.deepEqual(first, second)
  assert.equal(first[0].id.startsWith('constraint_file_'), true)
  assert.notEqual(first[0].id, first[1].id)
  assert.equal(first[2].id, 'explicit')
  assert.equal(new Set(first.map(entry => entry.id)).size, first.length)
  assert.equal(first[0].id, assignConstraintIds([{ type: 'deny', title: 'A' }, { type: 'deny', title: 'A' }])[0].id)
})
