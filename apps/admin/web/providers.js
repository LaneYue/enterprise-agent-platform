'use strict'

function providerLine(title,detail) {
  const box=stack(title,detail)
  box.className='provider-title'
  return box
}

function renderProviders(root,overview) {
  const line=create('div',null,'feature-toolbar')
  const add=button('添加供应商',()=>editProvider())
  add.className='primary'
  line.append(create('h2','已登记供应商'),add)
  root.append(line)
  const table=create('table'),head=create('thead'),body=create('tbody'),frame=create('div',null,'table-wrap')
  const columns=['供应商','接口协议','模型与默认值','状态',num('操作')]
  head.append(cells(columns,true))
  table.append(head,body)
  frame.append(table)
  for(const item of overview.providers) {
    const count=overview.employees.filter(e=>e.selection?.models?.some(m=>m.startsWith(item.binding+'/'))).length
    const buttons=create('div',null,'actions')
    const operate=(action,label,copy)=>{
      dialog(label+' · '+item.label,label,async()=>{
        await request('provider',{action,id:item.id,revision:item.revision})
        return action==='test'?'默认模型连接正常。':label+'成功。'
      },action==='delete'||action==='disable')
      el('fields').append(paragraph(copy))
    }
    buttons.append(actionButton('编辑',()=>editProvider(item),'primary'))
    if(item.configured)buttons.append(button('测试',()=>operate('test','测试连接','将向默认模型发送简短的测试消息，会消耗少量 Token。')))
    buttons.append(actionSep())
    if(item.enabled) buttons.append(actionButton('停用',()=>operate('disable','停用供应商','停用后 '+count+' 位已授权员工的此供应商新请求将被拒绝。保留配置和历史账目。'),'danger'))
    else {
      if(item.configured)buttons.append(actionButton('启用',()=>operate('enable','启用供应商','先测试默认模型。成功后，仍有有效授权的员工可再次调用。'),'positive'))
      buttons.append(actionButton('删除',()=>operate('delete','删除供应商','删除连接配置与已保存的密钥，保留历史 Token 用量。重新添加后需再次授权。'),'danger'))
    }
    const model=item.models.find(m=>m.id===item.defaultModel)
    const row=cells([providerLine(item.label,item.endpoint),item.protocol==='openai-completions'?'OpenAI Chat':'Anthropic Messages',
      providerLine('默认 · '+model.name,item.models.length+' 个模型 · '+count+' 人已授权'),
      create('span',item.enabled?'已启用':item.configured?'已停用':'待更新密钥','tag '+(item.enabled?'ready':'waiting')),num(buttons)])
    for(const cell of row.cells)cell.dataset.label=columns[cell.cellIndex]?.content??columns[cell.cellIndex]
    body.append(row)
  }
  if(overview.providers.length)root.append(frame)
  else root.append(create('p','尚未登记其他供应商。添加后，可在「员工」或「模型用量」中选择模型并授权。','feature-empty'))
  root.append(create('p','已有 DeepSeek Flash 和 Pro 继续通过「模型授权」中的宿主凭据来源提供。登记新服务不会自动给员工开放。','feature-hint'))
}

