'use strict'
const el=id=>document.getElementById(id)
const create=(tag,value,cls)=>{
  const element=document.createElement(tag)
  if(value!=null) element.textContent=String(value)
  if(cls) element.className=cls
  return element
}
const pages={
  people:['员工与工作区','员工首次进入时，平台会自动创建独立的工作区。','员工列表','导入数据表'],
  models:['模型用量','按员工管理模型授权和每月预算。','本月明细',''],
  resources:['运行资源','按需启动个人容器，空闲时释放计算资源。','个人容器','调整资源策略'],
  publishing:['技能发布','查看员工提交的版本，选择可使用该技能的同事。','团队技能',''],
  events:['操作记录','按时间查看账号、授权和工作区的最近 100 条记录。','近期操作',''],
}
const stateNames={new:'未进入',starting:'启动中',queued:'等待中',ready:'运行中',failed:'异常',stopped:'已停止',
  disabled:'已停用',waiting:'待启用'}
const eventNames={admin_login:'管理员登录',admin_logout:'管理员退出',invitation_issued:'发出邀请',login:'登录',
  logout:'退出登录',activated:'启用账号',model_granted:'授予模型访问',model_revoked:'撤销模型访问',enabled:'恢复账号',
  skill_save:'保存个人技能',skill_restore:'恢复技能版本',skill_toggle:'更新技能状态',skill_delete:'删除个人技能',
  skill_share:'申请共享技能',skill_cancel:'撤回共享申请',skill_approved:'发布团队技能',skill_revoked:'下架团队技能',skill_rejected:'退回共享申请',
  scheduled_wake:'定时任务唤醒工作区',
  department_changed:'调整员工部门',
  data_published:'登记数据表',data_granted:'授予数据访问',data_revoked:'撤销数据访问',
  data_read:'读取企业数据',data_denied:'数据访问被拒绝',
  disabled:'停用账号',budget_changed:'调整模型预算或范围',policy_changed:'调整运行策略',wake_requested:'请求进入工作区',
  starting:'启动容器',ready:'工作区就绪',stopped:'容器已停止',sleeping:'准备休眠',idle_stopped:'空闲休眠',
  sleep_failed:'休眠未完成',archived_result:'保存交付版本',archived_original:'保存上传原件',volume_missing:'未找到个人卷',
  account_check:'账号检查未通过',startup_timeout:'容器启动超时',docker_failed:'容器操作失败',image_changed:'镜像不匹配'}
const sources={off:'未授权',platform:'平台专用', 'local-dsh':'宿主 DSH'}
const families={all:'Flash 和 Pro',flash:'仅 Flash',pro:'仅 Pro'}
const status=row=>row.enabled===false?'disabled':row.state
const amount=value=>'¥'+Number(value).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:4})
const fmt=n=>Number(n).toLocaleString('zh-CN')
const date=s=>s?new Date(s).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—'
const size=bytes=>bytes>1073741824?(bytes/1073741824).toFixed(2)+' GiB':(bytes/1048576).toFixed(1)+' MiB'
let view='people',data=null,loading=false,submit,toast
let session=new AbortController()
const scheme=matchMedia('(prefers-color-scheme: dark)')
const modes=['跟随系统','浅色','深色']
let appearance=Number(localStorage.getItem('workthink-admin-theme'))||0
function paint() {
  const dark=appearance===2 || (appearance===0 && scheme.matches)
  document.body.toggleAttribute('data-ds-dark-theme',dark)
  el('setting').textContent='外观 · '+modes[appearance]
  el('appearance').title='外观 · '+modes[appearance]+'，点击切换'
  el('appearance').setAttribute('aria-label',el('appearance').title)
}
scheme.addEventListener('change',paint)
el('appearance').onclick=()=>{
  appearance=(appearance+1)%modes.length
  localStorage.setItem('workthink-admin-theme',String(appearance))
  paint()
}
paint()
function collapse(active) {
  el('app').classList.toggle('compact',active)
  el('toggle').title=active?'展开侧边栏':'收起侧边栏'
  el('toggle').setAttribute('aria-label',el('toggle').title)
  el('toggle').setAttribute('aria-expanded',String(!active))
}
for(const item of document.querySelectorAll('nav button,#invite,#logout')) {
  item.title=item.textContent.trim()
  item.setAttribute('aria-label',item.title)
}
el('toggle').onclick=()=>{
  const active=!el('app').classList.contains('compact')
  localStorage.setItem('workthink-admin-rail',active?'1':'0')
  collapse(active)
}
collapse(localStorage.getItem('workthink-admin-rail')==='1')
el('invite').onclick=()=>invite()
const message=text=>{
  el('toast').textContent=text
  el('toast').hidden=false
  clearTimeout(toast)
  toast=setTimeout(()=>el('toast').hidden=true,3500)
}
function lock(text) {
  session.abort()
  session=new AbortController()
  loading=false
  el('refresh').disabled=false
  el('apply').disabled=false
  el('toast').hidden=true
  el('search').value=''
  data=null
  el('modal').close()
  el('app').hidden=true
  el('locked').hidden=false
  el('reason').textContent=text
  el('how').hidden=false
  for (const id of ['rows','fields','metrics']) el(id).replaceChildren()
}
async function request(path,body) {
  const {signal}=session
  const response=await fetch('/api/'+path,{method:body?'POST':'GET',
    headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,
    cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(path==='model'?140000:path==='import'?45000:18000)])})
    .catch(()=>{throw Error('管理服务连接中断，请检查调度器。')})
  const result=await response.json()
  signal.throwIfAborted()
  if(response.status===401) lock(result.error)
  if(!response.ok) throw Error(result.error||'操作失败。')
  return result
}

