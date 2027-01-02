import { z } from 'zod'

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(label + ' 必须是非空字符串。')
  }
}

/**
 * Adapter from a DSH storage-domain KV table to the storage port used by
 * CommitStore. Each read/write works on one key and one value; the DSH
 * backend owns atomic replacement.
 */
export class DshTableStorage {
  constructor(table) {
    if (table === null || typeof table !== 'object' || typeof table.get !== 'function' || typeof table.put !== 'function') {
      throw new TypeError('DshTableStorage 需要同时提供 get 与 put 的 DSH KV 表。')
    }
    this.table = table
  }

  async read(key) {
    requireNonEmptyString(key, '存储键')
    const value = this.table.get(key)
    return value === undefined ? undefined : structuredClone(value)
  }

  async write(key, value) {
    requireNonEmptyString(key, '存储键')
    await this.table.put(key, structuredClone(value))
  }

  async delete(key) {
    requireNonEmptyString(key, '存储键')
    if (typeof this.table.delete !== 'function') {
      throw new TypeError('DSH KV 表不支持 delete，无法删除键。')
    }
    await this.table.delete(key)
  }
}

/**
 * Open one DSH storage domain and expose its table as a CommitStore storage
 * port. The caller owns the returned handle and must call close().
 */
export async function openDshTableStorage(storageDomain, {
  domainName,
  version = 1,
  tableName = 'projects',
  layout,
} = {}) {
  if (storageDomain === null || typeof storageDomain !== 'object' || typeof storageDomain.open !== 'function') {
    throw new TypeError('openDshTableStorage 需要 DSH storageDomain 服务。')
  }
  requireNonEmptyString(domainName, 'domainName')
  requireNonEmptyString(tableName, 'tableName')
  if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('version 必须是正整数。')
  if (layout !== undefined && layout !== 'single' && layout !== 'per-record') {
    throw new TypeError('layout 只能是 single 或 per-record。')
  }
  const spec = {
    name: domainName,
    version,
    tables: {
      [tableName]: { valueSchema: z.any() },
    },
  }
  if (layout !== undefined) spec.layout = layout
  const domain = await storageDomain.open(spec)
  if (domain === null || typeof domain !== 'object' || typeof domain.table !== 'function' || typeof domain.close !== 'function') {
    throw new TypeError('storageDomain.open 返回的 domain 不符合预期。')
  }
  const table = domain.table(tableName)
  return {
    domain,
    table,
    storage: new DshTableStorage(table),
    close: () => domain.close(),
  }
}
