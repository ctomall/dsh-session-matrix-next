import { createHash } from 'node:crypto'

/** Project-root file that carries the managed Session Matrix constraints. */
export const CONSTRAINT_FILE_NAME = 'AGENTS.md'
export const CONSTRAINT_BLOCK_FORMAT = 'session-matrix-constraints/1'
const BEGIN_PREFIX = '<!-- session-matrix:constraints:begin'
const END_PREFIX = '<!-- session-matrix:constraints:end'
const END_MARKER = '<!-- session-matrix:constraints:end -->'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stableStringify(value) {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map(key => JSON.stringify(key) + ':' + stableStringify(value[key]))
      .join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

function occurrenceCount(text, needle) {
  let count = 0
  let index = 0
  while (true) {
    const found = text.indexOf(needle, index)
    if (found === -1) return count
    count += 1
    index = found + needle.length
  }
}

function markerEnd(text, start) {
  const end = text.indexOf('-->', start)
  return end === -1 ? -1 : end + 3
}

function locateConstraintBlock(text) {
  if (typeof text !== 'string') throw new TypeError('约束文件内容必须是字符串。')
  const beginCount = occurrenceCount(text, BEGIN_PREFIX)
  const endCount = occurrenceCount(text, END_PREFIX)
  if (beginCount === 0 && endCount === 0) {
    return { present: false, malformed: false, leadNewlines: 0 }
  }
  if (beginCount !== 1 || endCount !== 1) {
    return {
      present: true,
      malformed: true,
      leadNewlines: 0,
      error: 'AGENTS.md 中的会话矩阵约束块标记不完整或重复。',
    }
  }
  const beginIndex = text.indexOf(BEGIN_PREFIX)
  const beginMarkerEnd = markerEnd(text, beginIndex)
  const endIndex = text.indexOf(END_PREFIX)
  const endMarkerEnd = markerEnd(text, endIndex)
  if (
    beginIndex === -1
    || beginMarkerEnd === -1
    || endIndex === -1
    || endMarkerEnd === -1
    || endIndex < beginMarkerEnd
  ) {
    return {
      present: true,
      malformed: true,
      leadNewlines: 0,
      error: 'AGENTS.md 中的会话矩阵约束块标记顺序无效。',
    }
  }
  const beginMarker = text.slice(beginIndex, beginMarkerEnd)
  const lead = /lead-newlines\s*=\s*["']([0-2])["']/i.exec(beginMarker)
  return {
    present: true,
    malformed: false,
    beginIndex,
    beginMarkerEnd,
    endIndex,
    endMarkerEnd,
    leadNewlines: lead === null ? 0 : Number(lead[1]),
  }
}

function extractJsonText(inner) {
  const jsonFence = /```json[ \t]*\r?\n([\s\S]*?)\r?\n```/i.exec(inner)
  if (jsonFence !== null) return jsonFence[1].trim()
  const anyFence = /```[ \t]*\r?\n([\s\S]*?)\r?\n```/.exec(inner)
  if (anyFence !== null) return anyFence[1].trim()
  const trimmed = inner.trim()
  return trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : null
}

function normalizeBlockJson(parsed) {
  if (Array.isArray(parsed)) return parsed
  if (!isPlainObject(parsed)) {
    throw new Error('约束块 JSON 顶层必须是包含 constraints 数组的对象。')
  }
  const unknown = Object.keys(parsed).filter(key => key !== 'format' && key !== 'constraints')
  if (unknown.length > 0) {
    throw new Error('约束块 JSON 包含不支持的字段：' + unknown.join(', '))
  }
  if (parsed.format !== undefined && parsed.format !== CONSTRAINT_BLOCK_FORMAT) {
    throw new Error('约束块 format 必须是 ' + CONSTRAINT_BLOCK_FORMAT + '。')
  }
  if (!Array.isArray(parsed.constraints)) {
    throw new Error('约束块 JSON 的 constraints 必须是数组。')
  }
  return parsed.constraints
}

/**
 * Locate and parse the managed constraint block inside AGENTS.md. The rest of
 * the document is never interpreted here; only the marked JSON block is read.
 */
export function parseConstraintDocument(text) {
  const location = locateConstraintBlock(text)
  if (!location.present) return { present: false, constraints: null, jsonText: null, error: null }
  if (location.malformed) {
    return { present: true, constraints: null, jsonText: null, error: location.error }
  }
  const inner = text.slice(location.beginMarkerEnd, location.endIndex)
  const jsonText = extractJsonText(inner)
  if (jsonText === null) {
    return {
      present: true,
      constraints: null,
      jsonText: null,
      error: 'AGENTS.md 约束块中未找到约束 JSON。',
      location,
    }
  }
  let parsed
  try {
    parsed = JSON.parse(jsonText)
  } catch (error) {
    return {
      present: true,
      constraints: null,
      jsonText,
      error: 'AGENTS.md 约束块 JSON 解析失败：' + (error?.message ?? String(error)),
      location,
    }
  }
  try {
    return {
      present: true,
      constraints: normalizeBlockJson(parsed),
      jsonText,
      error: null,
      location,
    }
  } catch (error) {
    return {
      present: true,
      constraints: null,
      jsonText,
      error: 'AGENTS.md 约束块格式无效：' + (error?.message ?? String(error)),
      location,
    }
  }
}

/** True whenever any managed marker exists, including malformed blocks. */
export function hasConstraintBlock(text) {
  const location = locateConstraintBlock(text)
  return location.present
}

/** Extract only the editable JSON text from the managed block. */
export function extractConstraintJsonText(text) {
  const parsed = parseConstraintDocument(text)
  if (parsed.present && typeof parsed.jsonText === 'string' && parsed.jsonText.length > 0) {
    return parsed.jsonText
  }
  if (!parsed.present) return null
  const location = locateConstraintBlock(text)
  if (location.malformed) return null
  return extractJsonText(text.slice(location.beginMarkerEnd, location.endIndex))
}

export function formatConstraintJson(constraints) {
  return JSON.stringify({ format: CONSTRAINT_BLOCK_FORMAT, constraints }, null, 2)
}

/**
 * Serialize the complete managed section. `leadNewlines` records how many line
 * breaks the writer added immediately before the begin marker so hashing the
 * document can remove exactly what the block insertion added.
 */
export function formatConstraintBlock(constraints, { leadNewlines = 0 } = {}) {
  const marker = leadNewlines > 0
    ? `${BEGIN_PREFIX} lead-newlines="${leadNewlines}" -->`
    : `${BEGIN_PREFIX} -->`
  return [
    marker,
    '## 会话矩阵项目约束',
    '',
    '此块由会话矩阵插件读写；修改 AGENTS.md 其他正文不会影响约束。',
    '',
    '```json',
    formatConstraintJson(constraints),
    '```',
    END_MARKER,
  ].join('\n')
}

/**
 * Insert or replace the managed block while preserving all other document
 * text and its surrounding line breaks.
 */
export function upsertConstraintBlock(text, constraints) {
  if (typeof text !== 'string') throw new TypeError('约束文件内容必须是字符串。')
  const location = locateConstraintBlock(text)
  if (location.present && location.malformed) {
    const error = new Error(location.error)
    error.code = 'constraint_file_malformed'
    throw error
  }
  if (location.present) {
    const block = formatConstraintBlock(constraints, { leadNewlines: location.leadNewlines })
    const next = text.slice(0, location.beginIndex) + block + text.slice(location.endMarkerEnd)
    return {
      text: next,
      changed: next !== text,
      hadBlock: true,
      leadNewlines: location.leadNewlines,
    }
  }
  const leadNewlines = text.length === 0
    ? 0
    : text.endsWith('\n\n')
      ? 0
      : text.endsWith('\n')
        ? 1
        : 2
  const block = formatConstraintBlock(constraints, { leadNewlines })
  const next = text + '\n'.repeat(leadNewlines) + block + '\n'
  return { text: next, changed: true, hadBlock: false, leadNewlines }
}

/**
 * Return document text outside the managed block. Used for guideline docRef
 * hashing so a document that contains its own constraint block does not create
 * a self-invalidating hash.
 */
export function stripConstraintBlock(text) {
  if (typeof text !== 'string') return ''
  const location = locateConstraintBlock(text)
  if (!location.present || location.malformed) return text
  let start = location.beginIndex
  for (let index = 0; index < location.leadNewlines; index += 1) {
    if (start > 0 && text[start - 1] === '\n') start -= 1
    else break
  }
  let end = location.endMarkerEnd
  if (text[end] === '\n') end += 1
  return text.slice(0, start) + text.slice(end)
}

/**
 * Give every constraint in a file/raw payload a deterministic ID when it lacks
 * one. Explicit IDs are preserved; duplicate explicit IDs are left for the
 * domain reducer to reject.
 */
export function assignConstraintIds(constraints) {
  if (!Array.isArray(constraints)) return constraints
  const used = new Set()
  for (const entry of constraints) {
    if (!isPlainObject(entry)) continue
    if (typeof entry.id === 'string' && entry.id.trim().length > 0) used.add(entry.id)
  }
  return constraints.map((entry, index) => {
    if (!isPlainObject(entry)) return entry
    if (typeof entry.id === 'string' && entry.id.trim().length > 0) return entry
    const base = 'constraint_file_'
      + createHash('sha256')
        .update(String(index))
        .update('\u0000')
        .update(stableStringify(entry))
        .digest('hex')
        .slice(0, 20)
    let candidate = base
    let suffix = 1
    while (used.has(candidate)) {
      suffix += 1
      candidate = base + '_' + suffix
    }
    used.add(candidate)
    return { ...entry, id: candidate }
  })
}

export { stableStringify as stableConstraintStringify }
