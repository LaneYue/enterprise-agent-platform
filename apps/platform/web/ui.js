'use strict'
const el = id => document.getElementById(id)
const invitation = new URLSearchParams(location.hash.slice(1))
const code = invitation.get('activate')
history.replaceState(null, '', location.pathname)
let loading = false
const stopFractal = initFractal()
const heroType = initHeroType()
const glassBtn = window.WorkThinkGlass?.mountGlassButton?.(el('submit'), 'apart') ?? null
const SILVER_LIGHT = ['#27272a', '#71717a', '#d4d4d8', '#fafafa']
const SILVER_DARK = ['#3f3f46', '#a1a1aa', '#e4e4e7', '#ffffff']
let idleSubmitLabel = '进入工作区'

// S1 3D Volumetric Bio-Gyroid Minimal Surface Fractal (pure WebGL GLSL + 2D fallback)
function initFractal() {
  const canvas = el('fractalCanvas')
  const stage = el('fractalStage')
  if (!canvas || !stage) return null

  const darkQuery = matchMedia('(prefers-color-scheme: dark)')
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)')
  const pointer = { mx: 0.5, my: 0.5, smx: 0.5, smy: 0.5 }
  const start = performance.now()
  let raf = 0, stopped = false, cw = 0, ch = 0

  const gl = canvas.getContext('webgl', { antialias: true, alpha: false, powerPreference: 'low-power', preserveDrawingBuffer: true })
  if (!gl) {
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    const drawFallback = () => {
      const rect = stage.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.round(rect.width), h = Math.round(rect.height)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const dark = darkQuery.matches
      ctx.fillStyle = dark ? '#09090b' : '#f2f2ef'
      ctx.fillRect(0, 0, w, h)
      const g1 = ctx.createRadialGradient(w * 0.3, h * 0.25, 0, w * 0.3, h * 0.25, Math.max(w, h) * 0.65)
      g1.addColorStop(0, dark ? 'rgba(72,224,148,0.22)' : 'rgba(72,224,148,0.18)')
      g1.addColorStop(1, 'transparent')
      ctx.fillStyle = g1
      ctx.fillRect(0, 0, w, h)
      const g2 = ctx.createRadialGradient(w * 0.72, h * 0.62, 0, w * 0.72, h * 0.62, Math.max(w, h) * 0.65)
      g2.addColorStop(0, dark ? 'rgba(255,148,56,0.22)' : 'rgba(255,148,56,0.18)')
      g2.addColorStop(1, 'transparent')
      ctx.fillStyle = g2
      ctx.fillRect(0, 0, w, h)
    }
    drawFallback()
    window.addEventListener('resize', drawFallback, { passive: true })
    darkQuery.addEventListener?.('change', drawFallback)
    return () => { stopped = true }
  }

  const VERT = `
    attribute vec2 a_pos;
    void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
  `

  const FRAG = `
    precision highp float;
    uniform vec2 u_res;
    uniform float u_time;
    uniform float u_dark;
    uniform vec2 u_mouse;

    mat2 rot(float a) {
      float c = cos(a), s = sin(a);
      return mat2(c, -s, s, c);
    }

    float grain(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    float gyroid(vec3 p) {
      return dot(sin(p), cos(p.yzx));
    }

    float bioField(vec3 p, float t) {
      p.xz *= rot(t * 0.14 + (u_mouse.x - 0.5) * 0.45);
      p.xy *= rot(0.32 + (u_mouse.y - 0.5) * 0.30);
      vec3 q = p * 1.45 + vec3(0.0, t * 0.22, t * 0.15);
      float g1 = gyroid(q);
      float g2 = gyroid(q * 2.05 + g1 * 0.55 - vec3(t * 0.18));
      float g3 = gyroid(q * 4.10 - g2 * 0.35);
      float d = abs(g1 * 0.62 + g2 * 0.27 + g3 * 0.11) - 0.03;
      float env = length(p) - 2.45;
      return max(d * 0.42, env * 0.38);
    }

    void main() {
      vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
      float t = u_time * 0.68;

      vec3 ro = vec3(0.0, 0.0, 3.72);
      vec3 rd = normalize(vec3(uv, -1.62));

      vec3 acc = vec3(0.0);
      vec3 ridgeAcc = vec3(0.0);
      float density = 0.0;
      float ridge = 0.0;
      float z = 0.88 + grain(gl_FragCoord.xy) * 0.068;

      for (int i = 0; i < 44; i++) {
        vec3 p = ro + rd * z;
        float d = bioField(p, t);
        float atten = smoothstep(3.25, 0.45, length(p));
        float shell = exp(-abs(d) * 16.0) * atten;
        float caustic = exp(-abs(d) * 30.0) * atten;
        float phase = 0.5 + 0.5 * sin(p.y * 1.55 - p.x * 1.15 + z * 0.65);

        vec3 c1 = vec3(0.28, 0.88, 0.58);
        vec3 c2 = vec3(0.95, 0.97, 0.99);
        vec3 c3 = vec3(1.00, 0.58, 0.22);
        vec3 tint = mix(mix(c1, c2, smoothstep(0.18, 0.55, phase)), c3, smoothstep(0.55, 0.92, phase));

        acc += tint * (shell * 0.068 + caustic * 0.036);
        ridgeAcc += tint * caustic * 0.065;
        density += shell * 0.054;
        ridge += caustic * 0.052;
        z += 0.074 + max(d, 0.0) * 0.23;
        if (z > 6.0) break;
      }

      float paperNoise = (grain(gl_FragCoord.xy) - 0.5) * 0.011;

      vec3 col;
      if (u_dark > 0.5) {
        vec3 bg = mix(vec3(0.022, 0.028, 0.034), vec3(0.050, 0.055, 0.062), smoothstep(-0.75, 0.85, -uv.y));
        col = bg + acc * 1.20 + ridgeAcc * 0.35;
        col = col / (1.0 + col * 0.40);
      } else {
        vec3 bg = mix(vec3(0.966, 0.968, 0.962), vec3(0.918, 0.927, 0.923), smoothstep(-0.65, 0.85, uv.y));
        float ink = 1.0 - exp(-density * 1.72);
        float crease = 1.0 - exp(-ridge * 2.25);
        vec3 normTint = acc / (density + 0.001);
        vec3 bodyCol = mix(vec3(0.16, 0.39, 0.31), normTint * 0.82, 0.72);
        vec3 foldCol = mix(vec3(0.09, 0.27, 0.22), normTint * 0.66, 0.62);
        col = mix(bg, bodyCol, clamp(ink * 0.76, 0.0, 0.78));
        col = mix(col, foldCol, clamp(crease * 0.44, 0.0, 0.46));
        col += mix(vec3(1.0), normTint, 0.25) * smoothstep(0.32, 0.92, ridge) * 0.28;
      }

      float vig = 1.0 - dot(uv * 0.55, uv * 0.55);
      col *= mix(0.88, 1.02, clamp(vig, 0.0, 1.0));
      col += paperNoise;

      gl_FragColor = vec4(col, 1.0);
    }
  `

  function compile(type, src) {
    const sh = gl.createShader(type)
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    return sh
  }

  const prog = gl.createProgram()
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT))
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG))
  gl.linkProgram(prog)
  gl.useProgram(prog)

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

  const posLoc = gl.getAttribLocation(prog, 'a_pos')
  gl.enableVertexAttribArray(posLoc)
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

  const uRes = gl.getUniformLocation(prog, 'u_res')
  const uTime = gl.getUniformLocation(prog, 'u_time')
  const uDark = gl.getUniformLocation(prog, 'u_dark')
  const uMouse = gl.getUniformLocation(prog, 'u_mouse')

  function measure() {
    const rect = stage.getBoundingClientRect()
    const w = Math.round(rect.width)
    const h = Math.round(rect.height)
    if (w < 2 || h < 2) { cw = ch = 0; return false }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const nw = Math.max(2, Math.floor(w * dpr))
    const nh = Math.max(2, Math.floor(h * dpr))
    if (nw !== cw || nh !== ch) {
      cw = nw
      ch = nh
      canvas.width = cw
      canvas.height = ch
      gl.viewport(0, 0, cw, ch)
    }
    return true
  }

  function render(t) {
    if (cw < 2 || ch < 2) return
    gl.uniform2f(uRes, cw, ch)
    gl.uniform1f(uTime, t)
    gl.uniform1f(uDark, darkQuery.matches ? 1.0 : 0.0)
    gl.uniform2f(uMouse, pointer.smx, pointer.smy)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  function tick(now) {
    raf = 0
    if (stopped || document.hidden || reduceQuery.matches || cw < 2) return
    pointer.smx += (pointer.mx - pointer.smx) * 0.05
    pointer.smy += (pointer.my - pointer.smy) * 0.05
    render((now - start) * 0.001 + 2.6)
    raf = requestAnimationFrame(tick)
  }

  function sync() {
    if (stopped) return
    const visible = measure()
    if (!visible || document.hidden || reduceQuery.matches) {
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      if (visible && !document.hidden) render(2.6)
      return
    }
    if (!raf) raf = requestAnimationFrame(tick)
  }

  sync()
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(sync).observe(stage)
  }
  window.addEventListener('resize', sync, { passive: true })
  window.addEventListener('pointermove', e => {
    const r = stage.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    pointer.mx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    pointer.my = Math.max(0, Math.min(1, 1.0 - (e.clientY - r.top) / r.height))
  }, { passive: true })
  document.addEventListener('visibilitychange', sync)
  darkQuery.addEventListener?.('change', () => { render(2.6); sync() })
  reduceQuery.addEventListener?.('change', sync)

  return () => {
    stopped = true
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
  }
}

