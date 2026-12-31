/**
 * Adapter over DSH tokenMeter. The caller passes the live Session object,
 * exactly as the service expects; no estimates are invented here when the
 * source fields are absent.
 */
export class DshTokenMeterAdapter {
  constructor(tokenMeter) {
    if (tokenMeter === null || typeof tokenMeter !== 'object' || typeof tokenMeter.contextPressure !== 'function') {
      throw new TypeError('DshTokenMeterAdapter 需要 tokenMeter.contextPressure 服务。')
    }
    this.tokenMeter = tokenMeter
  }

  contextPressure(session) {
    return this.tokenMeter.contextPressure(session)
  }
}
