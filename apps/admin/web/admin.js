'use strict'
const el=id=>document.getElementById(id)
const create=(tag,value,cls)=>{
  const element=document.createElement(tag)
  if(value!=null) element.textContent=String(value)
  if(cls) element.className=cls
  return element
}
const pages={
  home:['管理首页','查看工作区运行情况与本月模型消耗。','员工列表','导入数据表'],
  providers:['模型供应商','管理接口、模型和服务端密钥。'],
  ledger:['Token 明细','按员工、供应商、模型和日期核对每次请求的 Token 用量。'],
  groups:['用户组与授权','跨部门管理成员，分配模型、技能、应用、工具与数据表。'],
  apps:['应用与连接器','维护应用版本和公共配置。员工在自己的工作区连接个人账号。'],
  mcp:['MCP 服务','登记企业只读工具，按需向员工开放。'],
  maintenance:['系统设置','查看平台配置，管理加密备份和独立恢复。'],
  people:['员工与工作区','员工首次进入时，平台会自动创建独立的工作区。','员工列表','导入数据表'],
  models:['模型用量','查看每位员工的 Token 消耗和可用模型。','本月用量','Token 明细'],
  resources:['运行资源','按需启动个人容器，空闲时释放计算资源。','个人容器','调整资源策略'],
  publishing:['技能发布','查看员工提交的版本，选择可使用该技能的同事。','团队技能',''],
  events:['操作记录','查看登录、管理变更和工具调用记录。'],
}
const stateNames={new:'未进入',starting:'启动中',queued:'等待中',ready:'运行中',failed:'异常',stopped:'已停止',
  disabled:'已停用',waiting:'待启用'}
const eventNames={admin_login:'管理员登录',admin_logout:'管理员退出',admin_account_set:'设置管理员账号',invitation_issued:'发出邀请',login:'登录',
  enterprise_created:'创建企业技能',enterprise_imported:'导入企业技能',enterprise_update:'升级企业技能',enterprise_rollback:'回退企业技能',
  logout:'退出登录',activated:'启用账号',model_default:'设置默认模型',model_granted:'授予模型访问',model_revoked:'撤销模型访问',enabled:'恢复账号',
  skill_save:'保存个人技能',skill_restore:'恢复技能版本',skill_toggle:'更新技能状态',skill_delete:'删除个人技能',
  skill_share:'申请共享技能',skill_cancel:'撤回共享申请',skill_approved:'发布团队技能',skill_revoked:'下架团队技能',skill_rejected:'退回共享申请',
  scheduled_wake:'定时任务唤醒工作区',
  group_created:'创建用户组',group_dissolved:'解散用户组',group_joined:'加入用户组',group_left:'离开用户组',group_renamed:'用户组改名',
  legacy_imported:'迁移旧账号',password_changed:'首次登录修改密码',password_upgraded:'升级密码存储格式',
  password_reset:'重置密码',department_maintained:'维护部门',resource_granted:'分配权限',resource_revoked:'撤销权限',
  mcp_registered:'登记 MCP 服务',mcp_updated:'更新 MCP 服务',mcp_checked:'测试 MCP 服务',mcp_enabled:'启用 MCP 服务',
  mcp_disabled:'停用 MCP 服务',mcp_call:'调用 MCP 工具',mcp_denied:'MCP 访问被拒绝',
  app_published:'发布应用',app_enabled:'启用应用',app_disabled:'停用应用',
  provider_save:'保存供应商',provider_delete:'删除供应商',provider_enable:'启用供应商',provider_disable:'停用供应商',
  maintenance_schedule:'设置备份计划',maintenance_queued:'提交维护操作',maintenance_success:'维护完成',maintenance_failed:'维护失败',
  maintenance_deferred:'维护延后',maintenance_repair:'等待修复',
  department_changed:'调整员工部门',
  data_published:'登记数据表',data_granted:'授予数据访问',data_revoked:'撤销数据访问',
  data_read:'读取企业数据',data_denied:'数据访问被拒绝',
  disabled:'停用账号',budget_changed:'调整旧版模型策略',model_scope_changed:'调整模型范围',policy_changed:'调整运行策略',wake_requested:'请求进入工作区',
  starting:'启动容器',ready:'工作区就绪',stopped:'容器已停止',sleeping:'准备休眠',idle_stopped:'空闲休眠',
  sleep_failed:'休眠未完成',archived_result:'保存交付版本',archived_original:'保存上传原件',volume_missing:'未找到个人卷',
  network_capacity:'个人网络地址不足，请检查部署网段',network_config:'个人网络或代理配置无效，请检查部署配置',
  account_check:'账号检查未通过',startup_timeout:'容器启动超时',docker_failed:'容器操作失败',image_changed:'镜像不匹配'}