function initHeroType() {
  const hero = el('heroCopy')
  const titleLive = el('heroTitleLive')
  const subLive = el('heroSubLive')
  if (!hero || !titleLive || !subLive) return null

  const titleText = Array.from('深思笃行')
  const subText = Array.from('助您把想法化为成果的思考伙伴')
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)')
  let timer = 0
  let runId = 0
  let active = false
  let stopped = false

  function clearTimer() {
    if (timer) { clearTimeout(timer); timer = 0 }
  }

  function renderSlot(node, chars, count, caretMode) {
    node.textContent = ''
    if (count > 0) node.append(document.createTextNode(chars.slice(0, count).join('')))
    if (caretMode) {
      const caret = document.createElement('span')
      caret.className = 'type-caret' + (caretMode === 'typing' ? '' : ' ' + caretMode)
      node.append(caret)
    }
  }

  function showStatic() {
    clearTimer()
    runId += 1
    hero.classList.remove('type-active', 'is-fading')
    titleLive.textContent = ''
    subLive.textContent = ''
  }

  function schedule(ms, id, fn) {
    clearTimer()
    timer = setTimeout(() => {
      timer = 0
      if (stopped || !active || id !== runId || document.hidden || reduceQuery.matches) return
      fn()
    }, ms)
  }

  function play() {
    if (stopped || !active) return
    if (reduceQuery.matches) { showStatic(); return }
    clearTimer()
    const id = ++runId
    hero.classList.add('type-active')
    hero.classList.remove('is-fading')
    renderSlot(titleLive, titleText, 0, 'typing')
    subLive.textContent = ''

    const titleCadence = [130, 125, 135, 145]
    let ti = 0
    let si = 0

    function stepTitle() {
      ti += 1
      renderSlot(titleLive, titleText, ti, 'typing')
      if (ti < titleText.length) {
        schedule(titleCadence[ti] ?? 130, id, stepTitle)
      } else {
        schedule(240, id, startSub)
      }
    }

    function startSub() {
      renderSlot(titleLive, titleText, titleText.length, null)
      renderSlot(subLive, subText, 0, 'typing')
      schedule(90, id, stepSub)
    }

    function stepSub() {
      si += 1
      renderSlot(subLive, subText, si, 'typing')
      if (si < subText.length) {
        const beat = (si === 5 || si === 9) ? 95 : 54
        schedule(beat, id, stepSub)
      } else {
        renderSlot(subLive, subText, subText.length, 'is-settling')
        schedule(1450, id, () => {
          renderSlot(subLive, subText, subText.length, 'is-hidden')
          schedule(6000, id, () => {
            hero.classList.add('is-fading')
            schedule(400, id, play)
          })
        })
      }
    }

    schedule(160, id, stepTitle)
  }

  function setActive(on) {
    active = Boolean(on)
    if (!active) {
      clearTimer()
      runId += 1
      hero.classList.remove('is-fading')
      return
    }
    if (reduceQuery.matches) { showStatic(); return }
    play()
  }

  hero.addEventListener('click', () => {
    if (active && !reduceQuery.matches && !stopped) play()
  })

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimer()
    } else if (active && !stopped) {
      if (reduceQuery.matches) showStatic()
      else play()
    }
  })

  reduceQuery.addEventListener?.('change', () => {
    if (reduceQuery.matches) showStatic()
    else if (active && !stopped) play()
  })

  return {
    setActive,
    stop() {
      stopped = true
      clearTimer()
    },
  }
}

