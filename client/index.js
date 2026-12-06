/* global window, document, fetch, navigator */
// plugin/client: DSH 设置页 → meet2ai 分区
// 注册/登录站点账号 → 自动按分组把 Key 建好 → 显示余额、分组、充值入口。
// 手写单文件 bundle,无构建链,由 dsh web 客户端的 ModuleLoader 注入。
// 硬约束:任何异常只 console.warn,界面挂掉也不能影响 dsh 设置页本身。
window.__ModuleLoader__.load({
  id: 'dsh-meet2ai',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const useState = React.useState
    const useEffect = React.useEffect
    const h = React.createElement

    const isZh = () => {
      const l = (document.documentElement.lang || navigator.language || 'zh').toLowerCase()
      return l.startsWith('zh')
    }
    const L = (zh, en) => (isZh() ? zh : en)

    async function call(action, payload) {
      const r = await fetch('/api-meet2ai/panel', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ action }, payload || {})),
      })
      const j = await r.json().catch(function () { return { ok: false, msg: '接口返回异常' } })
      return j && typeof j === 'object' ? j : { ok: false, msg: '接口返回异常' }
    }

    const C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      sub: 'var(--dsw-alias-label-secondary, #888)',
      faint: 'var(--dsw-alias-label-tertiary, #999)',
      border: 'var(--dsw-alias-border-l3, rgba(127,127,127,.25))',
      layer: 'var(--dsw-alias-bg-layer-1, transparent)',
      ok: 'var(--dsw-alias-state-success-primary, #1a7f37)',
      warn: 'var(--dsw-alias-state-warn-primary, #b7791f)',
      err: 'var(--dsw-alias-state-error-primary, #cf222e)',
    }
    const S = {
      wrap: { margin: '0 0 28px', maxWidth: 720 },
      h: { fontSize: 15, fontWeight: 600, margin: '0 0 4px', color: C.text },
      note: { fontSize: 12, color: C.sub, margin: '0 0 14px', lineHeight: 1.6 },
      card: { border: '1px solid ' + C.border, borderRadius: 10, background: C.layer, padding: '14px 16px', marginBottom: 12 },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      col: { display: 'flex', flexDirection: 'column', gap: 4 },
      label: { fontSize: 12, color: C.sub, marginBottom: 4, display: 'block' },
      input: { width: '100%', boxSizing: 'border-box', padding: '8px 10px', fontSize: 13, borderRadius: 8, border: '1px solid ' + C.border, background: 'transparent', color: C.text, outline: 'none' },
      btn: { padding: '8px 14px', fontSize: 13, borderRadius: 8, border: '1px solid ' + C.border, background: 'transparent', color: C.text, cursor: 'pointer' },
      btnPrimary: { padding: '8px 14px', fontSize: 13, borderRadius: 8, border: '1px solid ' + C.text, background: C.text, color: 'var(--dsw-alias-bg-base, #fff)', cursor: 'pointer' },
      big: { fontSize: 20, fontWeight: 600, color: C.text },
      mono: { fontFamily: 'monospace', fontSize: 12, color: C.faint },
    }

    function usd(n) {
      const v = Number(n)
      if (!isFinite(v)) return '—'
      if (v >= 1000) return '$' + v.toFixed(0)
      if (v >= 1) return '$' + v.toFixed(2)
      return '$' + v.toFixed(4)
    }

    function Notice(props) {
      if (!props.text) return null
      const color = props.kind === 'error' ? C.err : props.kind === 'ok' ? C.ok : C.warn
      return h('div', { style: { fontSize: 12, lineHeight: 1.6, marginTop: 8, color: color } }, props.text)
    }

    function openUrl(url) {
      try {
        window.open(url, '_blank', 'noopener,noreferrer')
      } catch (e) {
        console.warn('[meet2ai] 打开链接失败', e)
      }
    }

    // ---------- 注册 / 登录 / 手动 Key ----------
    function OnboardCard(props) {
      const [tab, setTab] = useState('register')
      const [email, setEmail] = useState('')
      const [code, setCode] = useState('')
      const [password, setPassword] = useState('')
      const [username, setUsername] = useState('')
      const [scopeAll, setScopeAll] = useState(true)
      const [busy, setBusy] = useState('')
      const [msg, setMsg] = useState({ text: '', kind: 'warn' })
      const [cool, setCool] = useState(0)
      const [showManual, setShowManual] = useState(false)
      const [manualKey, setManualKey] = useState('')
      const links = props.links || {}

      useEffect(function () {
        if (cool <= 0) return
        const t = setTimeout(function () { setCool(cool - 1) }, 1000)
        return function () { clearTimeout(t) }
      }, [cool])

      const scope = () => (scopeAll ? 'all' : 'entitled')

      const sendCode = async () => {
        if (busy) return
        setMsg({ text: '', kind: 'warn' })
        setBusy('code')
        try {
          const r = await call('sendCode', { email: String(email).trim() })
          if (!r.ok) setMsg({ text: r.msg || L('验证码发送失败', 'Failed to send code'), kind: 'error' })
          else {
            setCool(60)
            setMsg({ text: r.msg || L('验证码已发送,请查收邮箱', 'Code sent, check your inbox'), kind: 'ok' })
          }
        } catch (e) {
          setMsg({ text: String((e && e.message) || e), kind: 'error' })
        } finally {
          setBusy('')
        }
      }

      const submit = async () => {
        if (busy) return
        setMsg({ text: '', kind: 'warn' })
        setBusy(tab)
        try {
          const payload =
            tab === 'register'
              ? { email: String(email).trim(), code: String(code).trim(), password: password, username: String(username).trim(), scope: scope() }
              : { username: String(email || username).trim(), password: password, scope: scope() }
          const r = await call(tab, payload)
          if (!r.ok) {
            setMsg({ text: r.msg || L('操作失败', 'Failed'), kind: 'error' })
            return
          }
          setMsg({ text: r.msg || L('接入完成', 'Done'), kind: (r.warnings || []).length ? 'warn' : 'ok' })
          props.onDone(r)
        } catch (e) {
          setMsg({ text: String((e && e.message) || e), kind: 'error' })
        } finally {
          setBusy('')
        }
      }

      const saveManual = async () => {
        if (busy) return
        setMsg({ text: '', kind: 'warn' })
        setBusy('manual')
        try {
          const r = await call('save', { apiKey: String(manualKey).trim() })
          if (!r.ok) {
            setMsg({ text: r.msg || L('保存失败', 'Failed'), kind: 'error' })
            return
          }
          setManualKey('')
          setMsg({ text: r.msg || L('已保存', 'Saved'), kind: 'ok' })
          props.onDone(r)
        } catch (e) {
          setMsg({ text: String((e && e.message) || e), kind: 'error' })
        } finally {
          setBusy('')
        }
      }

      const tabBtn = (id, label) =>
        h('button', {
          key: id,
          type: 'button',
          style: tab === id ? S.btnPrimary : S.btn,
          onClick: function () { setTab(id); setMsg({ text: '', kind: 'warn' }) },
        }, label)

      return h('div', { style: S.card }, [
        h('div', { key: 'tabs', style: S.row }, [
          tabBtn('register', L('注册新账号', 'Create account')),
          tabBtn('login', L('已有账号登录', 'Sign in')),
        ]),

        tab === 'register'
          ? h('div', { key: 'reg', style: Object.assign({}, S.col, { marginTop: 12, gap: 10 }) }, [
              h('div', { key: 'e' }, [
                h('label', { key: 'l', style: S.label }, L('邮箱(收验证码用)', 'Email (for the code)')),
                h('input', {
                  key: 'i', type: 'email', style: S.input, value: email, placeholder: 'you@example.com',
                  autoComplete: 'email', spellCheck: false,
                  onChange: function (e) { setEmail(e.target.value) },
                }),
              ]),
              h('div', { key: 'c', style: Object.assign({}, S.row, { alignItems: 'flex-end' }) }, [
                h('div', { key: 'box', style: { flex: '1 1 160px' } }, [
                  h('label', { key: 'l', style: S.label }, L('邮箱验证码', 'Email code')),
                  h('input', {
                    key: 'i', type: 'text', style: S.input, value: code, placeholder: '6 位数字',
                    autoComplete: 'one-time-code',
                    onChange: function (e) { setCode(e.target.value) },
                  }),
                ]),
                h('button', {
                  key: 'b', type: 'button',
                  style: cool > 0 ? Object.assign({}, S.btn, { opacity: 0.6 }) : S.btn,
                  disabled: cool > 0 || busy === 'code',
                  onClick: sendCode,
                }, busy === 'code' ? L('发送中…', 'Sending…') : cool > 0 ? cool + 's' : L('发送验证码', 'Send code')),
              ]),
              h('div', { key: 'p' }, [
                h('label', { key: 'l', style: S.label }, L('密码(8~20 位,站点限制)', 'Password (8-20 chars)')),
                h('input', {
                  key: 'i', type: 'password', style: S.input, value: password, placeholder: L('至少 8 位', '8+ characters'),
                  autoComplete: 'new-password', maxLength: 20,
                  onChange: function (e) { setPassword(e.target.value) },
                }),
              ]),
              h('div', { key: 'u' }, [
                h('label', { key: 'l', style: S.label }, L('用户名(可不填,自动取邮箱前缀,最多 20 字符)', 'Username (optional, derived from email, max 20)')),
                h('input', {
                  key: 'i', type: 'text', style: S.input, value: username,
                  placeholder: (String(email).split('@')[0] || 'username').slice(0, 20),
                  autoComplete: 'username', spellCheck: false, maxLength: 20,
                  onChange: function (e) { setUsername(e.target.value) },
                }),
              ]),
            ])
          : h('div', { key: 'log', style: Object.assign({}, S.col, { marginTop: 12, gap: 10 }) }, [
              h('div', { key: 'u' }, [
                h('label', { key: 'l', style: S.label }, L('邮箱或用户名', 'Email or username')),
                h('input', {
                  key: 'i', type: 'text', style: S.input, value: email, placeholder: 'you@example.com',
                  autoComplete: 'username', spellCheck: false,
                  onChange: function (e) { setEmail(e.target.value) },
                }),
              ]),
              h('div', { key: 'p' }, [
                h('label', { key: 'l', style: S.label }, L('密码', 'Password')),
                h('input', {
                  key: 'i', type: 'password', style: S.input, value: password, placeholder: '••••••',
                  autoComplete: 'current-password',
                  onChange: function (e) { setPassword(e.target.value) },
                }),
              ]),
            ]),

        h('label', { key: 'scope', style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, fontSize: 12, color: C.sub, cursor: 'pointer' } }, [
          h('input', {
            key: 'c', type: 'checkbox', checked: scopeAll,
            onChange: function (e) { setScopeAll(!!e.target.checked) },
          }),
          L('按站点全部分组各建一个 Key(取消则只建账号所属分组)', 'Create one key per site group (uncheck: only my own groups)'),
        ]),

        h('div', { key: 'act', style: { marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } }, [
          h('button', {
            key: 'go', type: 'button',
            style: busy === tab ? Object.assign({}, S.btnPrimary, { opacity: 0.6 }) : S.btnPrimary,
            disabled: !!busy,
            onClick: submit,
          }, busy === tab
            ? L('接入中,请稍候…', 'Working…')
            : tab === 'register' ? L('注册并自动接入', 'Register and connect') : L('登录并自动接入', 'Sign in and connect')),
          h('button', { key: 'site', type: 'button', style: S.btn, onClick: function () { openUrl(links.register || links.site) } },
            L('在浏览器里注册', 'Open site')),
        ]),

        h(Notice, { key: 'm', text: msg.text, kind: msg.kind }),

        h('div', { key: 'manual', style: { marginTop: 12, borderTop: '1px solid ' + C.border, paddingTop: 10 } }, [
          h('button', {
            key: 't', type: 'button',
            style: { padding: 0, border: 'none', background: 'transparent', color: C.faint, fontSize: 12, cursor: 'pointer', textAlign: 'left' },
            onClick: function () { setShowManual(!showManual) },
          }, (showManual ? '▾ ' : '▸ ') + L('我已经有 API Key,直接粘贴', 'I already have an API key')),
          showManual
            ? h('div', { key: 'box', style: { marginTop: 10 } }, [
                h('input', {
                  key: 'i', type: 'password', style: S.input, value: manualKey, placeholder: 'sk-...',
                  autoComplete: 'off', spellCheck: false,
                  onChange: function (e) { setManualKey(e.target.value) },
                }),
                h('div', { key: 'a', style: { marginTop: 8 } }, [
                  h('button', {
                    key: 's', type: 'button',
                    style: busy === 'manual' ? Object.assign({}, S.btn, { opacity: 0.6 }) : S.btn,
                    disabled: !!busy, onClick: saveManual,
                  }, busy === 'manual' ? L('校验中…', 'Checking…') : L('保存并校验', 'Save and verify')),
                ]),
              ])
            : null,
        ]),

        h('div', { key: 'tip', style: { fontSize: 12, color: C.faint, marginTop: 12, lineHeight: 1.7 } },
          L(
            '注册/登录都在插件里完成,账号密码只用于向站点换登录态,不会存到本机文件;插件只保存站点给你建好的 Key(权限 600 的 ~/.dsh-meet2ai/creds.json)。',
            'Registration and sign-in happen here; only the keys the site issues are stored locally (~/.dsh-meet2ai/creds.json, mode 600).',
          )),
      ])
    }

    // ---------- 已接入后的账号卡 ----------
    function AccountCard(props) {
      const data = props.data || {}
      const quota = data.quota || {}
      const links = data.links || {}
      const account = data.account || {}
      const [busy, setBusy] = useState('')
      const [msg, setMsg] = useState({ text: '', kind: 'warn' })

      const act = async (action, payload, okText) => {
        setBusy(action)
        setMsg({ text: '', kind: 'warn' })
        try {
          const r = await call(action, payload)
          if (!r.ok) {
            setMsg({ text: r.msg || L('操作失败', 'Failed'), kind: 'error' })
            props.onChanged()
            return
          }
          setMsg({ text: r.msg || okText || L('完成', 'Done'), kind: 'ok' })
          props.onChanged()
        } catch (e) {
          setMsg({ text: String((e && e.message) || e), kind: 'error' })
        } finally {
          setBusy('')
        }
      }

      const quotaLine = quota.unlimited ? L('不限额', 'Unlimited') : quota.supported ? usd(quota.remainUsd) : '—'

      return h('div', { style: S.card }, [
        h('div', { key: 'hd', style: Object.assign({}, S.row, { justifyContent: 'space-between' }) }, [
          h('div', { key: 'l', style: S.col }, [
            h('div', { key: 'n', style: { fontSize: 13, fontWeight: 600, color: C.text } },
              account.displayName || account.username || L('已接入', 'Connected')),
            h('div', { key: 'e', style: { fontSize: 12, color: C.faint } },
              (account.email ? account.email + ' · ' : '') +
              L('站点分组 ', 'Site group ') + (account.group || '—') + ' · ' +
              L('已建 Key ', 'Keys ') + String(data.keyCount || 0)),
          ]),
          h('div', { key: 'r', style: S.mono }, L('会话', 'Session') + ' · ' + (data.sessionValid ? L('有效', 'valid') : L('已过期', 'expired'))),
        ]),
        (data.warnings || []).length
          ? h('div', { key: 'warn', style: { marginTop: 10, padding: '10px 12px', borderRadius: 8, border: '1px solid ' + C.warn, background: 'rgba(255,170,0,.10)', fontSize: 12, lineHeight: 1.8, color: C.text } },
              (data.warnings || []).map(function (w, i) {
                return h('div', { key: 'w' + i }, w)
              }))
          : null,
        h('div', { key: 'bal', style: { marginTop: 12, display: 'flex', gap: 26, flexWrap: 'wrap' } }, [
          h('div', { key: 'b' }, [
            h('div', { key: 'l', style: { fontSize: 12, color: C.sub } }, L('剩余额度', 'Balance')),
            h('div', { key: 'v', style: S.big }, quotaLine),
          ]),
          h('div', { key: 'u' }, [
            h('div', { key: 'l', style: { fontSize: 12, color: C.sub } }, L('累计消耗', 'Spent')),
            h('div', { key: 'v', style: S.big }, quota.usedUsd === undefined ? '—' : usd(quota.usedUsd)),
          ]),
          h('div', { key: 'm' }, [
            h('div', { key: 'l', style: { fontSize: 12, color: C.sub } }, L('可用模型', 'Models')),
            h('div', { key: 'v', style: S.big }, String(data.modelCount || 0)),
          ]),
        ]),
        quota.supported ? null : h('div', { key: 'qn', style: { fontSize: 12, color: C.faint, marginTop: 8 } },
          quota.note || L('站点未返回额度,请到站点查看', 'Balance unavailable')),
        data.modelsNote ? h('div', { key: 'mn', style: { fontSize: 12, color: C.warn, marginTop: 8 } },
          L('模型清单读取失败:', 'Model list failed: ') + data.modelsNote) : null,
        h('div', { key: 'act', style: { marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
          h('button', { key: 'r', type: 'button', style: S.btn, disabled: !!busy, onClick: function () { act('refresh') } },
            busy === 'refresh' ? L('刷新中…', 'Refreshing…') : L('刷新', 'Refresh')),
          h('button', { key: 's', type: 'button', style: S.btn, disabled: !!busy, onClick: function () { act('sync', { scope: 'all' }) } },
            busy === 'sync' ? L('同步中…', 'Syncing…') : L('重新同步分组', 'Re-sync groups')),
          h('button', { key: 't', type: 'button', style: S.btnPrimary, onClick: function () { openUrl(links.topup) } },
            L('去充值', 'Recharge')),
          h('button', { key: 'p', type: 'button', style: S.btn, onClick: function () { openUrl(links.pricing) } },
            L('看价格', 'Pricing')),
          h('button', { key: 'c', type: 'button', style: S.btn, disabled: !!busy, onClick: function () { act('clear') } },
            L('解绑', 'Unbind')),
        ]),
        h(Notice, { key: 'm', text: msg.text, kind: msg.kind }),
      ])
    }

    // ---------- 分组 Key 列表 ----------
    function GroupsCard(props) {
      const groups = (props.data && props.data.groups) || []
      const failures = (props.data && props.data.failures) || []
      if (!groups.length && !failures.length) return null
      return h('div', { style: S.card }, [
        h('div', { key: 't', style: { fontSize: 13, fontWeight: 600, marginBottom: 8, color: C.text } },
          L('已建好的分组 Key(' + groups.length + ')', 'Group keys (' + groups.length + ')')),
        h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          groups.map(function (g) {
            return h('div', { key: g.providerId, style: Object.assign({}, S.row, { justifyContent: 'space-between', fontSize: 12 }) }, [
              h('span', { key: 'g', style: { color: C.text } }, g.group || L('默认(手动 Key)', 'Default (manual key)')),
              h('span', { key: 'k', style: S.mono }, g.keyMasked),
            ])
          })),
        failures.length
          ? h('div', { key: 'f', style: { marginTop: 10, fontSize: 12, color: C.warn, lineHeight: 1.8 } },
              L('这些分组没建成:', 'Failed groups: ') + failures.map(function (f) { return f.group + '(' + f.message + ')' }).join('、'))
          : null,
        h('div', { key: 'n', style: { fontSize: 12, color: C.faint, marginTop: 10, lineHeight: 1.7 } },
          L(
            '每个分组在模型选择器里是一个独立条目:「meet2ai · 分组名」。刚接入时如果选择器还没出现,重开一次会话或重启 DSH 即可。',
            'Each group is its own entry in the model picker ("meet2ai · group"). If it is not there yet, reopen the chat or restart DSH.',
          )),
      ])
    }

    function UsageCard(props) {
      const data = props.data || {}
      const links = data.links || {}
      return h('div', { style: S.card }, [
        h('div', { key: 't', style: { fontSize: 13, fontWeight: 600, marginBottom: 8, color: C.text } }, L('怎么用', 'How to use')),
        h('div', { key: 'n', style: { fontSize: 12, color: C.sub, lineHeight: 1.9 } }, [
          h('div', { key: 'a' }, L('1. 会话输入框下方的模型选择器里,选「meet2ai · 分组名」下的模型。', '1. Pick "meet2ai · group" in the model picker.')),
          h('div', { key: 'b' }, L('2. 每个分组的模型清单实时读站点,站长上新模型不用等插件更新。', '2. Model lists come from the site in real time.')),
          h('div', { key: 'c' }, L('3. 额度用完会提示"额度不足",点上面的「去充值」在站点钱包充值。', '3. When quota runs out, recharge on the site.')),
          h('div', { key: 'd', style: { marginTop: 8 } }, [
            h('a', {
              key: 'l', href: links.site, target: '_blank', rel: 'noopener noreferrer',
              style: { color: C.text, textDecoration: 'underline' },
            }, links.site || 'meet2ai.com'),
            h('span', { key: 'x', style: { color: C.faint } }, L(' · 公告 / 文档 / 客服都在站点上', ' · announcements and support live on the site')),
          ]),
        ]),
      ])
    }

    // ---------- 全局共享状态:余额 / 充值弹窗 ----------
    // 设置页、会话标题栏、每轮对话末尾、充值弹层都读这一份,避免各拉各的接口。
    const store = {
      status: null,
      error: '',
      lastAt: 0,
      topupOpen: false,
      autoPromptAt: 0,
      quotaErrorSeen: 0,
    }
    const listeners = new Set()
    function notify() {
      listeners.forEach(function (fn) {
        try { fn() } catch (e) { console.warn('[meet2ai] 订阅者异常', e) }
      })
    }
    function useStoreTick() {
      const pair = useState(0)
      const bump = pair[1]
      useEffect(function () {
        const fn = function () { bump(function (n) { return n + 1 }) }
        listeners.add(fn)
        return function () { listeners.delete(fn) }
      }, [])
    }
    function openTopup() {
      store.topupOpen = true
      notify()
    }
    function closeTopup() {
      store.topupOpen = false
      notify()
    }

    let refreshing = null
    function refreshStatus(force) {
      if (refreshing) return refreshing
      const stale = Date.now() - store.lastAt
      if (!force && store.status && stale < 20000) return Promise.resolve(store.status)
      refreshing = call(force ? 'refresh' : 'status')
        .then(function (r) {
          if (r && r.ok) {
            store.status = r
            store.lastAt = Date.now()
            store.error = ''
            maybeAutoPrompt(r)
          } else {
            store.error = (r && r.msg) || L('读取状态失败', 'failed to load state')
          }
          notify()
          return store.status
        })
        .catch(function (e) {
          store.error = String((e && e.message) || e)
          notify()
          return store.status
        })
        .then(function (v) {
          refreshing = null
          return v
        })
      return refreshing
    }

    /** 同一次浏览器会话里,余额为 0 的自动弹窗 30 分钟只弹一次,免得每次刷新都糊脸 */
    function zeroPromptAllowed() {
      try {
        const raw = window.sessionStorage.getItem('meet2ai:autoPromptAt') || '0'
        return Date.now() - Number(raw) > 30 * 60 * 1000
      } catch (e) {
        return true
      }
    }
    function markZeroPrompt() {
      try {
        window.sessionStorage.setItem('meet2ai:autoPromptAt', String(Date.now()))
      } catch (e) {
        // sessionStorage 不可用就算了
      }
    }

    /** 额度用尽 / 刚被站点拒过时自动弹一次充值 */
    function maybeAutoPrompt(r) {
      if (!r || !r.bound) return
      const q = r.quota || {}
      const out = typeof q.remainUsd === 'number' && q.remainUsd <= 0.0001
      // 适配器刚刚被站点以「额度不足」拒了一次,也算一次触发(余额可能还剩几厘但不够一次请求)
      const errAt = typeof r.quotaErrorAt === 'number' ? r.quotaErrorAt : 0
      const fresh = errAt > 0 && errAt > (store.quotaErrorSeen || 0)
      if (fresh) store.quotaErrorSeen = errAt
      if (!out && !fresh) return
      if (store.topupOpen) return
      if (Date.now() - store.autoPromptAt < 60 * 1000) return
      if (out && !fresh && !zeroPromptAllowed()) return
      store.autoPromptAt = Date.now()
      if (out) markZeroPrompt()
      store.topupOpen = true
      notify()
    }

    /** 这个会话到底有没有用过 meet2ai(服务端按 sessionId 记的,24 小时有效) */
    function sessionUsedMeet2ai(status, sessionId) {
      if (!status || !status.sessions || !sessionId) return false
      const at = status.sessions[sessionId]
      return typeof at === 'number' && Date.now() - at < 24 * 60 * 60 * 1000
    }

    function remainOf(status) {
      const q = (status && status.quota) || {}
      return typeof q.remainUsd === 'number' ? q.remainUsd : null
    }

    /** 会话标题栏的小胶囊:平时就能看到还剩多少额度,点一下弹出扫码充值 */
    function HeaderChip(props) {
      useStoreTick()
      useEffect(function () { void refreshStatus(false) }, [])
      const status = store.status
      if (!status) return null
      // 只在「这个会话真的用过 meet2ai」里显示:用别的模型时不打扰
      if (!sessionUsedMeet2ai(status, props && props.sessionId)) return null
      if (!status.bound) {
        return h('span', {
          style: { fontSize: 11, color: C.faint, padding: '2px 8px', border: '1px solid ' + C.border, borderRadius: 999 },
          title: L('到 设置 → meet2ai 接入', 'Connect in Settings → meet2ai'),
        }, L('meet2ai 未接入', 'meet2ai off'))
      }
      const remain = remainOf(status)
      const low = remain !== null && remain <= 0.0001
      const color = low ? C.err : remain !== null && remain < 0.2 ? C.warn : C.ok
      const label = remain === null ? L('余额 —', 'balance —') : low ? L('余额用尽 · 去充值', 'out of quota · top up') : L('余额 ', 'balance ') + usd(remain)
      return h('button', {
        type: 'button',
        onClick: openTopup,
        title: L('点击扫码充值,不用离开 DSH', 'Click to top up without leaving DSH'),
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer',
          padding: '2px 9px', fontSize: 11, lineHeight: '18px', borderRadius: 999,
          border: '1px solid ' + C.border, background: 'transparent', color: low ? C.err : C.sub,
        },
      }, [
        h('span', { key: 'd', style: { width: 6, height: 6, borderRadius: 999, background: color, display: 'inline-block' } }),
        h('span', { key: 't' }, label),
      ])
    }

    /** 每轮对话末尾的用量行:补一句还剩多少额度(见底时给充值按钮) */
    function TurnTail(props) {
      useStoreTick()
      const seq = props && props.seq
      useEffect(function () {
        if (typeof setTimeout !== 'function') return undefined
        const timer = setTimeout(function () { void refreshStatus(false) }, 400)
        return function () { clearTimeout(timer) }
      }, [seq])
      const status = store.status
      if (!status || !status.bound) return null
      // 只有当前对话用的是 meet2ai 模型才补这一行(会话还没调过中转站就不显示)
      if (!sessionUsedMeet2ai(status, props && props.sessionId)) return null
      const remain = remainOf(status)
      if (remain === null) return null
      const errAt = typeof status.quotaErrorAt === 'number' ? status.quotaErrorAt : 0
      const low = remain <= 0.0001 || (errAt > 0 && Date.now() - errAt < 120 * 1000)
      return h('div', {
        style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '4px 0 0', fontSize: 11, color: low ? C.err : C.faint },
      }, [
        h('span', { key: 'l' }, 'meet2ai ' + L('剩余额度 ', 'remaining ') + usd(remain)),
        low
          ? h('button', {
              key: 'b', type: 'button', onClick: openTopup,
              style: { padding: '1px 7px', fontSize: 11, borderRadius: 6, border: '1px solid ' + C.err, background: 'transparent', color: C.err, cursor: 'pointer' },
            }, L('扫码充值', 'Top up'))
          : null,
      ])
    }
    /** 扫码充值弹层:站内下单 → 显示二维码 → 轮询到支付成功 → 显示新余额 */
    function TopupDialog() {
      useStoreTick()
      const open = store.topupOpen
      const status = store.status
      const cfg = (status && status.topup) || null
      const amounts = cfg && Array.isArray(cfg.amounts) && cfg.amounts.length > 0 ? cfg.amounts : [10, 25, 50, 100]
      const methods = cfg && Array.isArray(cfg.methods) ? cfg.methods : []
      const [amount, setAmount] = useState(0)
      const [method, setMethod] = useState('')
      const [order, setOrder] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [paid, setPaid] = useState(false)
      const [remain, setRemain] = useState(null)

      useEffect(function () {
        if (!open) return
        setErr('')
        setPaid(false)
        setOrder(null)
        setRemain(null)
        void refreshStatus(false)
      }, [open])

      // 支付轮询:3 秒问一次站点的订单状态,付完立即刷新余额
      const tradeNo = order && order.tradeNo ? order.tradeNo : ''
      useEffect(function () {
        if (!open || !tradeNo || paid) return undefined
        if (typeof setInterval !== 'function') return undefined
        const timer = setInterval(function () {
          call('topupStatus', { tradeNo: tradeNo })
            .then(function (r) {
              if (!r || !r.ok) return
              if (r.paid) {
                setPaid(true)
                setRemain(typeof r.remainUsd === 'number' ? r.remainUsd : null)
                void refreshStatus(true)
              } else if (r.status === 'expired' || r.status === 'failed') {
                setErr(L('这笔订单已关闭,请重新生成二维码', 'This order closed — request a new QR code'))
                setOrder(null)
              }
            })
            .catch(function () {})
        }, 3000)
        return function () { clearInterval(timer) }
      }, [open, tradeNo, paid])

      if (!open) return null

      const effAmount = amount && amounts.indexOf(amount) >= 0 ? amount : amounts[Math.min(2, amounts.length - 1)] || 10
      const effMethod = method || (methods[0] && methods[0].type) || 'wxpay'
      const methodName = (function () {
        for (const m of methods) if (m.type === effMethod) return m.name
        return effMethod
      })()
      const current = remainOf(status)

      const submit = function () {
        setBusy(true)
        setErr('')
        call('topup', { amount: effAmount, method: effMethod })
          .then(function (r) {
            setBusy(false)
            if (!r || !r.ok) {
              setErr((r && r.msg) || L('下单失败', 'failed to create order'))
              return
            }
            setOrder(r)
          })
          .catch(function (e) {
            setBusy(false)
            setErr(String((e && e.message) || e))
          })
      }

      let body
      if (paid) {
        body = [
          h('div', { key: 'ok', style: { fontSize: 15, fontWeight: 600, color: C.ok, marginBottom: 6 } }, L('充值成功', 'Payment received')),
          h('div', { key: 'b', style: { fontSize: 13, color: C.sub, marginBottom: 14 } },
            L('当前余额 ', 'Balance now ') + (remain === null ? '—' : usd(remain))),
          h('button', { key: 'c', type: 'button', onClick: closeTopup, style: S.btnPrimary }, L('关闭', 'Close')),
        ]
      } else if (order && order.qrUrl) {
        body = [
          h('div', { key: 't', style: { fontSize: 14, fontWeight: 600, marginBottom: 4 } },
            L('用 ' + methodName + ' 扫下面这个码支付 ', 'Scan with ' + methodName + ' to pay ')),
          h('div', { key: 'm', style: { fontSize: 13, color: C.sub, marginBottom: 12 } },
            '¥' + Number(order.money || order.amount || 0).toFixed(2)),
          h('img', {
            key: 'q',
            src: order.qrUrl,
            width: 248,
            height: 248,
            alt: L('支付二维码', 'payment QR'),
            style: { display: 'block', margin: '0 auto 10px', borderRadius: 8, background: '#fff' },
          }),
          h('div', { key: 'w', style: { fontSize: 12, color: C.sub, textAlign: 'center', marginBottom: 10 } },
            L('支付成功后会自动到账,这个窗口会自己变', 'This window updates itself once paid')),
          order.tradeNo ? h('div', { key: 'n', style: { fontSize: 11, color: C.faint, textAlign: 'center', marginBottom: 10 } }, L('订单号 ', 'order ') + order.tradeNo) : null,
          h('div', { key: 'r', style: { display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' } }, [
            h('button', { key: 'x', type: 'button', onClick: function () { setOrder(null); setErr('') }, style: S.btn }, L('换一个金额', 'Change amount')),
            h('a', {
              key: 'o', href: order.cashierUrl, target: '_blank', rel: 'noopener noreferrer',
              style: Object.assign({}, S.btn, { textDecoration: 'none', display: 'inline-block' }),
            }, L('在浏览器打开', 'Open in browser')),
          ]),
          h(Notice, { key: 'e', text: err, kind: 'error' }),
        ]
      } else if (order) {
        body = [
          h('div', { key: 't', style: { fontSize: 14, fontWeight: 600, marginBottom: 6 } },
            L('订单已创建,请在浏览器里完成支付', 'Order created — finish payment in the browser')),
          h('div', { key: 'm', style: { fontSize: 13, color: C.sub, marginBottom: 12 } }, '¥' + Number(order.money || 0).toFixed(2)),
          h('a', {
            key: 'o', href: order.cashierUrl, target: '_blank', rel: 'noopener noreferrer',
            style: Object.assign({}, S.btnPrimary, { textDecoration: 'none', display: 'inline-block' }),
          }, L('打开收银台', 'Open cashier')),
          h(Notice, { key: 'e', text: err, kind: 'error' }),
        ]
      } else if (!status || !status.bound) {
        body = [
          h('div', { key: 't', style: { fontSize: 13, color: C.sub } },
            L('还没有接入 meet2ai。先到 设置 → meet2ai 登录一次,就能在这里直接充值。', 'Connect meet2ai in Settings first.')),
        ]
      } else if (cfg && cfg.enabled === false) {
        body = [
          h('div', { key: 't', style: { fontSize: 13, color: C.sub, marginBottom: 12 } },
            L('站长没有开启在线充值。可以到站点钱包页看看其它充值方式。', 'Online top-up is not enabled on this site.')),
          h('a', { key: 'o', href: (status.links && status.links.topup) || '', target: '_blank', rel: 'noopener noreferrer', style: Object.assign({}, S.btn, { textDecoration: 'none', display: 'inline-block' }) }, L('打开站点钱包', 'Open wallet')),
        ]
      } else {
        body = [
          h('div', { key: 'b', style: { fontSize: 12, color: C.sub, marginBottom: 12 } },
            L('当前余额 ', 'Balance ') + (current === null ? '—' : usd(current)) +
              (cfg && cfg.minTopup ? L(' · 最低充 ¥', ' · min ¥') + cfg.minTopup : '')),
          h('div', { key: 'a', style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
            amounts.map(function (value) {
              const on = value === effAmount
              return h('button', {
                key: 'a' + value,
                type: 'button',
                onClick: function () { setAmount(value) },
                style: on
                  ? { padding: '6px 12px', fontSize: 13, borderRadius: 8, border: '1px solid ' + C.text, background: C.text, color: 'var(--dsw-alias-bg-base, #fff)', cursor: 'pointer' }
                  : S.btn,
              }, '¥' + value)
            })),
          h('div', { key: 'm', style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 } },
            methods.map(function (m) {
              const on = m.type === effMethod
              return h('button', {
                key: 'm' + m.type,
                type: 'button',
                onClick: function () { setMethod(m.type) },
                style: on
                  ? { padding: '6px 12px', fontSize: 13, borderRadius: 8, border: '1px solid ' + C.text, background: C.text, color: 'var(--dsw-alias-bg-base, #fff)', cursor: 'pointer' }
                  : S.btn,
              }, m.name)
            })),
          h('div', { key: 'r', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
            h('button', { key: 'go', type: 'button', onClick: submit, disabled: busy, style: busy ? Object.assign({}, S.btnPrimary, { opacity: 0.6 }) : S.btnPrimary },
              busy ? L('正在下单…', 'Creating order…') : L('生成支付二维码', 'Show QR code')),
            h('a', { key: 'site', href: (status.links && status.links.topup) || '', target: '_blank', rel: 'noopener noreferrer', style: { fontSize: 12, color: C.faint } }, L('或去站点钱包', 'or use the site wallet')),
          ]),
          h(Notice, { key: 'e', text: err, kind: 'error' }),
        ]
      }

      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        },
        onClick: function (e) { if (e.target === e.currentTarget) closeTopup() },
      }, h('div', {
        style: {
          width: 320, maxWidth: '100%', boxSizing: 'border-box', padding: '18px 18px 16px',
          borderRadius: 12, border: '1px solid ' + C.border, background: 'var(--dsw-alias-bg-base, #fff)',
          boxShadow: '0 18px 48px rgba(0,0,0,.28)', color: C.text,
        },
      }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 } }, [
          h('div', { key: 't', style: { fontSize: 15, fontWeight: 600 } }, L('扫码充值', 'Top up by QR')),
          h('button', { key: 'x', type: 'button', onClick: closeTopup, title: L('关闭', 'Close'), style: { border: 0, background: 'transparent', color: C.sub, fontSize: 18, cursor: 'pointer', lineHeight: 1 } }, '×'),
        ]),
        body,
      ]))
    }
    function SettingsSection() {
      const [state, setState] = useState({ loading: true, bound: false })
      const [msg, setMsg] = useState({ text: '', kind: 'warn' })

      const load = async (action) => {
        setMsg({ text: '', kind: 'warn' })
        try {
          const r = await call(action || 'status')
          if (!r.ok) {
            setState(Object.assign({ loading: false, bound: false }, r))
            setMsg({ text: r.msg || L('读取状态失败', 'Failed to load'), kind: 'error' })
            return
          }
          setState(Object.assign({ loading: false }, r))
        } catch (e) {
          setState({ loading: false, bound: false })
          setMsg({ text: String((e && e.message) || e), kind: 'error' })
        }
      }

      useEffect(function () { void load('status') }, [])

      const header = [
        h('div', { key: 'h', style: S.h }, L('meet2ai 中转站', 'meet2ai relay')),
        h('div', { key: 'n', style: S.note },
          L(
            '用邮箱注册或登录一次,插件就把站点每个分组的 Key 建好,余额、分组、充值入口都在这一页。',
            'Register or sign in once and the plugin creates a key for every group on the site. Balance, groups and recharge live here.',
          )),
      ]

      if (state.loading) {
        return h('div', { style: S.wrap }, header.concat([h('div', { key: 'l', style: S.note }, L('读取中…', 'Loading…'))]))
      }

      if (!state.bound) {
        return h('div', { style: S.wrap }, header.concat([
          h(OnboardCard, { key: 'onboard', links: state.links, onDone: function (r) { void load('status') } }),
          h(Notice, { key: 'm', text: msg.text, kind: msg.kind }),
        ]))
      }

      return h('div', { style: S.wrap }, header.concat([
        h(AccountCard, { key: 'acct', data: state, onChanged: function () { void load('refresh') } }),
        h(GroupsCard, { key: 'groups', data: state }),
        h(UsageCard, { key: 'use', data: state }),
        h(Notice, { key: 'm', text: msg.text, kind: msg.kind }),
      ]))
    }

    const name = 'dsh-meet2ai'
    // 用到 slots 服务必须先声明,否则 ctx.slots 读不到
    const inject = ['slots']
    function apply(ctx) {
      const slots = ctx && ctx.slots
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        console.warn('[meet2ai] 没有 slots 服务,设置页与会话栏都装不上')
        return
      }
      const add = function (slotName, spec, component) {
        try {
          slots.inject(slotName, function () {
            return slots.register(Object.assign({ name: slotName }, spec), component)
          })
        } catch (error) {
          console.warn('[meet2ai] 注册 ' + slotName + ' 失败', error)
        }
      }
      // 设置页:账号 / 分组 / 余额 / 充值入口
      add('settings.section', { id: 'dsh-meet2ai', order: 31, label: function () { return 'meet2ai' } }, SettingsSection)
      // 会话标题栏:平时就能看到剩余额度,点一下弹扫码充值
      add('conversation.session.header.utilities', { id: 'dsh-meet2ai-balance', order: 12 }, HeaderChip)
      // 每轮对话末尾的用量行:补一句剩余额度
      add('conversation.chat.turnTail', { id: 'dsh-meet2ai-usage' }, TurnTail)
      // 全屏弹层:二维码充值
      add('shell.overlay', { id: 'dsh-meet2ai-topup' }, TopupDialog)
      // 后台每 60 秒刷一次余额,标题栏与用量行都不会太旧
      if (typeof setInterval === 'function') {
        try {
          setInterval(function () { void refreshStatus(false) }, 30 * 1000)
        } catch (error) {
          console.warn('[meet2ai] 定时刷新余额失败', error)
        }
      }
    }

    module.exports = { name, inject, apply }
    return module.exports
  },
})
