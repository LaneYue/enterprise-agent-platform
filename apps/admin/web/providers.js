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
  const columns=['供应商','接口协议','模型与默认值','状态','操作']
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
    buttons.append(button('编辑',()=>editProvider(item)))
    if(item.configured)buttons.append(button('测试',()=>operate('test','测试连接','将向默认模型发送简短的测试消息，可能产生少量费用。')))
    if(item.enabled) buttons.append(button('停用',()=>operate('disable','停用供应商','停用后 '+count+' 位已授权员工的此供应商新请求将被拒绝。保留配置和历史账目。')))
    else {
      if(item.configured)buttons.append(button('启用',()=>operate('enable','启用供应商','先测试默认模型。成功后，仍有有效授权的员工可再次调用。')))
      buttons.append(button('删除',()=>operate('delete','删除供应商','删除连接配置与已保存的密钥，保留历史费用。重新添加后需再次授权。')))
    }
    const model=item.models.find(m=>m.id===item.defaultModel)
    const row=cells([providerLine(item.label,item.endpoint),item.protocol==='openai-completions'?'OpenAI Chat':'Anthropic Messages',
      providerLine('默认 · '+model.name,item.models.length+' 个模型 · '+count+' 人已授权'),
      create('span',item.enabled?'已启用':item.configured?'已停用':'待更新密钥','tag '+(item.enabled?'ready':'waiting')),num(buttons)])
    for(const cell of row.cells)cell.dataset.label=columns[cell.cellIndex]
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
    const fees=create('div',null,'provider-fees')
    item.prices=['缓存命中','普通输入','输出'].map((title,i)=>input(fees,title,model?model.prices[i]/100:'',
      {type:'number',min:0,max:100000,step:'0.01',placeholder:'元 / 百万'}))
    container.append(fees,remove)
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
  fields.append(create('strong','模型与单价'),paragraph('单价以人民币元 / 百万 Token 计。免费模型可填写 0。'),
    list,more,defaults.parentElement,paragraph('测试与保存都会向默认模型发送简短测试消息，可能产生少量费用。'),test,result)
  list.addEventListener('input',()=>{version++;result.textContent=''})
  for(const x of [label,protocol,target,key,defaults]) x.addEventListener('input',()=>{version++;result.textContent=''})
  for(const model of prior?.models??[null]) add(model)
  function payload(action) {
    return {action,id:prior?.id,revision:prior?.revision,label:label.value.trim(),protocol:protocol.value,
      endpoint:target.value.trim(),key:key.value.trim(),defaultModel:parts.find(x=>x.uid===defaults.value)?.id.value.trim(),
      models:parts.map(item=>({id:item.id.value.trim(),name:item.name.value.trim(),contextWindow:item.contextWindow.valueAsNumber,
        maxTokens:item.maxTokens.valueAsNumber,prices:item.prices.map(p=>Math.round(p.valueAsNumber*100))}))}
  }
  label.focus()
}

function modelDescription(row) {
  if(row.source!=='managed')return sources[row.source]
  const preferred=row.selection.preferred
  const p=data.providers.find(p=>preferred?.startsWith(p.binding+'/'))
  const model=p?.models.find(m=>p.binding+'/'+m.id===preferred)
  if(!model)return '原模型已失效，请重新授权'
  return p.label+' · '+model.name+(!p.enabled?'（已停用）':'')
}

function grant(row) {
  dialog('模型授权 · '+row.login,'确认变更',async()=>{
    const selection=source.value==='managed'?{models:choices.filter(c=>c.input.checked).map(c=>c.id),preferred:preferred.value}:undefined
    if(selection&&!selection.models.includes(preferred.value))throw Error('请先选择员工可用的模型及默认值。')
    const change={login:row.login,source:source.value,restart:restart.checked,selection}
    await request('model',change)
    return change.source==='off'?'授权已撤销。':change.restart?'授权已更新，工作区已恢复。':'授权已更新，下次启动工作区时生效。'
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
  if(!choices.length)catalog.append(paragraph('暂无可授权的模型，请先在「模型供应商」中登记并启用。'))
  refresh()
  fields.append(catalog,preferred.parentElement)
  const agree=create('label',null,'check'),restart=create('input')
  restart.type='checkbox'
  agree.append(restart,document.createTextNode('已确认员工保存编辑，立即重启个人容器'))
  const hint=paragraph('')
  fields.append(hint,agree,paragraph('工作区在线时可启用。撤销会立即拒绝后续请求。正在工作时请勿重启。'))
  source.onchange=()=>{
    const registered=source.value==='managed'
    catalog.hidden=preferred.parentElement.hidden=!registered
    restart.disabled=row.state!=='ready'
    hint.textContent=registered?'仅所选模型可用。默认值用于新会话，已撤权的旧会话须重新选择模型。请确认允许向所选服务发送的内容和费用。':
      source.value==='off'?'撤销后仍保留员工的文件和历史对话。':'员工请求将通过所选宿主凭据发往 DeepSeek，可能产生费用。'
  }
  source.onchange()
}