const sources={off:'未授权',platform:'平台专用', 'local-dsh':'宿主 DSH',managed:'已登记供应商'}
const families={all:'Flash 和 Pro',flash:'仅 Flash',pro:'仅 Pro'}
const status=row=>row.enabled===false?'disabled':row.state
const fmt=n=>Number(n).toLocaleString('zh-CN')
const date=s=>s?new Date(s).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—'
const size=bytes=>bytes>1073741824?(bytes/1073741824).toFixed(2)+' GiB':(bytes/1048576).toFixed(1)+' MiB'
let view='home',data=null,loading=false,submit,toast
let session=new AbortController()
let section=new AbortController()
const extensions={providers:renderProviders,events:reportPage(false),ledger:reportPage(true),
  groups:renderGroups,mcp:renderMcp,apps:renderApps,maintenance:renderMaintenance}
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
const customSelect=typeof CSS!=='undefined'&&CSS.supports?.('appearance','base-select')
function enhanceSelect(node) {
  if(!customSelect||!node||node.querySelector('selectedcontent')) return node
  const trigger=document.createElement('button')
  trigger.type='button'
  trigger.tabIndex=-1
  trigger.setAttribute('aria-hidden','true')
  trigger.append(document.createElement('selectedcontent'))
  node.prepend(trigger)
  return node
}
function setOptions(node,...items) {
  const trigger=node.firstElementChild?.tagName==='BUTTON'?node.firstElementChild:null
  if(trigger) node.replaceChildren(trigger,...items)
  else node.replaceChildren(...items)
}
enhanceSelect(el('filter'))
for(const item of document.querySelectorAll('nav button,#invite,#setup,#logout')) {
  const label=item.textContent.trim()
  item.dataset.title=label
  item.title=label
  item.setAttribute('aria-label',label)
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
  section.abort()
  el('extension').replaceChildren()
  delete reportFilters.usage
  delete reportFilters.audit
  session.abort()
  session=new AbortController()
  loading=false
  el('refresh').disabled=false
  busyDialog(false)
  el('toast').hidden=true
  el('search').value=''
  data=null
  el('modal').close()
  el('app').hidden=true
  el('locked').hidden=false
  el('reason').textContent=text
  el('how').hidden=false
  for (const id of ['rows','fields','metrics']) el(id).replaceChildren()
  for (const badge of document.querySelectorAll('.nav-badge')) badge.remove()
  for (const item of document.querySelectorAll('nav button')) if(item.dataset.title) item.title=item.dataset.title
}
async function request(path,body) {
  const {signal}=session
  const response=await fetch('/api/'+path,{method:body?'POST':'GET',
    headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,
    cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(path==='model'||path==='report'?140000:['provider','mcp','apps','import'].includes(path)?45000:18000)])})
    .catch(()=>{throw Error('管理服务连接中断，请检查调度器。')})
  if(response.ok&&path==='report'&&body.export)return response.blob()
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
function actionButton(text,onClick,variant) {
  const b=button(text,onClick)
  if(variant) b.classList.add('action-'+variant)
  return b
}
function actionSep() {
  const s=create('span',null,'action-sep')
  s.setAttribute('aria-hidden','true')
  return s
}
function setNavBadge(id,count,danger=false,unit='') {
  const navBtn=el(id)
  if(!navBtn)return
  const base=navBtn.dataset.title||navBtn.getAttribute('aria-label')||''
  let badge=navBtn.querySelector('.nav-badge')
  if(!count) {
    badge?.remove()
    if(base) navBtn.title=base
    return
  }
  if(!badge) {
    badge=create('span',null,'nav-badge')
    badge.setAttribute('aria-hidden','true')
    navBtn.append(badge)
  }
  badge.textContent=count>99?'99+':String(count)
  badge.classList.toggle('danger',danger)
  if(base) navBtn.title=unit?base+'（'+count+' '+unit+'）':base+'（'+count+'）'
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
  const input=enhanceSelect(create('select'))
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
  el('cancel').hidden=false
  el('cancel').textContent='取消'
  submit=fn
  if(!el('modal').open) el('modal').showModal()
}
function invite(previous) {
  const login=previous?.login??''
  dialog(login?'重新邀请':'邀请员工','生成启用链接',async()=>{
    const {url}=await request('invite',{login:name.value.trim(),
      previous:previous&&{department:previous.department,expires_at:previous.expires_at,groups:previous.groups}})
    dialog('启用链接已生成','复制链接',async()=>{
      try {await navigator.clipboard.writeText(url)} catch {
        address.focus();address.select();throw Error('请按 Ctrl+C 复制选中的链接。')
      }
      return '已复制启用链接。'
    })
    el('cancel').textContent='关闭'
    el('fields').append(paragraph('仅交给账号本人。链接在 24 小时内可用一次。'))
    const address=create('textarea')
    address.value=url
    address.readOnly=true
    address.setAttribute('aria-label','启用链接')
    el('fields').append(address)
    return false
  })
  const name=field('员工账号',login,'text',{required:true,readOnly:!!login,placeholder:'例如 zhangsan@example.test 或 zhangsan'})
  el('fields').append(paragraph(login?'生成后原邀请将失效。'+(previous.department?
    '新链接将保留部门「'+previous.department+'」及其权限。':'此邀请未设置部门。'):
    '可使用 80 个字符以内的邮箱。短账号最多 32 位，使用小写字母、数字、下划线或连字符，以字母或数字开头。'))
  if(previous?.groups?.length)el('fields').append(paragraph('新链接将保留用户组「'+previous.groups.map(g=>g.name).join('」「')+'」。权限按启用时的配置生效。'))
  name.focus()
}
const departments=()=>data.departments
function changeDepartment(row) {
  const ids=data.departmentIds
  const identity=name=>name&&Object.hasOwn(ids,name)?ids[name]:null
  const target=()=>value.value.normalize('NFKC').trim().replace(/\s+/gu,' ')
  dialog('所属部门 · '+row.login,'保存部门',async()=>{
    const department=target()
    await request('department',{login:row.login,previous:row.department,previousIdentity:identity(row.department),
      department,departmentIdentity:identity(department)})
    return '所属部门已更新。'
  })
  const value=field('所属部门',row.department??'','text',{maxLength:48,placeholder:'例如 销售部'})
  const suggestions=create('datalist')
  suggestions.id='departments'
  value.setAttribute('list',suggestions.id)
  for(const name of departments()) suggestions.append(new Option(name,name))
  const hint=paragraph('')
  value.oninput=()=>{
    const name=target()
    hint.textContent=name&&!identity(name)?'将新建部门「'+name+'」，并将该员工加入。':
      '可选已有部门或填写新名称。清空可移出部门。'
  }
  value.oninput()
  el('fields').append(suggestions,hint,paragraph('按部门授予的模型、技能、数据表和工具随调岗更新。个人、用户组和全员授权保留。'))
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
function modelScope(row) {
  dialog('模型范围 · '+row.login,'保存',async()=>{
    await request('model-scope',{login:row.login,models:family.value,paused:state.value==='paused',
      previous:{models:row.models,paused:row.paused}})
    return '模型范围已更新。'
  })
  const state=select('模型调用',{active:'按现有授权使用',paused:'暂停调用'},row.paused?'paused':'active')
  const family=select('允许的模型',families,row.models)
  family.parentElement.hidden=row.source==='managed'&&!row.hostSource
  el('fields').append(paragraph('恢复调用仅使用已有授权。需调整供应商或具体模型时，请使用「授权」。'))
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
      setOptions(sheet,new Option('请选择工作表',''))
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
    return enabled?'已授予个人读取权限。':'已撤销个人直授，其他授权来源不变。'
  })
  const view=select('数据表',Object.fromEntries(data.datasets.map(d=>[d.name,d.title+' · '+d.name+' · '+(allowed(d)?'已个人直授':'未个人直授')])),
    data.datasets[0].name)
  const description=paragraph(''),summary=paragraph(''),warning=paragraph('')
  el('fields').append(description,summary,warning)
  const renderScope=()=>{
    const item=entries.get(view.value)
    const granted=allowed(item)
    const inherited=item.inherited.filter(g=>g.login===row.login).map(g=>g.source)
    description.textContent=item.description+(inherited.length?' 当前另有可用来源。'+inherited.join('、'):'')
    summary.textContent='第 '+item.revision+' 版 · '+item.count+' 行 · '+item.fields.join('、')
    warning.textContent=granted?'撤销这项个人授权，保留其他来源的权限和已导出的个人副本。可在「用户组与授权」核对全部来源。':
      '个人直授允许该员工和本人的 Agent 读取整张表并生成个人副本。调岗或退出用户组后，个人直授仍有效。'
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
  const groupChoices=data.userGroups,departmentIds=data.departmentIds
  const action={approve:'确认发布',reject:'退回申请',revoke:'确认下架'}[decision]
  const {signal}=section
  let snapshot
  try { snapshot=await request('review',{id,decision:'preview'}) }
  catch(error){message(error.message);return}
  if(signal.aborted||el('modal').open)return
  const choices=[]
  let scope
  dialog(snapshot.title,action,async()=>{
    const group=groupChoices.find(g=>'group/'+g.id===scope?.value)
    const audience=group?{groupId:group.id,groupRevision:group.revision,groupProof:group.proof}:scope?.value==='all'?'all':scope?.value.startsWith('department/')?
      {department:scope.value.slice('department/'.length),departmentIdentity:departmentIds[scope.value.slice('department/'.length)]}:choices.filter(c=>c.checked).map(c=>c.value)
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
    for(const g of groupChoices) groups['group/'+g.id]='用户组 · '+g.name+'（'+g.count+' 人）'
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
    const members=paragraph('')
    scope.onchange=()=>{
      list.hidden=scope.value!=='selected'
      const group=groupChoices.find(g=>'group/'+g.id===scope.value)
      members.hidden=!group
      members.textContent=group?'随用户组成员变化。当前启用 '+group.members.length+' 人。'+group.members.join('、'):''
    }
    scope.onchange()
    fields.append(list,members)
  } else fields.append(paragraph(decision==='reject'?'退回后，员工仍可使用自己的技能并重新提交。':
    '下架后将停止提供此版本，已进入对话的内容和历史成果仍会保留。'))
}
function skillRow(row) {
  const pending=row.state==='pending'
  const tag=create('span',pending?'待审核':'已发布','tag '+(pending?'waiting':'ready'))
  const actions=create('div',null,'actions')
  if(pending) actions.append(actionButton('审核发布',()=>review(row,'approve'),'primary'),actionSep(),actionButton('退回',()=>review(row,'reject'),'danger'))
  else actions.append(button('查看与下架',()=>review(row,'revoke')))
  const scope=stack(pending?'待选择':row.scopeLabel,pending?'':'当前生效 '+row.enabledCount+' 人')
  scope.className='skill-name'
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
  if(row.state==='waiting')identity.append(create('b',row.login))
  else {
    const link=button(row.login,()=>navigate('groups','',row.login))
    link.title='查看资源与授权来源'
    link.setAttribute('aria-label','查看资源 '+row.login)
    link.className='person-link'
    identity.append(link)
    if(row.displayName)identity.append(create('small',row.displayName))
  }
  if(tableView()&&row.state!=='waiting') {
    const edit=button(row.department||'设置部门',()=>changeDepartment(row))
    edit.className='department'
    edit.setAttribute('aria-label','设置部门 '+row.login)
    edit.title=row.department?'调整部门 · '+row.department:'设置所属部门'
    identity.append(edit)
  }
  if(row.state==='waiting'&&row.department)identity.append(create('small',row.department))
  person.append(create('span',Array.from(row.displayName||row.login)[0],'initial'),identity)
  const state=status(row)
  const tag=create('span',state==='ready'&&row.draining?'即将休眠':stateNames[state]||state,'tag '+state)
  const actions=create('div',null,'actions')
  if(state==='waiting') return cells([person,tag,'—',num('—'),'有效至 '+date(row.expires_at),num(actionButton('重新邀请',()=>invite(row),'primary'))])
  const model=stack(modelDescription(row),row.reload?'待重启生效':row.effective?
    row.effective.count+' 个模型'+(row.effective.source?' · '+row.effective.source:''):null)
  model.className='model-name'
  if(row.hostSource&&row.effective)model.append(create('small','另有 DeepSeek · '+sources[row.hostSource]))
  if(row.paused)model.append(create('small','调用已暂停','danger-text'))
  if(tableView()) {
    actions.append(actionButton('模型授权',()=>grant(row),'primary'))
    if(data.datasets.length) actions.append(actionButton('数据授权',()=>dataAccess(row),'primary'))
    actions.append(actionSep(),button('重置密码',()=>resetEmployee(row)),
      actionButton(row.enabled?'停用':'恢复',()=>account(row),row.enabled?'danger':'positive'))
    const stateCell=create('div')
    stateCell.append(tag)
    if(row.archiveError)stateCell.append(create('small','归档异常','danger-text'))
    return cells([person,stateCell,model,num(stack(fmt(row.tokens),row.incomplete?'用量缺失 '+fmt(row.incomplete)+' 次':'')),
      date(row.lastActive),num(actions)])
  }
  if(view==='models') {
    actions.append(actionButton('授权',()=>grant(row),'primary'),button('范围',()=>modelScope(row)))
    const source=row.effective||row.source==='managed'||row.paused?model:stack(sources[row.source],families[row.models])
    return cells([person,source,num(stack(fmt(row.requests),row.limited?'已拦截 '+fmt(row.limited)+' 次':'')),
      num(fmt(row.input)),num(fmt(row.cached)),num(fmt(row.output)),
      num(stack(fmt(row.tokens),row.incomplete?'缺失 '+fmt(row.incomplete)+' 次':'')),num(actions)])
  }
  const monitor=state==='ready'?(!row.fresh?'等待上报':row.busy?'任务中':'空闲'):(eventNames[row.failure]??row.failure)
  return cells([person,tag,row.nextRun?stack(monitor||'待唤醒','下一次 '+date(row.nextRun)):monitor,num(row.metrics?.cpu??'不可用'),num(row.metrics?.mem??'不可用'),num(row.metrics?.pids??'不可用'),
    num(row.metrics?.diskBytes==null?'不可用':stack(size(row.metrics.diskBytes),date(row.metrics.diskSampledAt))),
    num(stack(size(row.bytes),row.archiveError?'归档异常':row.pending?'待存 '+row.pending:row.files+' 份'))])
}
const tableView=()=>view==='people'||view==='home'
const fault=r=>r.enabled&&(r.state==='failed'||r.archiveError)
const rate=p=>p==null?'不可用':p.toFixed(1)+'%'
const capacity=(used,total)=>used==null||!total?'不可用':size(used)+' / '+size(total)

function metric(label,value,note,go) {
  const card=create(go?'button':'div')
  if(go){card.type='button';card.onclick=go}
  card.append(create('span',label),create('strong',value),create('small',note))
  return card
}

function showUsage() {
  delete reportFilters.usage
  navigate('ledger')
}

function renderMetrics(people) {
  const p=data.policy,m=data.machine
  const running=people.filter(r=>r.state==='ready').length
  const waiting=people.filter(r=>r.state==='queued').length
  const sum=key=>people.reduce((a,r)=>a+r[key],0)
  const total=['本月 Token',fmt(sum('tokens')),sum('incomplete')?'另有 '+fmt(sum('incomplete'))+' 次用量缺失':'按已回传的用量汇总',showUsage]
  const cards=view==='models'?[
    total,
    ['普通输入',fmt(sum('input')),'不含缓存命中',showUsage],
    ['缓存命中',fmt(sum('cached')),'已计入总量',showUsage],
    ['输出',fmt(sum('output')),'模型生成的 Token',showUsage],
  ]:view==='resources'?[
    ['主机 CPU',rate(m.cpuPercent),m.logicalCores?m.logicalCores+' 个逻辑核心':'采集不可用'],
    ['主机内存',rate(m.memoryUsedBytes!=null&&m.memoryTotalBytes?100*m.memoryUsedBytes/m.memoryTotalBytes:null),capacity(m.memoryUsedBytes,m.memoryTotalBytes)],
    ['主机磁盘',rate(m.diskUsedBytes!=null&&m.diskTotalBytes?100*m.diskUsedBytes/m.diskTotalBytes:null),capacity(m.diskUsedBytes,m.diskTotalBytes)+' · 部署分区'],
    ['运行实例',running+' / '+p.max_running,'等待启动 '+waiting+' 人'],
  ]:[
    ['员工账号',people.length,'已启用 '+people.filter(r=>r.enabled).length+' 人 · 待启用 '+data.pending.length+' 人',()=>navigate('people','registered')],
    ['运行中工作区',running+' / '+p.max_running,'同时启动上限 '+p.max_starting,()=>navigate('people','ready')],
    total,
    ['本月请求',fmt(sum('requests')),'另有 '+fmt(sum('limited'))+' 次被拦截',showUsage],
  ]
  el('metrics').hidden=!['home','models','resources'].includes(view)
  el('metrics').replaceChildren(...cards.map(fields=>metric(...fields)))
  const states=el('states')
  states.hidden=!['home','resources'].includes(view)
  const shortcuts=[['queued','等待启动',waiting],['starting','启动中',people.filter(r=>r.state==='starting').length],
    ['problem','工作区或归档异常',people.filter(fault).length]]
  states.replaceChildren(...shortcuts.map(([filter,label,n])=>{
    const item=button(label+' '+n,()=>navigate('people',filter))
    if(filter==='problem'&&n)item.classList.add('danger-text')
    else if(n)item.classList.add('state-active')
    return item
  }))
  if(view==='resources') {
    const vm=data.availableMiB==null?'不可用':(data.availableMiB/1024).toFixed(1)+' GiB'
    states.append(create('small','Docker 可用内存 '+vm+' · '+(p.auto_sleep?'工作时段空闲 '+p.idle_minutes+' 分钟后休眠':'自动休眠已关闭')+
      ' · '+(m.collecting?'采集中…':m.sampledAt?'采样于 '+date(m.sampledAt):'暂无采样')))
    const {signal}=section
    if(m.collecting)setTimeout(()=>{if(!signal.aborted&&!el('modal').open&&!document.hidden)void load()},3000)
  }
}

function renderTable(){
  const people=data.employees
  const isSkill=view==='publishing'
  const columns={
    people:['账号','工作区','模型授权',num('本月 Token'),'最近活动',num('操作')],
    models:['账号','模型来源',num('本月请求'),num('普通输入'),num('缓存命中'),num('输出'),num('总 Token'),num('操作')],
    resources:['账号','工作区','任务状态',num('CPU'),num('内存'),num('进程数'),num('个人卷'),num('文件存档')],
    publishing:['技能与版本','提交人','状态','可用范围','提交时间',num('操作')],
  }
  el('head').replaceChildren(cells(columns[tableView()?'people':view],true))
  el('search').placeholder=isSkill?'搜索技能或账号':'搜索姓名、账号或部门'
  el('search').setAttribute('aria-label',el('search').placeholder)
  const items=isSkill?data.reviews:tableView()?[...people,...data.pending.map(r=>({...r,state:'waiting'}))]:people
  const term=el('search').value.trim().toLowerCase(),filter=el('filter').value
  const rows=items.filter(r=>{
    if(!(isSkill?[r.login,r.title,r.command,r.scopeLabel]:[r.displayName,r.login,r.department]).join(' ').toLowerCase().includes(term))return false
    if(!tableView()||!filter)return true
    if(filter==='registered')return r.state!=='waiting'
    if(filter==='problem')return fault(r)
    return filter===status(r)
  })
  el('rows').replaceChildren(...rows.map(r=>isSkill?skillRow(r):rowFor(r)))
  for (const row of el('rows').rows) for (const cell of row.cells) {
    cell.dataset.label=el('head').rows[0].cells[cell.cellIndex].textContent
  }
  el('count').textContent='共 '+rows.length+(isSkill?' 项':' 人')
  el('time').textContent='更新于 '+new Date().toLocaleTimeString('zh-CN',{hour12:false})
  el('empty').hidden=!!rows.length
  el('empty').textContent=items.length?'没有匹配的记录。':isSkill?'员工在技能库申请共享后，可在这里审核并发布。':tableView()?'还没有员工。点击「邀请员工」生成第一个启用链接。':'暂无记录'
  el('note').textContent=view==='models'?'按北京时间自然月汇总。总 Token = 普通输入 + 缓存命中 + 输出。缺少完整用量的请求单独标记。':
    view==='resources'?'每个工作区最多使用 2 个 CPU、2 GiB 内存和 512 个进程。个人卷用量定期采样，文件存档单独计量。降低运行上限不会打断正在执行的任务。':''
}

function render(personLogin) {
  if(!data)return
  const [title,desc,list,action]=pages[view]
  document.title=title+' · WorkThink'
  for(const item of document.querySelectorAll('nav button')) {
    if((view==='ledger'?'models':view)===item.id)item.setAttribute('aria-current','page')
    else item.removeAttribute('aria-current')
  }
  el('heading').textContent=title
  el('description').textContent=desc
  el('primary').hidden=!action
  el('primary').textContent=action??''
  el('primary').onclick=tableView()?importTable:view==='models'?showUsage:resources
  el('filter').hidden=!tableView()
  el('list-title').textContent=list??''
  el('people-tools').hidden=!tableView()
  el('deployment').textContent=data.stack+' · 员工端 '+new URL(data.origin).port
  el('health').textContent=data.online?'调度器在线':'调度器离线'
  el('health').classList.toggle('off',!data.online)
  setNavBadge('people',data.employees.filter(fault).length,true,'项异常')
  setNavBadge('publishing',(data.reviews||[]).filter(r=>r.state==='pending').length,false,'项待审核')
  section.abort()
  section=new AbortController()
  const {signal}=section
  const extension=extensions[view],root=el('extension')
  root.replaceChildren()
  root.hidden=!extension
  document.querySelector('.sheet').hidden=!!extension
  if(extension) {
    el('metrics').hidden=el('states').hidden=true
    el('note').textContent=''
    Promise.resolve(extension(root,data,signal,personLogin)).catch(error=>{
      if(!signal.aborted) root.replaceChildren(paragraph(error.message))
    })
    return
  }
  renderMetrics(data.employees)
  renderTable()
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
    el('setup').hidden=!overview.setup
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
function revealCurrentPage(){
  document.querySelector('nav [aria-current]')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
function navigate(id,filter='',personLogin){
  view=id
  el('search').value=''
  el('filter').value=filter
  render(personLogin)
  revealCurrentPage()
  el('heading').focus({preventScroll:true})
  document.querySelector('main').scrollTop=0
}
for (const item of document.querySelectorAll('nav button'))item.onclick=()=>navigate(item.id)
window.addEventListener('resize',revealCurrentPage)
el('bulk').onclick=bulkEmployees
el('org').onclick=editDepartments
el('search').oninput=el('filter').onchange=renderTable
el('refresh').onclick=load
el('logout').onclick=async()=>{
  const {signal}=session
  try {
    await request('logout',{})
    if(!signal.aborted) lock('已退出管理后台。')
  } catch(error) {if(!signal.aborted) message(error.message)}
}
el('close').onclick=el('cancel').onclick=()=>el('modal').close()
function busyDialog(active) {
  el('fields').inert=active
  el('modal').setAttribute('aria-busy',String(active))
  for(const id of ['close','cancel','apply'])el(id).disabled=active
}
el('modal').oncancel=event=>{if(el('apply').disabled)event.preventDefault()}
el('modal').onclose=()=>{
  if(el('modal').open)return
  el('fields').replaceChildren()
  submit=null
}
el('form').onsubmit=async event=>{
  event.preventDefault()
  if (el('apply').disabled || !submit) return
  const {signal}=session
  const action=submit
  busyDialog(true)
  el('problem').textContent=''
  try {
    const result=await action()
    if(signal.aborted||result===null)return
    if(result!==false&&action===submit) {
      el('modal').close()
      message(result)
      await load()
    } else if(result===false&&!extensions[view])await load()
  } catch(error) {
    if(!signal.aborted&&action===submit)el('problem').textContent=error.message
  } finally {if(!signal.aborted)busyDialog(false)}
}
el('how').onsubmit=async event=>{
  event.preventDefault()
  const form=event.currentTarget
  const submit=form.querySelector('button')
  if(submit.disabled)return
  submit.disabled=true
  try {
    await request('session',{login:form.elements.login.value.trim(),password:form.elements.password.value})
    form.reset()
    await load()
  } catch(error) {
    el('reason').textContent=error.message
    form.elements.password.value=''
    form.elements.password.focus()
  } finally {submit.disabled=false}
}
el('setup').onclick=()=>{
  dialog('设置管理员账号','保存并重新登录',async()=>{
    if(password.value!==confirm.value)throw Error('两次输入的密码不一致。')
    await request('admin-account',{login:login.value.trim(),password:password.value})
    lock('管理员账号已保存，请使用新密码登录。')
  })
  const login=field('管理员账号','','text',{required:true,autocomplete:'username',placeholder:'小写字母、数字开头的短账号或邮箱'})
  const password=field('新密码','','password',{required:true,autocomplete:'new-password',placeholder:'8 至 256 个字符'})
  const confirm=field('确认新密码','','password',{required:true,autocomplete:'new-password'})
  el('fields').append(paragraph('保存后会替换本部署的管理员账号，并退出所有管理会话。'))
  login.focus()
}
async function init() {
  const ticket=new URLSearchParams(location.hash.slice(1)).get('ticket')
  history.replaceState(null,'',location.pathname)
  if(location.protocol==='https:'){
    el('how').querySelector('details p').textContent='请在服务器本机设置或重置管理员账号。一次性入口仅限本机使用。'
    if(ticket)return lock('一次性入口仅限服务器本机使用，请使用管理员账号登录。')
  }
  if(ticket) {
    try {await request('session',{ticket})} catch(error){lock(error.message);return}
  }
  await load()
}
setInterval(()=>{if(data&&!extensions[view]&&!document.hidden&&!el('modal').open) void load()},30000)
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload()})
void init()