function setCardMode(normalLogin, isLoading = false) {
  el('card').classList.toggle('is-login-mode', normalLogin)
  el('card').classList.toggle('is-loading-mode', isLoading)
  el('heroCopy').hidden = !normalLogin
  heroType?.setActive(normalLogin)
}

function setSubmitLabel(text, animate = false) {
  const node = el('submitText')
  if (!animate) {
    node.textContent = text
    return
  }
  node.textContent = ''
  for (const ch of Array.from(text)) {
    const span = document.createElement('span')
    span.setAttribute('data-glass-letter', '')
    span.textContent = ch
    node.append(span)
  }
}

function setSubmitState(state, label, animate = true) {
  const btn = el('submit')
  btn.dataset.state = state
  btn.setAttribute('aria-busy', state === 'pending' ? 'true' : 'false')
  if (label !== undefined) setSubmitLabel(label, animate)
  glassBtn?.setDroplet(state === 'idle' ? 'apart' : 'merged')
  if (state === 'success') glassBtn?.pulse(0.72)
}

const togglePw = el('togglePw')
function syncPasswordToggle() {
  if (!togglePw) return
  const pw = el('password')
  const hasValue = Boolean(pw && pw.value.length > 0)
  if (!hasValue && pw && pw.type !== 'password') {
    pw.type = 'password'
    togglePw.dataset.open = 'false'
    togglePw.setAttribute('aria-pressed', 'false')
    togglePw.setAttribute('aria-label', '显示密码')
  }
  const active = hasValue && !togglePw.hidden
  togglePw.dataset.visible = String(active)
  togglePw.tabIndex = active ? 0 : -1
  togglePw.setAttribute('aria-hidden', active ? 'false' : 'true')
}
if (togglePw) {
  el('password').addEventListener('input', syncPasswordToggle)
  el('password').addEventListener('change', syncPasswordToggle)
  togglePw.addEventListener('mousedown', event => event.preventDefault())
  togglePw.addEventListener('click', () => {
    const pw = el('password')
    const show = pw.type === 'password'
    const start = pw.selectionStart
    const end = pw.selectionEnd
    pw.type = show ? 'text' : 'password'
    togglePw.dataset.open = String(show)
    togglePw.setAttribute('aria-pressed', String(show))
    togglePw.setAttribute('aria-label', show ? '隐藏密码' : '显示密码')
    syncPasswordToggle()
    if (document.activeElement !== pw) pw.focus()
    if (start !== null && end !== null) {
      try { pw.setSelectionRange(start, end) } catch {}
    }
  })
  syncPasswordToggle()
}

