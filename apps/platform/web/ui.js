'use strict'
const el = id => document.getElementById(id)
const invitation = new URLSearchParams(location.hash.slice(1))
const code = invitation.get('activate')
history.replaceState(null, '', location.pathname)
let loading = false
const stopBackdrop = initBackdrop()

function initBackdrop() {
  const canvas = el('antigravity')
  const ctx = canvas?.getContext?.('2d')
  if (!ctx) return null
  const darkQuery = matchMedia('(prefers-color-scheme: dark)')
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)')
  const pointer = { x: 0, y: 0, vx: 0, vy: 0, active: false, glow: 0 }
  let width = 0, height = 0, dpr = 1, frame = 0, stopped = false
  let particles = []

  function seed() {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    width = window.innerWidth
    height = window.innerHeight
    canvas.width = Math.max(1, Math.floor(width * dpr))
    canvas.height = Math.max(1, Math.floor(height * dpr))
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const count = Math.max(52, Math.min(145, Math.round((width * height) / 9200)))
    particles = Array.from({ length: count }, () => {
      const z = 0.45 + Math.random() * 0.7
      const pick = Math.random()
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        z,
        r: (1.15 + Math.random() * 1.9) * (0.65 + z * 0.45),
        vy: -(0.14 + Math.random() * 0.3) * z,
        vx: (Math.random() - 0.5) * 0.16 * z,
        phase: Math.random() * Math.PI * 2,
        hop: Math.random() * Math.PI * 2,
        spin: Math.random() < 0.5 ? 1 : -1,
        alpha: 0.24 + Math.random() * 0.36,
        tone: pick < 0.44 ? 0 : pick < 0.84 ? 1 : 2,
        ox: 0,
        oy: 0,
        kvx: 0,
        kvy: 0,
        energy: 0,
      }
    })
  }

  function palette(dark) {
    return dark
      ? ['255, 152, 64', '145, 219, 79', '255, 212, 140']
      : ['255, 134, 33', '118, 190, 52', '242, 178, 76']
  }

  function burst(cx, cy, power) {
    if (reduceQuery.matches) return
    const radius = 230
    for (const p of particles) {
      const px = p.x + p.ox
      const py = p.y + p.oy
      const dx = px - cx
      const dy = py - cy
      const dist = Math.hypot(dx, dy)
      if (dist > 0.1 && dist < radius) {
        const t = 1 - dist / radius
        const impulse = t * t * power * p.z
        p.kvx += (dx / dist) * impulse
        p.kvy += (dy / dist) * impulse - t * 2.2 * p.z
        p.energy = Math.min(1, p.energy + t * 0.9)
      }
    }
  }

  function render(animateStep) {
    ctx.clearRect(0, 0, width, height)
    const dark = darkQuery.matches
    const colors = palette(dark)
    const speed = Math.hypot(pointer.vx, pointer.vy)

    if (animateStep) {
      pointer.glow += ((pointer.active ? 1 : 0) - pointer.glow) * 0.08
    }

    if (pointer.glow > 0.01) {
      const aura = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 190)
      const peak = (dark ? 0.1 : 0.075) * pointer.glow
      aura.addColorStop(0, 'rgba(255, 134, 33, ' + peak.toFixed(3) + ')')
      aura.addColorStop(0.55, 'rgba(131, 202, 65, ' + (peak * 0.55).toFixed(3) + ')')
      aura.addColorStop(1, 'rgba(131, 202, 65, 0)')
      ctx.fillStyle = aura
      ctx.beginPath()
      ctx.arc(pointer.x, pointer.y, 190, 0, Math.PI * 2)
      ctx.fill()
    }

    const reach = 215
    for (const p of particles) {
      if (animateStep) {
        p.phase += 0.015 * p.z
        p.x += p.vx + Math.sin(p.phase) * 0.11 * p.z
        p.y += p.vy

        if (pointer.active) {
          const px = p.x + p.ox
          const py = p.y + p.oy
          const dx = px - pointer.x
          const dy = py - pointer.y
          const dist = Math.hypot(dx, dy)
          if (dist > 0.1 && dist < reach) {
            const t = 1 - dist / reach
            const falloff = t * t
            const nx = dx / dist
            const ny = dy / dist
            const ring = 48 + p.z * 28

            // Couple cursor glide velocity so nearby particles surf & leap with the mouse.
            p.kvx += pointer.vx * falloff * 0.12 * p.z
            p.kvy += pointer.vy * falloff * 0.12 * p.z

            if (dist > ring) {
              const pull = falloff * (0.16 + Math.min(speed, 26) * 0.009) * p.z
              p.kvx -= nx * pull
              p.kvy -= ny * pull
              const swirl = falloff * (0.16 + Math.min(speed, 22) * 0.007) * p.spin * p.z
              p.kvx += -ny * swirl
              p.kvy += nx * swirl
            } else {
              const bounce = ((ring - dist) / ring) * 0.78 * p.z
              p.kvx += nx * bounce
              p.kvy += ny * bounce
            }

            // Buoyant upward hop when cursor sweeps nearby.
            p.hop += 0.2 + Math.min(speed, 24) * 0.012
            const lift = (0.22 + Math.min(speed, 28) * 0.036) * falloff * p.z
            p.kvy -= lift * (0.65 + 0.55 * Math.sin(p.hop))
            p.kvx += Math.cos(p.hop) * lift * 0.32
            p.energy = Math.min(1, p.energy + falloff * (0.12 + Math.min(speed, 24) * 0.012))
          }
        }

        // Elastic spring back toward natural buoyant trajectory.
        p.kvx += -p.ox * 0.019
        p.kvy += -p.oy * 0.019
        p.kvx *= 0.9
        p.kvy *= 0.9
        p.ox += p.kvx
        p.oy += p.kvy
        p.energy *= 0.93

        if (p.y < -18) { p.y = height + 18; p.x = Math.random() * width; p.ox = p.oy = p.kvx = p.kvy = 0 }
        if (p.x < -18) p.x = width + 18
        else if (p.x > width + 18) p.x = -18
      }

      const drawX = p.x + p.ox
      const drawY = p.y + p.oy
      const radius = p.r * (1 + p.energy * 0.58)
      const rgb = colors[p.tone]
      const baseAlpha = Math.min(0.92, p.alpha * (dark ? 0.95 : 0.82) + p.energy * 0.42)

      if (p.energy > 0.08) {
        ctx.fillStyle = 'rgba(' + rgb + ',' + (p.energy * (dark ? 0.22 : 0.16)).toFixed(3) + ')'
        ctx.beginPath()
        ctx.arc(drawX, drawY, radius * 2.7, 0, Math.PI * 2)
        ctx.fill()
      }

      ctx.fillStyle = 'rgba(' + rgb + ',' + baseAlpha.toFixed(3) + ')'
      ctx.beginPath()
      ctx.arc(drawX, drawY, radius, 0, Math.PI * 2)
      ctx.fill()
    }

    if (animateStep) {
      pointer.vx *= 0.82
      pointer.vy *= 0.82
    }
  }

  function tick() {
    frame = 0
    if (stopped || document.hidden || reduceQuery.matches) return
    render(true)
    frame = requestAnimationFrame(tick)
  }

  function sync() {
    if (stopped) return
    if (reduceQuery.matches || document.hidden) {
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
      if (!document.hidden) render(false)
      return
    }
    if (!frame) frame = requestAnimationFrame(tick)
  }

  seed()
  render(false)
  sync()

  window.addEventListener('resize', () => { seed(); render(false); sync() }, { passive: true })
  window.addEventListener('pointermove', e => {
    if (pointer.active) {
      pointer.vx = Math.max(-36, Math.min(36, pointer.vx * 0.45 + (e.clientX - pointer.x) * 0.65))
      pointer.vy = Math.max(-36, Math.min(36, pointer.vy * 0.45 + (e.clientY - pointer.y) * 0.65))
    }
    pointer.x = e.clientX
    pointer.y = e.clientY
    pointer.active = true
  }, { passive: true })
  window.addEventListener('pointerdown', e => {
    pointer.x = e.clientX
    pointer.y = e.clientY
    pointer.active = true
    burst(e.clientX, e.clientY, 5.2)
  }, { passive: true })
  window.addEventListener('pointerleave', () => { pointer.active = false }, { passive: true })
  document.addEventListener('visibilitychange', sync)
  darkQuery.addEventListener?.('change', () => { render(false); sync() })
  reduceQuery.addEventListener?.('change', sync)

  return () => {
    stopped = true
    if (frame) { cancelAnimationFrame(frame); frame = 0 }
  }
}