function button(text,onClick) {
  const b=create('button',text,'text')
  b.type='button'
  b.onclick=onClick
  return b
}
const paragraph=text=>create('p',text)
function field(title,value,type='text',attrs={}) {
  const label=create('label',title)
  const input=create('input')
  Object.assign(input,{type,value,...attrs})
  label.append(input)
  el('fields').append(label)
  return input
}
function select(title,choices,value) {
  const label=create('label',title)
  const input=create('select')
  for (const [key,name] of Object.entries(choices)) input.add(new Option(name,key))
  input.value=value
  label.append(input)
  el('fields').append(label)
  return input
}
function dialog(title,action,fn,danger=false) {
  el('title').textContent=title
  el('fields').replaceChildren()
  el('problem').textContent=''
  el('apply').textContent=action
  el('apply').classList.toggle('danger',danger)
  el('cancel').textContent='取消'
  submit=fn
  if(!el('modal').open) el('modal').showModal()
}
function invite(login='') {
  dialog(login?'重新邀请':'邀请员工','生成启用链接',async()=>{
    const {url}=await request('invite',{login:name.value.trim().toLowerCase()})
    dialog('启用链接已生成','复制链接',async()=>{
      try {await navigator.clipboard.writeText(url)} catch {
        address.focus();address.select();throw Error('请按 Ctrl+C 复制选中的链接。')
      }
      return '已复制启用链接。'
    })
    el('cancel').textContent='关闭'
    el('fields').append(paragraph('仅交给账号本人。链接在 24 小时内可用一次，请在这台开发机上打开。'))
    const address=create('textarea')
    address.value=url
    address.readOnly=true
    address.setAttribute('aria-label','启用链接')
    el('fields').append(address)
    return false
  })
  const name=field('员工账号',login,'text',{maxLength:32,required:true,readOnly:!!login,placeholder:'例如 zhangsan'})
  el('fields').append(paragraph(login?'生成后原邀请将失效。':'使用小写字母、数字、下划线或连字符，开头须为字母或数字。'))
  name.focus()
}
const departments=()=>[...new Set(data.employees.filter(s=>s.enabled&&s.department).map(s=>s.department))].sort()
function changeDepartment(row) {
  dialog('所属部门 · '+row.login,'保存部门',async()=>{
    await request('department',{login:row.login,previous:row.department,department:value.value.trim()})
    return '所属部门已更新。'
  })
  const value=field('所属部门',row.department??'','text',{maxLength:48,placeholder:'例如 销售部'})
  const suggestions=create('datalist')
  suggestions.id='departments'
  value.setAttribute('list',suggestions.id)
  for(const name of departments()) suggestions.append(new Option(name,name))
  el('fields').append(suggestions,paragraph('可选已有部门或填写新名称。清空可移出部门。按部门发布的技能随成员调整，单独授予的技能和数据表权限保持不变。'))
  value.focus()
}
function account(row) {
  const action=row.enabled?'停用账号':'恢复账号'
  dialog(action+' · '+row.login,action,async()=>{
    await request('enabled',{login:row.login,enabled:!row.enabled})
    return row.enabled?'账号已停用，正在释放容器。':'已恢复账号，员工可以重新登录。'
  },row.enabled)
  el('fields').append(paragraph(row.enabled?'将撤销全部登录并停止此人的容器，未保存的编辑或任务可能丢失。个人卷和历史记录会保留。':
    '恢复后须重新登录。原工作区和已配置的模型授权将继续可用。'))
}
function budget(row) {
  dialog('模型预算 · '+row.login,'保存',async()=>{
    await request('budget',{login:row.login,monthlyFen:limit.value===''?null:Math.round(limit.valueAsNumber*100),models:family.value})
    return '模型预算和范围已更新。'
  })
  const family=select('允许的模型',families,row.models)
  const limit=field('每月预算（元）',row.monthlyFen==null?'':row.monthlyFen/100,'number',
    {min:0,max:1000000,step:'0.01',placeholder:'不设上限'})
  el('fields').append(paragraph('留空表示不设上限，填 0 暂停新请求。按北京时间自然月累计。请求开始前按最大上下文和输出上限预留，余额不足时不会发给模型。'))
}
function grant(row) {
  dialog('模型授权 · '+row.login,'确认变更',async()=>{
    await request('model',{login:row.login,source:source.value,restart:restart.checked})
    return source.value==='off'?'授权已撤销。':restart.checked?'授权已更新，工作区已恢复。':'授权已更新，下次启动工作区时生效。'
  })
  const source=select('宿主凭据来源',sources,row.source)
  const label=create('label',null,'check'),restart=create('input')
  restart.type='checkbox'
  restart.disabled=row.state!=='ready'
  label.append(restart,document.createTextNode('已确认员工保存编辑，立即重启个人容器'))
  el('fields').append(paragraph('启用后员工请求会通过所选凭据发往 DeepSeek，可能产生费用。请先确认数据范围和付费授权。'),label,
    paragraph('工作区在线时可启用。撤销会立即拒绝后续请求。正在工作时请勿重启。'))
}
function importTable() {
  const records=new Map(data.datasets.map(d=>[d.name,d]))
  const fresh='table_'+crypto.randomUUID().slice(0,8)
  let proof=null,version=0
  dialog('导入数据表','核对明细',async()=>{
    const selected=records.get(target.value)
    const file=source.files[0]
    if(!file?.size||file.size>4194304) throw Error('请选择 4 MiB 以内的文件。')
    const format=file.name.split('.').at(-1).toLowerCase()
    if(!['xlsx','csv','tsv'].includes(format)) throw Error('请使用 XLSX、CSV 或 TSV 文件。')
    const current=version
    const args={format,name:code.value.trim(),title:title.value.trim(),description:description.value.trim(),
      sheet:sheet.value,header:header.valueAsNumber,encoding:encoding.value,previous:selected?.revision,proof}
    const bytes=await new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onerror=()=>reject(Error('无法读取文件。'))
      reader.onload=()=>resolve(reader.result.split(',')[1])
      reader.readAsDataURL(file)
    })
    if(!source.isConnected||current!==version) return false
    const result=await request('import',{...args,bytes})
    if(result.revision) return '已登记 '+result.name+' 第 '+result.revision+' 版，请为员工分配数据权限。'
    if(!source.isConnected||current!==version) return false
    if(result.sheets) {
      sheet.replaceChildren(new Option('请选择工作表',''))
      for (const name of result.sheets) sheet.add(new Option(name,name))
      sheet.parentElement.hidden=false
      sheet.required=true
      sheet.focus()
      throw Error('该文件包含多个工作表，请选择要导入的一张。')
    }
    proof=result.proof
    summary.textContent=result.sheet+' · '+result.count+' 条数据 · 跳过 '+result.blank+' 个空行。字段包括 '+result.fields.join('、')+'。'+
      (selected?'替换将撤销此表的全部现有授权。':'登记后默认无人可读，请在员工列表中授权。')
    el('apply').textContent=selected?'确认替换':'确认登记'
    el('apply').classList.toggle('danger',!!selected)
    summary.scrollIntoView({block:'nearest'})
    return false
  })
  const target=select('登记方式',Object.fromEntries([['','新建数据表'],...data.datasets.map(d=>
    [d.name,'替换 '+d.title+' · '+d.name+' · 第 '+d.revision+' 版'])]),'')
  if(!records.size) target.parentElement.hidden=true
  const source=field('数据文件','','file',{accept:'.xlsx,.csv,.tsv',required:true})
  const sheet=select('工作表',{'':'请选择工作表'},'')
  sheet.parentElement.hidden=true
  const title=field('表名','','text',{required:true,maxLength:48,placeholder:'例如 区域回款'})
  const description=field('适用场景','','text',{required:true,maxLength:240,placeholder:'说明数据范围、单位和统计口径'})
  const code=field('数据标识',fresh,'text',{required:true,maxLength:32,pattern:'[a-z][a-z0-9_]{0,31}'})
  const header=field('表头所在行',1,'number',{min:1,max:1000,step:1,required:true})
  const encoding=select('文件编码',{'':'UTF-8',gb18030:'GB 18030','utf-16':'UTF-16'},'')
  encoding.parentElement.hidden=true
  const summary=paragraph('')
  el('fields').append(paragraph('支持 XLSX、CSV、TSV，最大 4 MiB。请只导入已获授权的明细，公式需先在副本中转为已核对的值。'),summary)
  for(const node of [target,source,title,description,code,header,encoding,sheet]) node.oninput=()=>{
    version++
    proof=null
    summary.textContent=''
    el('apply').textContent='核对明细'
    el('apply').classList.remove('danger')
  }
  source.onchange=()=>{
    sheet.required=false
    sheet.value=''
    sheet.parentElement.hidden=true
    encoding.value=''
    const file=source.files[0]
    encoding.parentElement.hidden=!file||/\.xlsx$/i.test(file.name)
    if(file&&!title.value) title.value=file.name.replace(/\.[^.]+$/,'').slice(0,48)
  }
  target.onchange=()=>{
    const prior=records.get(target.value)
    title.value=prior?.title??''
    description.value=prior?.description??''
    code.value=prior?.name??fresh
    code.readOnly=!!prior
  }
}
function dataAccess(row) {
  const entries=new Map(data.datasets.map(d=>[d.name,d]))
  const allowed=d=>d.readers.includes(row.login)
  dialog('数据授权 · '+row.login,'确认授权',async()=>{
    const item=entries.get(view.value)
    const enabled=!allowed(item)
    await request('data',{login:row.login,name:item.name,revision:item.revision,enabled})
    return enabled?'已授予该版本的读取权限。':'已撤销该版本的读取权限。'
  })
  const view=select('数据表',Object.fromEntries(data.datasets.map(d=>[d.name,d.title+' · '+d.name+' · '+(allowed(d)?'已授权':'未授权')])),
    data.datasets[0].name)
  const description=paragraph(''),summary=paragraph(''),warning=paragraph('')
  el('fields').append(description,summary,warning)
  const renderScope=()=>{
    const item=entries.get(view.value)
    const granted=allowed(item)
    description.textContent=item.description
    summary.textContent='第 '+item.revision+' 版 · '+item.count+' 行 · '+item.fields.join('、')
    warning.textContent=granted?'撤销会阻止后续读取。已导入个人工作区的副本仍会保留。':
      '授权后该员工和本人的 Agent 可以读取整张表并生成个人副本。请先核对数据范围。'
    el('apply').textContent=granted?'确认撤销':'确认授权'
    el('apply').classList.toggle('danger',granted)
  }
  view.onchange=renderScope
  renderScope()
}
function resources() {
  const p=data.policy
  dialog('调整资源策略','保存策略',async()=>{
    await request('policy',{max_running:running.valueAsNumber,max_starting:starting.valueAsNumber,idle_minutes:day.valueAsNumber,
      after_hours_minutes:night.valueAsNumber,archive_mib:archive.valueAsNumber,auto_sleep:auto.checked})
    return '运行策略已保存。'
  })
  const number=(title,value,max)=>field(title,value,'number',{required:true,min:1,max,step:1})
  const running=number('运行实例上限',p.max_running,64)
  const starting=number('同时启动上限',p.max_starting,10)
  const archive=number('每位员工的文件存档上限（MiB）',p.archive_mib,102400)
  const label=create('label',null,'check'),auto=create('input')
  auto.type='checkbox';auto.checked=p.auto_sleep
  label.append(auto,document.createTextNode('开启空闲自动休眠'))
  el('fields').append(label)
  const day=number('工作时段空闲分钟数',p.idle_minutes,1440)
  const night=number('其他时段空闲分钟数',p.after_hours_minutes,1440)
  el('fields').append(paragraph('工作时段为北京时间周一至周五 9 时到 18 时。有人等待时可提前回收空闲满 5 分钟的实例，运行中的任务会保留。'))
}
async function review(row,decision) {
  const {id,command,revision,login}=row
  const action={approve:'确认发布',reject:'退回申请',revoke:'确认下架'}[decision]
  let snapshot
  try { snapshot=await request('review',{id,decision:'preview'}) }
  catch(error){message(error.message);return}
  const choices=[]
  let scope
  dialog(snapshot.title,action,async()=>{
    const audience=scope?.value==='all'?'all':scope?.value.startsWith('department/')?
      {department:scope.value.slice('department/'.length)}:choices.filter(c=>c.checked).map(c=>c.value)
    if(decision==='approve' && Array.isArray(audience) && !audience.length) throw Error('请先选择至少一位员工。')
    await request('review',{id,decision,audience})
    return {approve:'已发布 /'+command,reject:'申请已退回。',revoke:'团队技能已下架。'}[decision]
  },decision!=='approve')
  const fields=el('fields')
  fields.append(paragraph(login+' 提交 · 第 '+revision+' 版 · /'+command),
    create('div',snapshot.description),create('pre',snapshot.content,'skill-content'))
  if(decision==='approve') {
    fields.append(paragraph('请核对内容与适用范围。新版本会替换此前发布的版本，员工的工具和文件权限保持不变。'))
    const groups=Object.fromEntries(departments().map(name=>['department/'+name,'部门 · '+name+'（随成员变更）']))
    scope=select('可用范围',{selected:'指定员工',...groups,all:'全体员工（含以后新增的账号）'},'selected')
    const list=create('div',null,'audience')
    for (const {login,enabled} of data.employees) if(enabled) {
      const label=create('label',null,'check'),input=create('input')
      input.type='checkbox'
      input.value=login
      choices.push(input)
      label.append(input,document.createTextNode(login))
      list.append(label)
    }
    scope.onchange=()=>{list.hidden=scope.value!=='selected'}
    fields.append(list)
  } else fields.append(paragraph(decision==='reject'?'退回后，员工仍可使用自己的技能并重新提交。':
    '下架后将停止提供此版本，已进入对话的内容和历史成果仍会保留。'))
}
function skillRow(row) {
  const pending=row.state==='pending'
  const tag=create('span',pending?'待审核':'已发布','tag '+(pending?'waiting':'ready'))
  const actions=create('div',null,'actions')
  if(pending) actions.append(button('审核发布',()=>review(row,'approve')),button('退回',()=>review(row,'reject')))
  else actions.append(button('查看与下架',()=>review(row,'revoke')))
  const scope=stack(pending?'待选择':row.department?'部门 · '+row.department:row.audience?row.audience.length+' 人':'全体员工')
  if(row.audience) scope.title=row.audience.join('、')
  const name=stack(row.title,'/'+row.command+' · 第 '+row.revision+' 版')
  name.className='skill-name'
  return cells([name,row.login,tag,scope,date(row.created_at),num(actions)])
}
function cells(values,head=false) {
  const tr=create('tr')
  for(const item of values) {
    const {content,right}=item?.right?item:{content:item}
    const cell=create(head?'th':'td',null,right?'num':null)
    if (content instanceof Node) cell.append(content)
    else cell.textContent=content??'—'
    tr.append(cell)
  }
  return tr
}
const num=content=>({content,right:true})
function stack(top,bottom) {
  const v=create('div')
  v.append(create('span',top))
  if(bottom) v.append(create('small',bottom))
  return v
}
function rowFor(row) {
  const person=create('div',null,'user')
  const identity=create('div')
  identity.append(create('b',row.login))
  if(view==='people'&&row.state!=='waiting') {
    const edit=button(row.department||'设置部门',()=>changeDepartment(row))
    edit.className='department'
    edit.setAttribute('aria-label','设置部门 '+row.login)
    edit.title=row.department?'调整部门 · '+row.department:'设置所属部门'
    identity.append(edit)
  }
  person.append(create('span',row.login.slice(0,1),'initial'),identity)
  const state=status(row)
  const tag=create('span',state==='ready'&&row.draining?'即将休眠':stateNames[state]||state,'tag '+state)
  const actions=create('div',null,'actions')
  if(state==='waiting') return cells([person,tag,'—',num('—'),'有效至 '+date(row.expires_at),num(button('重新邀请',()=>invite(row.login)))])
  if(view==='people') {
    actions.append(button('模型授权',()=>grant(row)))
    if(data.datasets.length) actions.append(button('数据授权',()=>dataAccess(row)))
    actions.append(button(row.enabled?'停用':'恢复',()=>account(row)))
    return cells([person,tag,sources[row.source],num(stack(amount(row.amount),row.monthlyFen==null?'不限额':'上限 '+amount(row.monthlyFen/100))),
      date(row.lastActive),num(actions)])
  }
  if(view==='models') {
    actions.append(button('授权',()=>grant(row)),button('预算',()=>budget(row)))
    return cells([person,stack(sources[row.source],families[row.models]),num(stack(fmt(row.requests),'受限 '+fmt(row.limited))),
      num(stack(fmt(row.tokens),'已缓存 '+fmt(row.cached))),num(stack(amount(row.amount),'预留 '+amount(row.held))),
      num(row.monthlyFen==null?'不限额':amount(row.monthlyFen/100)),num(actions)])
  }
  const monitor=state==='ready'?(!row.fresh?'等待上报':row.busy?'任务中':'空闲'):row.failure
  return cells([person,tag,row.nextRun?stack(monitor||'待唤醒','下一次 '+date(row.nextRun)):monitor,num(row.metrics?.cpu),num(row.metrics?.mem),num(row.metrics?.pids),
    num(stack(size(row.bytes),row.archiveError?'归档异常':row.pending?'待存 '+row.pending:row.files+' 份'))])
}
function render() {
  if(!data) return
  const [title,desc,list,action]=pages[view]
  document.title=title+' · workthink'
  for(const id of Object.keys(pages)) {
    if(view===id) el(id).setAttribute('aria-current','page')
    else el(id).removeAttribute('aria-current')
  }
  el('heading').textContent=title
  el('description').textContent=desc
  el('primary').hidden=!action
  el('primary').textContent=action
  el('primary').onclick=view==='people'?importTable:resources
  el('filter').hidden=view!=='people'
  el('list-title').textContent=list
  el('deployment').textContent=data.stack+' · 本机 '+new URL(data.origin).port
  el('health').textContent=data.online?'调度器在线':'调度器离线'
  el('health').classList.toggle('off',!data.online)
  const people=data.employees
  const running=people.filter(r=>r.state==='ready').length
  const waiting=people.filter(r=>r.state==='queued').length
  const sum=key=>people.reduce((a,r)=>a+r[key],0)
  const p=data.policy
  const cards=view==='resources'?[
    ['运行实例',running+' / '+p.max_running,'等待启动 '+waiting+' 人'],
    ['主机可用内存',data.availableMiB==null?'—':(data.availableMiB/1024).toFixed(1)+' GiB','Docker 所在 Linux 环境'],
    ['工作时段休眠',p.auto_sleep?p.idle_minutes+' 分钟':'已关闭',p.auto_sleep?'其他时段 '+p.after_hours_minutes+' 分钟':'仅手动停止'],
    ['已存档',size(sum('bytes')),sum('files')+' 份文件版本'],
  ]:[
    ['员工账号',people.length,'已启用 '+people.filter(r=>r.enabled).length+' 人 · 待启用 '+data.pending.length+' 人'],
    ['运行中工作区',running+' / '+p.max_running,'等待启动 '+waiting+' 人'],
    ['本月 Token',fmt(sum('tokens')),'共 '+fmt(sum('requests'))+' 次请求'],
    ['本月估算费用',amount(sum('amount')),'另有 '+amount(sum('held'))+' 预留'],
  ]
  el('metrics').hidden=view==='events'||view==='publishing'
  el('metrics').replaceChildren(...cards.map(([label,value,sub])=>{
    const card=create('div')
    card.append(create('span',label),create('strong',value),create('small',sub))
    return card
  }))
  const columns={
    people:['账号','工作区','模型授权',num('本月费用'),'最近活动',num('操作')],
    models:['账号','模型来源',num('本月请求'),num('Token'),num('估算费用'),num('月预算'),num('操作')],
    resources:['账号','工作区','任务状态',num('CPU'),num('内存'),num('进程数'),num('文件存档')],
    publishing:['技能与版本','提交人','状态','可用范围','提交时间',num('操作')],
    events:['时间','关联账号','操作'],
  }
  el('head').replaceChildren(cells(columns[view],true))
  const isSkill=view==='publishing'
  el('search').placeholder=isSkill?'搜索技能或账号':'搜索账号'
  el('search').setAttribute('aria-label',el('search').placeholder)
  const items=isSkill?data.reviews:view==='events'?data.events:view==='people'?[...people,...data.pending.map(r=>({...r,state:'waiting'}))]:people
  const rows=items.filter(r=>(isSkill?[r.login,r.title,r.command,r.department].join(' '):[r.login||'平台',r.department].join(' ')).toLowerCase().includes(el('search').value.trim().toLowerCase()) &&
    (view!=='people'||!el('filter').value||el('filter').value===status(r)))
  el('rows').replaceChildren(...rows.map(r=>isSkill?skillRow(r):view==='events'?cells([
    new Date(r.occurred_at).toLocaleString('zh-CN'),r.login||'平台',stack(eventNames[r.kind]||r.kind,r.resource)]):rowFor(r)))
  for (const row of el('rows').rows) for (const cell of row.cells) {
    cell.dataset.label=el('head').rows[0].cells[cell.cellIndex].textContent
  }
  el('count').textContent='共 '+rows.length+(isSkill?' 项':view==='events'?' 条记录':' 人')
  el('time').textContent='更新于 '+new Date().toLocaleTimeString('zh-CN',{hour12:false})
  el('empty').hidden=!!rows.length
  el('empty').textContent=items.length?'没有匹配的记录。':isSkill?'员工在技能库申请共享后，可在这里审核并发布。':view==='people'?'还没有员工。点击「邀请员工」生成第一个启用链接。':'暂无记录'
  el('note').textContent=view==='models'?'用量按北京时间自然月汇总。费用按模型返回的 Token 估算，未结算的请求会保留预留金额。实际费用以服务商账单为准。':
    view==='resources'?'每个工作区最多使用 2 个 CPU、2 GiB 内存和 512 个进程。降低运行上限不会打断正在执行的任务。':''
}
async function load() {
  if (loading) return
  const {signal}=session
  loading=true
  el('refresh').disabled=true
  try {
    const overview=await request('overview')
    if(signal.aborted) return
    data=overview
    el('locked').hidden=true
    el('app').hidden=false
    el('warning').hidden=true
    render()
  } catch(error) {
    if(signal.aborted) return
    if(!data) lock(error.message)
    else { el('warning').hidden=false;el('warning').textContent=error.message }
  } finally {if(!signal.aborted) {loading=false;el('refresh').disabled=false}}
}
for (const id of Object.keys(pages)) el(id).onclick=()=>{
  view=id
  el('search').value=''
  el('filter').value=''
  render()
}
el('search').oninput=el('filter').onchange=render
el('refresh').onclick=load
el('logout').onclick=async()=>{
  const {signal}=session
  try {
    await request('logout',{})
    if(!signal.aborted) lock('已退出管理后台。')
  } catch(error) {if(!signal.aborted) message(error.message)}
}
el('close').onclick=el('cancel').onclick=()=>el('modal').close()
el('modal').onclose=()=>{el('fields').replaceChildren();submit=null}
el('form').onsubmit=async event=>{
  event.preventDefault()
  if (el('apply').disabled || !submit) return
  const {signal}=session
  el('apply').disabled=true
  el('problem').textContent=''
  try {
    const result=await submit()
    if(signal.aborted) return
    if (result!==false) {el('modal').close();message(result)}
    await load()
  } catch(error) {if(!signal.aborted) el('problem').textContent=error.message}
  finally {if(!signal.aborted) el('apply').disabled=false}
}
async function init() {
  const ticket=new URLSearchParams(location.hash.slice(1)).get('ticket')
  history.replaceState(null,'',location.pathname)
  if(ticket) {
    try {await request('session',{ticket})} catch(error){lock(error.message);return}
  }
  await load()
}
setInterval(()=>{if(data&&!document.hidden&&!el('modal').open) void load()},30000)
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload()})
void init()
