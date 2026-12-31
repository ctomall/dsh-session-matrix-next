import { appendFileSync, mkdirSync } from 'node:fs'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'

export const CRASH_POINTS = Object.freeze(['before-write', 'after-temp', 'after-rename'])

function assertKey(key) {
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new TypeError('存储键必须是非空字符串。')
  }
}

/**
 * Test-only storage with the same atomic replacement shape as DSH's JSON
 * backend: write a sibling temp file, fsync it, rename over the target, then
 * fsync the directory on POSIX. It can terminate its own process at named
 * points so a real SIGKILL can be injected before, during, or after the
 * durable replacement.
 */
export class AtomicFileStorage {
  constructor({ file, crashAt = null, marker = null } = {}) {
    if (typeof file !== 'string' || file.trim().length === 0) {
      throw new TypeError('AtomicFileStorage 需要 file。')
    }
    if (crashAt !== null && !CRASH_POINTS.includes(crashAt)) {
      throw new TypeError('未知 crashAt：' + crashAt)
    }
    if (marker !== null && typeof marker !== 'string') {
      throw new TypeError('marker 必须是文件路径或 null。')
    }
    this.file = resolve(file)
    this.crashAt = crashAt
    this.marker = marker === null ? null : resolve(marker)
  }

  async read(key) {
    assertKey(key)
    try {
      return JSON.parse(await readFile(this.file, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
  }

  async write(key, value) {
    assertKey(key)
    this.crash('before-write')
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = join(dirname(this.file), '.' + randomUUID() + '.tmp')
    try {
      const handle = await open(tmp, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (this.crashAt === 'after-temp') this.crash('after-temp')
      await rename(tmp, this.file)
      await syncDirectory(dirname(this.file))
      if (this.crashAt === 'after-rename') this.crash('after-rename')
    } catch (error) {
      await rm(tmp, { force: true })
      throw error
    }
  }

  crash(stage) {
    if (this.crashAt !== stage) return
    if (this.marker !== null) {
      mkdirSync(dirname(this.marker), { recursive: true })
      appendFileSync(this.marker, JSON.stringify({
        stage,
        at: new Date().toISOString(),
        pid: process.pid,
      }) + '\n')
    }
    process.kill(process.pid, 'SIGKILL')
  }
}

async function syncDirectory(path) {
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
