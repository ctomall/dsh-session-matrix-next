import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import {
  chmod,
  lstat,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CONSTRAINT_FILE_NAME } from '../domain/constraint-file.js'

function fileError(code, message, extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

/**
 * Safe read, atomic write and root-directory watch for the managed
 * `AGENTS.md` constraint file. Symlinks and directories are rejected instead
 * of followed so a project cannot make the plugin read or replace files
 * outside its root.
 */
export class ConstraintFileAdapter {
  constructor(rootPath) {
    this.rootPath = typeof rootPath === 'string' ? rootPath.trim() : ''
  }

  async resolveRoot() {
    if (this.rootPath.length === 0) {
      return { ok: false, code: 'constraint_file_unavailable', message: '项目目录为空，无法读取约束文件。' }
    }
    let realRoot
    try {
      realRoot = await realpath(this.rootPath)
      const info = await stat(realRoot)
      if (!info.isDirectory()) {
        return { ok: false, code: 'constraint_file_unavailable', message: '项目目录不存在或不是目录。' }
      }
    } catch {
      return { ok: false, code: 'constraint_file_unavailable', message: '项目目录不存在或不可访问。' }
    }
    return { ok: true, realRoot, filePath: join(realRoot, CONSTRAINT_FILE_NAME) }
  }

  async read() {
    const root = await this.resolveRoot()
    if (!root.ok) {
      return {
        available: false,
        exists: false,
        text: null,
        readOnly: true,
        error: { code: root.code, message: root.message },
      }
    }
    let info
    try {
      info = await lstat(root.filePath)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { available: true, exists: false, text: null, readOnly: false, error: null }
      }
      return {
        available: true,
        exists: false,
        text: null,
        readOnly: true,
        error: { code: 'constraint_file_unreadable', message: '无法读取 AGENTS.md：' + (error?.message ?? String(error)) },
      }
    }
    if (info.isSymbolicLink()) {
      return {
        available: true,
        exists: true,
        text: null,
        readOnly: true,
        error: { code: 'constraint_file_symlink', message: 'AGENTS.md 是符号链接，拒绝读取或写入。' },
      }
    }
    if (!info.isFile()) {
      return {
        available: true,
        exists: true,
        text: null,
        readOnly: true,
        error: { code: 'constraint_file_not_file', message: 'AGENTS.md 不是普通文件。' },
      }
    }
    try {
      const bytes = await readFile(root.filePath)
      return {
        available: true,
        exists: true,
        text: bytes.toString('utf8'),
        readOnly: (info.mode & 0o222) === 0,
        error: null,
      }
    } catch (error) {
      return {
        available: true,
        exists: true,
        text: null,
        readOnly: true,
        error: { code: 'constraint_file_unreadable', message: '无法读取 AGENTS.md：' + (error?.message ?? String(error)) },
      }
    }
  }

  async write(text) {
    if (typeof text !== 'string') throw new TypeError('约束文件内容必须是字符串。')
    const root = await this.resolveRoot()
    if (!root.ok) throw fileError(root.code, root.message)
    let existingMode = 0o644
    try {
      const info = await lstat(root.filePath)
      if (info.isSymbolicLink()) {
        throw fileError('constraint_file_symlink', 'AGENTS.md 是符号链接，拒绝写入。')
      }
      if (!info.isFile()) {
        throw fileError('constraint_file_not_file', 'AGENTS.md 不是普通文件，拒绝写入。')
      }
      if ((info.mode & 0o222) === 0) {
        throw fileError('constraint_file_read_only', 'AGENTS.md 是只读文件，拒绝写入。')
      }
      existingMode = info.mode & 0o777
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const directory = dirname(root.filePath)
    const temporary = join(
      directory,
      '.' + CONSTRAINT_FILE_NAME + '.' + randomUUID().replaceAll('-', '').slice(0, 12) + '.tmp',
    )
    let handle = null
    try {
      handle = await open(temporary, 'wx', existingMode)
      await handle.writeFile(text, 'utf8')
      await handle.sync()
      await handle.close()
      handle = null
      await chmod(temporary, existingMode)
      await rename(temporary, root.filePath)
    } catch (error) {
      if (handle !== null) {
        await handle.close().catch(() => {})
      }
      await unlink(temporary).catch(() => {})
      if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') {
        throw fileError('constraint_file_read_only', '项目目录或 AGENTS.md 不可写。', { cause: error })
      }
      if (typeof error?.code === 'string') throw error
      throw fileError('constraint_file_write_failed', '写入 AGENTS.md 失败：' + (error?.message ?? String(error)))
    }
  }

  async remove() {
    const root = await this.resolveRoot()
    if (!root.ok) throw fileError(root.code, root.message)
    try {
      const info = await lstat(root.filePath)
      if (info.isSymbolicLink() || !info.isFile()) {
        throw fileError('constraint_file_not_file', 'AGENTS.md 不是普通文件，拒绝删除。')
      }
      await unlink(root.filePath)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
  }

  /**
   * Watch the project root for changes to AGENTS.md. Returns null when the
   * root is unavailable or the platform cannot watch it; file state still
   * updates on the next explicit read.
   */
  async watchRoot(listener, onError) {
    const root = await this.resolveRoot()
    if (!root.ok) return null
    try {
      const watcher = watch(root.realRoot, { persistent: false }, (eventType, filename) => {
        if (filename === null || filename === undefined) {
          listener(eventType, null)
          return
        }
        if (String(filename) === CONSTRAINT_FILE_NAME) listener(eventType, CONSTRAINT_FILE_NAME)
      })
      watcher.on('error', error => {
        if (typeof onError === 'function') onError(error)
      })
      watcher.unref?.()
      return watcher
    } catch {
      return null
    }
  }
}
