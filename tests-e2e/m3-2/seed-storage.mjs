import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { buildScaleAggregate, buildScaleStorageDocument } from '../../tests-support/scale-fixture.mjs'

const target = process.argv[2]
if (typeof target !== 'string' || target.trim().length === 0) {
  throw new Error('usage: node tests-e2e/m3-2/seed-storage.mjs <dsh-session-matrix-next-core.json>')
}
const output = resolve(target)
const items = Number(process.env.SMN_M32_ITEMS || 2000)
const events = Number(process.env.SMN_M32_EVENTS || 100_000)
const eventMaxEvents = Number(process.env.SMN_M32_EVENT_MAX || 20_000)
const startedAt = performance.now()
const fixture = buildScaleAggregate({
  projectId: 'project_default',
  projectName: '默认项目',
  items,
  events,
  eventMaxEvents,
})
const document = buildScaleStorageDocument(fixture.aggregate)
await mkdir(dirname(output), { recursive: true })
await writeFile(output, JSON.stringify(document), 'utf8')
console.log(JSON.stringify({
  output,
  unit: document.unit.name,
  tableKey: Object.keys(document.tables.projects)[0],
  buildMs: Math.round(performance.now() - startedAt),
  ...fixture.meta,
}, null, 2))
