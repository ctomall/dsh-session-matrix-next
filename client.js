window.__ModuleLoader__.load({
  id: 'dsh-session-matrix-next',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const STATUS_LABEL = { todo: '待开始', doing: '进行中', done: '已完成' }
    const STATUS_NEXT = { todo: 'doing', doing: 'done', done: 'todo' }

    function apiUrl(path) {
      const page = new URL('./', window.location.href)
      const base = new URL('session-matrix-next/api', page).href.replace(/\/$/, '')
      return base + path
    }

    async function request(path, init = {}) {
      const headers = { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) }
      const response = await fetch(apiUrl(path), { credentials: 'same-origin', ...init, headers })
      let body = null
      try { body = await response.json() } catch {}
      if (!response.ok || !body?.ok) {
        const error = new Error(body?.error?.message ?? '请求失败（' + response.status + '）')
        error.code = body?.error?.code
        throw error
      }
      return body.data
    }

    function Icon({ size = 18 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 3.5, y: 3.5, width: 6.5, height: 6.5, rx: 1.4 }),
      h('rect', { x: 14, y: 3.5, width: 6.5, height: 6.5, rx: 1.4 }),
      h('rect', { x: 3.5, y: 14, width: 6.5, height: 6.5, rx: 1.4 }),
      h('path', { d: 'M14 17.2h4.2M16.1 14.2v6' }))
    }

    const CSS = `
      .smn-root { box-sizing: border-box; width: 100%; max-width: 1040px; margin: 0 auto; padding: 24px 28px 48px; color: var(--dsw-alias-label-primary); font-family: inherit; background: var(--dsw-alias-bg-base); }
      .smn-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .smn-head-copy { min-width: 0; flex: 1 1 420px; }
      .smn-eyebrow { margin-bottom: 4px; font-size: 10px; font-weight: 650; letter-spacing: .12em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
      .smn-title { margin: 0; font-size: 22px; font-weight: 680; line-height: 1.25; letter-spacing: .01em; }
      .smn-sub { max-width: 720px; margin: 5px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-head-side { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-version { display: inline-flex; align-items: center; padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; color: var(--dsw-alias-label-secondary); font-size: 11px; white-space: nowrap; }
      .smn-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; padding: 7px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.2; cursor: pointer; transition: background .15s ease, border-color .15s ease, color .15s ease; }
      .smn-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
      .smn-btn:disabled { opacity: .45; cursor: not-allowed; }
      .smn-btn.primary { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 58%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1)); font-weight: 650; }
      .smn-btn.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-2)); }
      .smn-btn.quiet { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
      .smn-btn.quiet:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); color: var(--dsw-alias-label-primary); }
      .smn-btn:focus-visible, .smn-input:focus-visible, .smn-status:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-update { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 14px; padding: 11px 13px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 58%, var(--dsw-alias-border-l1)); border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); color: var(--dsw-alias-label-primary); font-size: 12.5px; line-height: 1.5; }
      .smn-update-copy { flex: 1 1 300px; min-width: 0; }
      .smn-update-title { font-weight: 650; }
      .smn-update-note { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
      .smn-update-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-update .smn-btn.primary { border-color: var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-bg-base); }
      .smn-update.error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 58%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent); }
      .smn-update-note { overflow-wrap: anywhere; }
      .smn-notice, .smn-error { margin-top: 12px; padding: 9px 11px; border-radius: 9px; font-size: 12px; line-height: 1.45; }
      .smn-notice { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-border-l1)); color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, transparent); }
      .smn-error { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l1)); color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
      .smn-card { margin-top: 14px; padding: 15px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 13px; background: var(--dsw-alias-bg-layer-1); }
      .smn-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-card-title { margin: 0; font-size: 14px; line-height: 1.4; font-weight: 650; }
      .smn-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-goal-form { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; margin-top: 11px; }
      .smn-goal-form .smn-input { flex: 1 1 210px; min-width: 0; }
      .smn-goal-form .smn-input.note { flex: 1 1 260px; }
      .smn-input { box-sizing: border-box; width: 100%; min-height: 34px; padding: 8px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.35; }
      .smn-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: .85; }
      .smn-goal { margin-top: 12px; padding: 14px 16px 13px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 13px; background: var(--dsw-alias-bg-layer-1); }
      .smn-goal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .smn-goal-copy { min-width: 0; }
      .smn-goal-title { margin: 0; font-size: 15px; line-height: 1.4; font-weight: 650; overflow-wrap: anywhere; }
      .smn-goal-note { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-goal-progress { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11.5px; white-space: nowrap; }
      .smn-progress { height: 4px; margin-top: 10px; overflow: hidden; border-radius: 99px; background: var(--dsw-alias-bg-layer-2); }
      .smn-progress > span { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-state-success-primary); transition: width .2s ease; }
      .smn-task-list { margin: 11px 0 0; padding: 0; list-style: none; }
      .smn-task { display: flex; align-items: center; gap: 9px; min-width: 0; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-task-title { min-width: 0; flex: 1 1 auto; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-task-title.done { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
      .smn-status { flex: none; min-width: 64px; padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 10.5px; line-height: 1.2; cursor: pointer; }
      .smn-status:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
      .smn-status:disabled { opacity: .5; cursor: not-allowed; }
      .smn-status.doing { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l2)); color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .smn-status.done { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-border-l2)); color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, transparent); }
      .smn-task-form { display: flex; gap: 8px; margin-top: 10px; }
      .smn-task-form .smn-input { flex: 1 1 auto; min-width: 0; min-height: 32px; padding: 7px 8px; font-size: 12px; }
      .smn-task-form .smn-btn { min-height: 32px; flex: none; font-size: 12px; }
      .smn-empty { margin: 16px 0 0; padding: 18px 16px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-foot { margin-top: 16px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.55; }
      .smn-loading { margin-top: 18px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      @media (max-width: 640px) {
        .smn-root { padding: 18px 14px 36px; }
        .smn-title { font-size: 20px; }
        .smn-card, .smn-goal { padding: 13px 12px; }
        .smn-goal-head { flex-wrap: wrap; gap: 6px; }
        .smn-task { flex-wrap: wrap; gap: 6px 9px; }
        .smn-task-title { flex-basis: calc(100% - 80px); }
        .smn-task-form { flex-wrap: wrap; }
        .smn-task-form .smn-btn { width: 100%; }
      }
    `

    function GoalCard({ goal, tasks, busy, onAddTask, onCycleTask }) {
      const [text, setText] = useState('')
      const done = tasks.filter(task => task.status === 'done').length
      const total = tasks.length
      const percent = total ? Math.round((done / total) * 100) : 0

      async function submit(event) {
        event.preventDefault()
        const title = text.trim()
        if (!title) return
        setText('')
        await onAddTask(goal.id, title)
      }

      return h('section', { className: 'smn-goal', 'aria-label': '目标：' + goal.title },
        h('div', { className: 'smn-goal-head' },
          h('div', { className: 'smn-goal-copy' },
            h('h2', { className: 'smn-goal-title' }, goal.title),
            goal.note ? h('p', { className: 'smn-goal-note' }, goal.note) : null),
          h('span', { className: 'smn-goal-progress' }, done + ' / ' + total + ' 完成')),
        h('div', { className: 'smn-progress', 'aria-hidden': true }, h('span', { style: { width: percent + '%' } })),
        tasks.length
          ? h('ul', { className: 'smn-task-list' },
              tasks.map(task => h('li', { className: 'smn-task', key: task.id },
                h('button', {
                  type: 'button',
                  className: 'smn-status ' + task.status,
                  disabled: busy,
                  title: '点击切换任务状态',
                  'aria-label': task.title + '，当前' + STATUS_LABEL[task.status] + '，点击切换状态',
                  onClick: () => onCycleTask(task),
                }, STATUS_LABEL[task.status]),
                h('span', { className: 'smn-task-title ' + task.status }, task.title))))
          : h('p', { className: 'smn-muted' }, '这个目标还没有任务。先在下面添加第一条任务。'),
        h('form', { className: 'smn-task-form', onSubmit: submit },
          h('input', {
            className: 'smn-input',
            value: text,
            maxLength: 160,
            disabled: busy,
            placeholder: '给这个目标添加任务…',
            'aria-label': '给 ' + goal.title + ' 添加任务',
            onChange: event => setText(event.target.value),
          }),
          h('button', { className: 'smn-btn', type: 'submit', disabled: busy || !text.trim() }, '添加任务'))
      )
    }

    function MatrixNextPage() {
      const [state, setState] = useState(null)
      const [version, setVersion] = useState('')
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [goalTitle, setGoalTitle] = useState('')
      const [goalNote, setGoalNote] = useState('')
      const [update, setUpdate] = useState(null)
      const [updateBusy, setUpdateBusy] = useState(false)
      const [updateError, setUpdateError] = useState('')

      async function load() {
        setLoading(true)
        try {
          const data = await request('/bootstrap')
          setState(data.state)
          setVersion(data.version ?? '')
          setError('')
        } catch (failed) {
          setError(failed?.message ?? '读取目标/任务失败。')
        } finally {
          setLoading(false)
        }
      }

      async function checkUpdate(force = false) {
        try {
          setUpdate(await request('/update' + (force ? '?force=1' : '')))
          setUpdateError('')
        } catch (failed) {
          setUpdateError(failed?.message ?? '检查更新失败。')
        }
      }

      useEffect(() => {
        void load()
        void checkUpdate(false)
      }, [])

      useEffect(() => {
        if (!update?.inFlight) return undefined
        const timer = window.setInterval(() => { void checkUpdate(false) }, 2000)
        return () => window.clearInterval(timer)
      }, [update?.inFlight?.requestId])

      async function createGoal(event) {
        event.preventDefault()
        if (!goalTitle.trim() || busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/goals', { method: 'POST', body: JSON.stringify({ title: goalTitle, note: goalNote }) })
          setState(data.state)
          setGoalTitle('')
          setGoalNote('')
          setNotice('目标已创建。')
        } catch (failed) {
          setError(failed?.message ?? '创建目标失败。')
        } finally {
          setBusy(false)
        }
      }

      async function addTask(goalId, title) {
        if (busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/tasks', { method: 'POST', body: JSON.stringify({ goalId, title }) })
          setState(data.state)
        } catch (failed) {
          setError(failed?.message ?? '创建任务失败。')
        } finally {
          setBusy(false)
        }
      }

      async function cycleTask(task) {
        if (busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/tasks/status', {
            method: 'POST',
            body: JSON.stringify({ id: task.id, status: STATUS_NEXT[task.status] }),
          })
          setState(data.state)
        } catch (failed) {
          setError(failed?.message ?? '更新任务状态失败。')
        } finally {
          setBusy(false)
        }
      }

      async function startUpdate() {
        if (updateBusy) return
        setUpdateBusy(true)
        setUpdateError('')
        setNotice('')
        try {
          const data = await request('/update/apply', { method: 'POST' })
          setUpdate(data)
          setNotice('升级已开始。DSH 插件管理器正在替换插件，页面可能会重新加载。')
        } catch (failed) {
          setUpdateError(failed?.message ?? '启动升级失败。')
        } finally {
          setUpdateBusy(false)
        }
      }

      function renderUpdate() {
        if (updateError) {
          return h('div', { className: 'smn-update error', role: 'alert' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, '检查更新失败'),
              h('div', { className: 'smn-update-note' }, updateError)),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn', type: 'button', onClick: () => void checkUpdate(true), disabled: updateBusy }, '重试')))
        }
        if (!update) {
          return h('div', { className: 'smn-update', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, 'GitHub 更新'),
              h('div', { className: 'smn-update-note' }, '正在检查 GitHub 上的新版本…')),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '检查更新')))
        }
        if (update.inFlight) {
          return h('div', { className: 'smn-update', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, '正在升级到 v' + update.inFlight.targetVersion + '…'),
              h('div', { className: 'smn-update-note' }, 'DSH 插件管理器正在替换插件并尝试热加载；页面可能会重新加载。')),
            h('div', { className: 'smn-update-actions' },
              h('span', { className: 'smn-version' }, '升级中')))
        }
        if (update.lastUpdate) {
          const last = update.lastUpdate
          const applied = last.status === 'applied'
          const restart = last.status === 'restart-required'
          const failed = last.status === 'failed'
          return h('div', { className: 'smn-update' + (failed ? ' error' : ''), role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, failed ? '升级失败' : applied ? '已升级到 v' + last.targetVersion : restart ? '已安装 v' + last.targetVersion + '，需要重启 DSH' : '升级 ' + last.status),
              h('div', { className: 'smn-update-note' }, failed ? (last.error?.message ?? '请查看 DSH 插件管理器日志。') : applied ? '请刷新页面使用新界面。' : restart ? '插件已安装；重启 DSH 后生效。' : (last.error?.message ?? ''))),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '再次检查')))
        }
        if (update.available) {
          return h('div', { className: 'smn-update', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, 'GitHub 上有新版本 v' + update.latest.version),
              h('div', { className: 'smn-update-note' }, '当前 v' + update.currentVersion + '，发布清单来自 GitHub Releases。')),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn primary', type: 'button', disabled: updateBusy, onClick: startUpdate }, updateBusy ? '启动中…' : '一键升级'),
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '重新检查')))
        }
        return h('div', { className: 'smn-update', role: 'status' },
          h('div', { className: 'smn-update-copy' },
            h('div', { className: 'smn-update-title' }, update.updateSupported ? '已是最新版本' : '当前安装方式不支持一键升级'),
            h('div', { className: 'smn-update-note' }, update.updateSupported
              ? '当前 v' + update.currentVersion + '；检查通过 GitHub Releases 的 latest.json。'
              : '请使用 GitHub 地址安装插件后再启用 DSH 内更新。')),
          h('div', { className: 'smn-update-actions' },
            h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '检查更新')))
      }

      const goals = state?.goals ?? []
      const tasks = state?.tasks ?? []
      return h('div', { className: 'smn-root' },
        h('style', null, CSS),
        h('header', { className: 'smn-head' },
          h('div', { className: 'smn-head-copy' },
            h('div', { className: 'smn-eyebrow' }, 'SESSION MATRIX NEXT'),
            h('h1', { className: 'smn-title' }, '目标与任务'),
            h('p', { className: 'smn-sub' }, '先写目标，再拆任务。首版聚焦目标/任务设置；自动分派、多成员协作和评审流程会在后续版本加入。')),
          h('div', { className: 'smn-head-side' },
            version ? h('span', { className: 'smn-version' }, 'v' + version) : null,
            h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '检查更新'))),
        renderUpdate(),
        error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null,
        notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null,
        h('section', { className: 'smn-card' },
          h('div', { className: 'smn-card-head' },
            h('div', {},
              h('h2', { className: 'smn-card-title' }, '新建目标'),
              h('p', { className: 'smn-muted' }, '目标是要达成的结果；任务挂在目标下。点击任务状态可切换 待开始 / 进行中 / 已完成。'))),
          h('form', { className: 'smn-goal-form', onSubmit: createGoal },
            h('input', {
              className: 'smn-input',
              value: goalTitle,
              maxLength: 160,
              disabled: busy,
              placeholder: '目标标题，例如 ERP-12 发布验收',
              'aria-label': '目标标题',
              onChange: event => setGoalTitle(event.target.value),
            }),
            h('input', {
              className: 'smn-input note',
              value: goalNote,
              maxLength: 2000,
              disabled: busy,
              placeholder: '一句说明（可选）',
              'aria-label': '目标说明',
              onChange: event => setGoalNote(event.target.value),
            }),
            h('button', { className: 'smn-btn primary', type: 'submit', disabled: busy || !goalTitle.trim() }, busy ? '处理中…' : '创建目标'))),
        loading && !state ? h('div', { className: 'smn-loading' }, '正在读取目标与任务…') : null,
        !loading && state && goals.length === 0 ? h('div', { className: 'smn-empty' }, '还没有目标。创建第一个目标后，再在下面拆成任务。') : null,
        goals.map(goal => h(GoalCard, {
          key: goal.id,
          goal,
          tasks: tasks.filter(task => task.goalId === goal.id),
          busy,
          onAddTask: addTask,
          onCycleTask: cycleTask,
        })),
        h('p', { className: 'smn-foot' }, '更新提示仅检查 GitHub Releases 的 latest.json；一键升级由 DSH 插件管理器执行，Git 安装会更新到发布清单指定的 commit。不会自动升级，必须由你点击。'))
    }

    function apply(ctx) {
      const Page = () => h(MatrixNextPage)
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'session-matrix-next' }, Page))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: 'session-matrix-next', order: 25, label: () => '会话矩阵 Next',
      }, Icon))
    }

    return { inject: ['slots'], apply }
  },
})