function editProvider(prior) {
  dialog(prior?'编辑供应商':'添加供应商','测试并保存',async()=>{
    const response=await request('provider',payload('save'))
    return response.renewGrants?'配置已保存。原路由已失效，请重新授权相关员工。':'默认模型测试通过，配置已保存。'
  })
  const fields=el('fields')
  const label=field('供应商名称',prior?.label??'','text',{maxLength:48,required:true,placeholder:'例如 内部推理服务'})
  const protocol=select('接口协议',{'openai-completions':'OpenAI Chat Completions','anthropic-messages':'Anthropic Messages'},
    prior?.protocol??'openai-completions')
  const target=field('接口根地址',prior?.endpoint??'','url',{maxLength:512,required:true,placeholder:'https://example.org/v1'})
  const key=field('服务端密钥','','password',{autoComplete:'new-password',maxLength:4096,required:!prior?.configured,
    placeholder:prior?.configured?'留空沿用当前密钥':'仅保存在服务端'})
  fields.append(paragraph('OpenAI 兼容接口通常填写到 /v1。Messages 接口可填写到根路径。更换地址或协议需重新填写密钥，切换上游、移除模型或调整上下文及输出上限需重新授权。'))
  const list=create('div',null,'provider-models')
  const parts=[]
  function input(box,caption,value,attrs={}) {
    const tag=create('label',caption)
    const control=create('input')
    Object.assign(control,{value,required:true,...attrs})
    tag.append(control)
    box.append(tag)
    return control
  }
  const defaults=select('供应商默认模型',{},'')
  const refresh=()=>{
    const prev=defaults.value
    defaults.replaceChildren()
    for(const part of parts) defaults.add(new Option(part.name.value.trim()||part.id.value.trim()||'待填写模型',part.uid))
    if(parts.some(x=>x.uid===prev)) defaults.value=prev
    for(const item of parts)item.remove.disabled=parts.length<2
  }
  const add=model=>{
    if(parts.length>=32) return
    const container=create('section',null,'provider-model')
    const item={uid:crypto.randomUUID()}
    const remove=button('移除模型',()=>{
      if(parts.length<=1)return
      parts.splice(parts.indexOf(item),1)
      container.remove()
      refresh()
      result.textContent=''
    })
    item.remove=remove
    item.id=input(container,'模型标识',model?.id??'',{placeholder:'上游模型 ID',maxLength:128})
    item.name=input(container,'显示名称',model?.name??'',{maxLength:64})
    item.contextWindow=input(container,'上下文长度',model?.contextWindow??65536,{type:'number',min:1,max:2097152})
    item.maxTokens=input(container,'最大输出',model?.maxTokens??4096,{type:'number',min:1,max:393216})
    container.append(remove)
    parts.push(item)
    item.id.oninput=item.name.oninput=refresh
    list.append(container)
    refresh()
    if(model&&model.id===prior?.defaultModel)defaults.value=item.uid
    if(!model)item.id.focus()
  }
  const more=button('添加模型',()=>{add();result.textContent=''})
  const result=create('p')
  result.setAttribute('role','status')
  const test=button('测试连接',async()=>{
    if(!el('form').reportValidity())return
    test.disabled=true
    result.textContent='正在验证默认模型…'
    const stamp=version
    try {
      await request('provider',payload('test'))
      if(stamp===version)result.textContent='默认模型连接正常。尚未保存。'
    } catch(e){if(stamp===version)result.textContent=e.message}
    finally { test.disabled=false }
  })
  let version=0
  fields.append(create('strong','模型配置'),list,more,defaults.parentElement,paragraph('测试与保存都会向默认模型发送简短测试消息，会消耗少量 Token。'),test,result)
  list.addEventListener('input',()=>{version++;result.textContent=''})
  for(const x of [label,protocol,target,key,defaults]) x.addEventListener('input',()=>{version++;result.textContent=''})
  for(const model of prior?.models??[null]) add(model)
  function payload(action) {
    return {action,id:prior?.id,revision:prior?.revision,label:label.value.trim(),protocol:protocol.value,
      endpoint:target.value.trim(),key:key.value.trim(),defaultModel:parts.find(x=>x.uid===defaults.value)?.id.value.trim(),
      models:parts.map(item=>({id:item.id.value.trim(),name:item.name.value.trim(),contextWindow:item.contextWindow.valueAsNumber,
        maxTokens:item.maxTokens.valueAsNumber}))}
  }
  label.focus()
}

