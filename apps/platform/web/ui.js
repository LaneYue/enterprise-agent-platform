'use strict'
const el = id => document.getElementById(id)
const invitation = new URLSearchParams(location.hash.slice(1))
const code = invitation.get('activate')
history.replaceState(null, '', location.pathname)
let loading = false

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

el('auth').addEventListener('submit',async event => {
  event.preventDefault()
  if (el('submit').disabled) return
  const password = el('password').value
  if (code && password !== el('confirm').value) {
    el('error').textContent = '两次输入的密码不一致。'
    return
  }
  el('submit').disabled = true
  el('error').textContent = ''
  const username = el('username').value.trim().toLowerCase()
  try {
    if (code) await api('activate', {invitation:code,password})
    else await api('login', {username,password})
    el('password').value = el('confirm').value = ''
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
  document.title = '启用账号 · workthink'
  el('title').textContent = '启用工作账号'
  el('hint').textContent = '为你的账号设置一个至少 12 个字符的密码。'
  el('username').value = invitation.get('user') ?? ''
  el('username').readOnly = true
  el('passwordLabel').textContent = '设置密码'
  el('password').placeholder = '至少 12 个字符'
  el('password').autocomplete = 'new-password'
  el('password').minLength = 12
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
