const TOOL_METHODS = ['register', 'restrict', 'guard']

/**
 * Adapter over a scoped DSH tools service, for example agent.ctx.tools.
 * Scope ownership stays with the caller; this class only forwards and returns
 * the exact disposers DSH provides.
 */
export class DshToolsAdapter {
  constructor(tools) {
    if (tools === null || typeof tools !== 'object') {
      throw new TypeError('DshToolsAdapter 需要 tools 服务。')
    }
    for (const method of TOOL_METHODS) {
      if (typeof tools[method] !== 'function') throw new TypeError('tools 缺少方法：' + method)
    }
    this.tools = tools
  }

  register(tool) {
    return this.tools.register(tool)
  }

  restrict(filter) {
    return this.tools.restrict(filter)
  }

  guard(guard) {
    return this.tools.guard(guard)
  }
}