function modelDescription(row) {
  if(!row.effective&&row.source!=='managed')return sources[row.source]
  if(!row.enabled)return '账号已停用'
  if(row.effective&&!row.effective.preferred)return '请指定默认模型'
  const preferred=row.effective?.preferred??row.selection?.preferred
  const p=data.providers.find(p=>preferred?.startsWith(p.binding+'/'))
  const model=p?.models.find(m=>p.binding+'/'+m.id===preferred)
  if(!model)return '原模型已失效，请重新授权'
  return p.label+' · '+model.name+(!p.enabled?'（已停用）':'')
}

function grant(row) {
  dialog('模型授权 · '+row.login,'确认变更',async()=>{
    const selection=source.value==='managed'?{models:choices.filter(c=>c.input.checked).map(c=>c.id),preferred:preferred.value}:undefined
    if(selection&&!selection.models.includes(preferred.value))throw Error('请先选择员工可用的模型及默认值。')
    const change={login:row.login,source:source.value,restart:restart.checked,selection,previous:row.grantRevision,generation:row.generation}
    await request('model',change)
    return change.source==='off'?'已撤销个人直授，其他授权来源保持不变。':change.restart?'授权已更新，工作区已恢复。':
      '授权已更新，在线工作区将自动同步。'
  })
  const source=select('宿主凭据来源',sources,row.source)
  const fields=el('fields')
  const catalog=create('div',null,'model-options')
  const choices=[]
  const preferred=select('新会话默认模型',{},'')
  const refresh=()=>{
    const active=choices.filter(c=>c.input.checked)
    const previous=preferred.value||row.selection?.preferred
    preferred.replaceChildren(...active.map(c=>new Option(c.title,c.id)))
    const pick=active.find(c=>c.id===previous)??active.find(c=>c.primary)??active[0]
    if(pick)preferred.value=pick.id
  }
  for(const p of data.providers.filter(p=>p.enabled&&p.configured)) {
    catalog.append(create('b',p.label))
    for(const m of p.models){
      const id=p.binding+'/'+m.id
      const label=create('label',null,'check'),input=create('input')
      input.type='checkbox'
      input.checked=row.selection?.models?.includes(id)??false
      input.onchange=refresh
      choices.push({id,input,title:p.label+' · '+m.name,primary:m.id===p.defaultModel})
      label.append(input,document.createTextNode(m.name+' · '+m.id))
      catalog.append(label)
    }
  }
  const inactive=data.providers.flatMap(p=>p.enabled&&p.configured?[]:p.models
    .filter(m=>row.selection?.models.includes(p.binding+'/'+m.id)).map(m=>p.label+' · '+m.name))
  if(inactive.length)catalog.append(paragraph('已停用的个人授权将保留（'+inactive.join('、')+'）。可在「下发资源」中单独撤销。'))
  if(row.hostSource)catalog.append(paragraph('保存后将移除原有宿主 DeepSeek 直授（'+sources[row.hostSource]+'）。'))
  if(!choices.length)catalog.append(paragraph('暂无可授权的模型，请先在「模型供应商」中登记并启用。'))
  refresh()
  fields.append(catalog,preferred.parentElement)
  const agree=create('label',null,'check'),restart=create('input')
  restart.type='checkbox'
  agree.append(restart,document.createTextNode('已确认员工保存编辑，立即重启个人容器'))
  const hint=paragraph('')
  fields.append(hint,agree)
  source.onchange=()=>{
    const registered=source.value==='managed'
    catalog.hidden=preferred.parentElement.hidden=!registered
    restart.disabled=row.state!=='ready'||source.value==='off'
    if(restart.disabled)restart.checked=false
    agree.hidden=registered||source.value==='off'||row.state!=='ready'
    if(registered)restart.checked=false
    hint.textContent=registered?'个人授权与部门、用户组、全员授权合并。在线工作区自动同步，默认模型仅用于新会话。请确认可发送的内容。':
      source.value==='off'?'取消个人授权不会移除组织授权。暂停所有调用请在「模型用量」中调整范围。':'将替换本人的模型直授，保留组织授权。请求可发往 DeepSeek。在线工作区自动同步，通常无需重启。'
  }
  source.onchange()
}