el('username').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !el('password').value && el('newPasswordLabel').hidden) {
    event.preventDefault()
    el('password').focus()
  }
})

async function api(path, body) {
  const response = await fetch('/platform/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  }).catch(() => { throw new Error('没有连接到平台，请稍后重试。') })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '服务暂时不可用，请重试。')
  return data
}

function enter({ destination, ticket }) {
  stopFractal?.()
  heroType?.stop()
  glassBtn?.destroy()
  const form = document.createElement('form')
  form.method = 'post'
  form.action = destination
  const input = document.createElement('input')
  input.type = 'hidden'
  input.name = 'ticket'
  input.value = ticket
  form.append(input)
  document.body.append(form)
  form.submit()
}

async function connect(initialEnsure) {
  if (loading) return
  loading = true
  setCardMode(false, true)
  el('auth').hidden = el('existing').hidden = el('retry').hidden = true
  el('loading').hidden = document.querySelector('.track').hidden = false
  el('title').textContent = '正在进入工作区'
  el('hint').textContent = el('username').value
  el('progress').textContent = '正在连接个人工作区…'
  try {
    let status = await (initialEnsure ?? api('workspace/ensure', {}))
    let started
    while (status.state !== 'ready') {
      if (status.state === 'failed') {
        if (['volume_missing', 'identity_mismatch', 'account_check', 'volume_mismatch'].includes(status.failure)) {
          throw new Error('无法核对原工作区，已暂停启动。请联系管理员检查数据卷和账号。')
        }
        throw new Error('工作区未能启动，请重试或联系管理员。')
      }
      if (status.state === 'starting') started ??= Date.now()
      if ((started && Date.now() - started > 180000) || status.state === 'stopped') throw new Error('工作区暂未就绪，请重新进入。')
      const waiting = status.state === 'queued'
      el('progress').textContent = waiting
        ? (status.ahead ? '前面还有 ' + status.ahead + ' 人等待启动。' : '正在等待可用资源。') + '准备好后会自动进入。'
        : '正在启动个人环境，准备文件和工具…'
      await new Promise(resolve => setTimeout(resolve, waiting && status.ahead ? 2500 : 800))
      status = await api('workspace')
    }
    el('progress').textContent = '个人环境已就绪，正在打开工作台…'
    enter(await api('workspace/open', {}))
  } catch (error) {
    el('title').textContent = '暂时无法进入工作区'
    el('progress').textContent = error.message
    document.querySelector('.track').hidden = true
    el('retry').hidden = false
    loading = false
  }
}

function promptPasswordChange(username, password) {
  setCardMode(false)
  el('title').textContent = '修改初始密码'
  el('hint').textContent = '输入个人启用码后设置新密码。'
  el('username').value = username
  el('password').value = password
  el('password').type = 'password'
  if (togglePw) {
    togglePw.hidden = true
    togglePw.dataset.open = 'false'
    togglePw.setAttribute('aria-pressed', 'false')
    togglePw.setAttribute('aria-label', '显示密码')
    syncPasswordToggle()
  }
  el('username').readOnly = el('password').readOnly = true
  el('usernameLabel').classList.add('is-readonly')
  el('passwordField').classList.add('is-readonly')
  el('passwordLabel').textContent = '初始密码'
  el('activationLabel').hidden = el('newPasswordLabel').hidden = el('confirmLabel').hidden = false
  el('activationCode').required = el('newPassword').required = el('confirm').required = true
  idleSubmitLabel = '修改密码并进入'
  setSubmitState('idle', idleSubmitLabel, true)
  el('existing').textContent = '返回登录'
  el('submit').disabled = el('existing').hidden = false
  el('activationCode').focus()
}

el('auth').addEventListener('submit', async event => {
  event.preventDefault()
  if (el('submit').disabled) return
  const password = el('password').value
  const changing = !el('newPasswordLabel').hidden
  const newPassword = changing ? el('newPassword').value : password
  if ((code || changing) && newPassword !== el('confirm').value) {
    el('error').textContent = '两次输入的密码不一致。'
    return
  }
  el('submit').disabled = true
  el('error').textContent = ''
  const pendingLabel = code ? '正在启用' : changing ? '正在修改' : '正在验证'
  setSubmitState('pending', pendingLabel, true)
  const username = el('username').value
  const authWork = (async () => {
    if (code) {
      await api('activate', { invitation: code, password })
      return { ok: true }
    }
    const change = changing ? { newPassword, activationCode: el('activationCode').value.trim() } : {}
    return api('login', { username, password, ...change })
  })()

  try {
    const result = await authWork
    if (result?.mustChangePassword) return promptPasswordChange(username, password)
    el('password').value = el('confirm').value = el('newPassword').value = el('activationCode').value = ''
    syncPasswordToggle()

    // Start workspace wake concurrently while the Monochrome Optical Silver sweep turns the page
    const ensurePromise = api('workspace/ensure', {})
    ensurePromise.catch(() => {})
    const colors = matchMedia('(prefers-color-scheme: dark)').matches ? SILVER_DARK : SILVER_LIGHT
    const sweepWork = new Promise(resolve => setTimeout(resolve, 260))
    // Only connect updates the card, even if the transition resumes after the timeout.
    await new Promise(resolve => {
      const swept = window.WorkThinkGlass?.runOpticalSweep?.(el('submit'), {
        from: 'center', colors, work: sweepWork, change: () => resolve(),
      })
      if (!swept) return resolve()
      setSubmitState('success', '已就绪', true)
      setTimeout(resolve, 760)
    })
    await connect(ensurePromise)
  } catch (error) {
    el('error').textContent = error.message
    el('submit').disabled = false
    setSubmitState('idle', idleSubmitLabel, true)
  }
})

el('retry').onclick = () => connect()
el('logout').onclick = async () => {
  try { await api('logout', {}); location.replace('/login') }
  catch (e) { el('progress').textContent = e.message }
}
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })

if (code) {
  setCardMode(false)
  document.title = '启用账号 · WorkThink'
  el('title').textContent = '启用账号'
  el('hint').textContent = '设置 8 至 256 位密码。'
  el('username').value = invitation.get('user') ?? ''
  el('username').readOnly = true
  el('usernameLabel').classList.add('is-readonly')
  el('passwordLabel').textContent = '设置密码'
  el('password').placeholder = '8 至 256 个字符'
  el('password').autocomplete = 'new-password'
  el('confirmLabel').hidden = el('existing').hidden = false
  el('confirm').required = true
  idleSubmitLabel = '启用并进入工作区'
  setSubmitLabel(idleSubmitLabel, false)
  el('password').focus()
} else {
  setCardMode(true)
  el('username').focus()
  if (location.pathname === '/') {
    api('session').then(data => {
      if (data.login && !el('submit').disabled && !el('username').value) {
        el('username').value = data.login
        return connect()
      }
    }).catch(e => { el('error').textContent = e.message })
  }
}