async function api(path, body) {
  const response = await fetch('/platform/' + path, {
    method:body ? 'POST' : 'GET', headers:body ? {'content-type':'application/json'} : {},
    body:body ? JSON.stringify(body) : undefined, cache:'no-store', signal:AbortSignal.timeout(12000),
  }).catch(() => { throw new Error('没有连接到平台，请稍后重试。') })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '服务暂时不可用，请重试。')
  return data
}

function enter({destination, ticket}) {
  stopBackdrop?.()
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

async function connect() {
  if (loading) return
  loading = true
  el('auth').hidden = el('existing').hidden = el('retry').hidden = true
  el('loading').hidden = document.querySelector('.track').hidden = false
  el('title').textContent = '正在进入工作区'
  el('hint').textContent = el('username').value
  el('progress').textContent = '正在连接个人工作区…'
  try {
    let status = await api('workspace/ensure', {})
    let started
    while (status.state !== 'ready') {
      if (status.state === 'failed') {
        if (['volume_missing','identity_mismatch','account_check','volume_mismatch'].includes(status.failure)) {
          throw new Error('无法核对原工作区，已暂停启动。请联系管理员检查数据卷和账号。')
        }
        throw new Error('工作区未能启动，请重试或联系管理员。')
      }
      if (status.state==='starting') started??=Date.now()
      if ((started && Date.now()-started>180000) || status.state === 'stopped') throw new Error('工作区暂未就绪，请重新进入。')
      const waiting=status.state==='queued'
      el('progress').textContent = waiting ? (status.ahead ? '前面还有 '+status.ahead+' 人等待启动。':'正在等待可用资源。')+
        '准备好后会自动进入。' : '正在启动个人环境，准备文件和工具…'
      await new Promise(resolve => setTimeout(resolve,waiting&&status.ahead?2500:800))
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
  el('title').textContent = '首次登录，请修改初始密码'
  el('hint').textContent = '请输入管理员单独发给你的个人启用码，再设置新密码。'
  el('username').value = username
  el('password').value = password
  el('username').readOnly = el('password').readOnly = true
  el('passwordLabel').textContent = '初始密码'
  el('activationLabel').hidden = el('newPasswordLabel').hidden = el('confirmLabel').hidden = false
  el('activationCode').required = el('newPassword').required = el('confirm').required = true
  el('submit').textContent = '修改密码并进入工作区'
  el('existing').textContent = '返回登录'
  el('submit').disabled = el('existing').hidden = false
  el('activationCode').focus()
}

el('auth').addEventListener('submit',async event => {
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
  const username = el('username').value
  try {
    if (code) await api('activate', {invitation:code,password})
    else {
      const change = changing ? {newPassword,activationCode:el('activationCode').value.trim()} : {}
      const result = await api('login', {username,password,...change})
      if (result.mustChangePassword) return promptPasswordChange(username,password)
    }
    el('password').value = el('confirm').value = el('newPassword').value = el('activationCode').value = ''
    await connect()
  } catch (error) {
    el('error').textContent = error.message
    el('submit').disabled = false
  }
})
el('retry').onclick = connect
el('logout').onclick = async () => {
  try { await api('logout',{}); location.replace('/login') }
  catch (e) { el('progress').textContent = e.message }
}
window.addEventListener('pageshow',event => { if (event.persisted) location.reload() })
if (code) {
  document.title = '启用账号 · WorkThink'
  el('title').textContent = '启用工作账号'
  el('hint').textContent = '请设置 8 至 256 个字符的密码。'
  el('username').value = invitation.get('user') ?? ''
  el('username').readOnly = true
  el('passwordLabel').textContent = '设置密码'
  el('password').placeholder = '8 至 256 个字符'
  el('password').autocomplete = 'new-password'
  el('confirmLabel').hidden = el('existing').hidden = false
  el('confirm').required = true
  el('submit').textContent = '启用并进入工作区'
  el('password').focus()
} else {
  el('username').focus()
  if (location.pathname === '/') {
    api('session').then(data => {
      if (data.login && !el('submit').disabled && !el('username').value) {
        el('username').value = data.login
        return connect()
      }
    }).catch(e=>{ el('error').textContent = e.message })
  }
}
