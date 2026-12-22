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

// A blank optional setting is absent on the wire. In particular, zero is a
// real sampling value, and an unchecked reasoning tier is not an "off" tier.
const providerTiers={off:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'}
const enabledTiers=Object.entries(providerTiers).filter(([id])=>id!=='off')
const providerObject=value=>Object.keys(value).length?value:undefined

function providerBox(parent,cls='provider-grid',tag='div') {
  const box=create(tag,null,cls)
  parent.append(box)
  return box
}

function providerDetails(parent,caption) {
  const details=providerBox(parent,'provider-details','details')
  details.append(create('summary',caption))
  return providerBox(details,'provider-options')
}

function providerField(parent,caption,attrs={},tag='input') {
  const label=create('label',caption)
  const control=Object.assign(create(tag),attrs)
  label.append(control)
  parent.append(label)
  return control
}

function providerChoice(parent,caption,choices,value) {
  const control=enhanceSelect(providerField(parent,caption,{},'select'))
  control.setAttribute('aria-label',caption)
  for(const [id,text] of Object.entries(choices))control.add(new Option(text,id))
  control.value=value??''
  return control
}

function providerNumbers(parent,source,specs,placeholder='使用默认值') {
  const inputs={}
  for(const [name,label,min=1,max,step=1] of specs) {
    inputs[name]=providerField(parent,label,{type:'number',value:source?.[name]??'',min,step,placeholder})
    if(max!=null)inputs[name].max=max
  }
  return {inputs,read:()=>providerObject(Object.fromEntries(Object.entries(inputs)
    .filter(([,x])=>!x.disabled && x.value!=='').map(([k,x])=>[k,x.valueAsNumber])))}
}

function revealProviderField(control) {
  for(let p=control.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true
}

function providerProblem(control,description) {
  revealProviderField(control)
  // The shared submit handler restores focusability in its finally block.
  requestAnimationFrame(()=>{if(control.isConnected)control.focus()})
  throw Error(description)
}

function providerSampling(parent,values) {
  const area=providerDetails(parent,'高级生成参数')
  const hint=paragraph('')
  area.append(hint)
  const {inputs,read}=providerNumbers(providerBox(area),values,[
    ['temperature','温度',0,2,'any'],['top_p','Top P',0,1,'any'],
    ['frequency_penalty','频率惩罚',-2,2,'any'],['presence_penalty','存在惩罚',-2,2,'any'],
    ['repetition_penalty','重复惩罚',0,null,'any'],
  ],'跟随供应商')
  const {temperature,top_p,repetition_penalty}=inputs
  let messages
  return {
    protocol(openai) {
      messages=!openai
      temperature.max=openai?2:1
      for(const [name,x] of Object.entries(inputs))if(name.endsWith('_penalty')){
        x.disabled=x.parentElement.hidden=!openai
      }
      hint.textContent=openai?
        '留空跟随供应商，仅影响普通对话。温度 0–2，Top P 0–1，频率与存在惩罚 −2 至 2。仅在接口支持时填写重复惩罚，值须大于 0。':
        '留空跟随供应商。温度和 Top P 均为 0–1，只能选填一项，扩展思考时不生效。此协议不支持惩罚参数。'
    },
    read() {
      if(messages && temperature.value!=='' && top_p.value!=='')
        providerProblem(top_p,'Anthropic Messages 的温度和 Top P 只能填写一项。')
      if(!repetition_penalty.disabled && repetition_penalty.valueAsNumber===0)
        providerProblem(repetition_penalty,'重复惩罚须大于 0，留空则跟随供应商。')
      return read()
    }
  }
}

function providerThinking(parent,model) {
  const declared=model?.reasoningEfforts
  const choice=providerChoice(parent,'思考能力',{'':'未声明',enabled:'支持思考',disabled:'不支持思考'},
    declared===false?'disabled':declared?'enabled':'')
  const area=providerBox(parent,'provider-options provider-wide')
  const choices=providerBox(area,'provider-tiers')
  choices.append(create('strong','可选档位'))
  const preferred=providerChoice(area,'默认思考强度',{},'')
  const mapping=providerDetails(area,'思考档位映射')
  mapping.append(paragraph('网关使用不同档位名称时再修改。关闭档位留空时，由协议决定如何关闭思考。'))
  const names=providerBox(mapping)
  const tiers=Object.entries(providerTiers).map(([id,label])=>{
    const checked=declared?Object.hasOwn(declared,id):['off','low','medium','high'].includes(id)
    const check=providerField(choices,label,{type:'checkbox',checked})
    check.parentElement.className='check'
    check.parentElement.prepend(check)
    const wire=providerField(names,label+' · '+id,{value:declared?.[id]??(id==='off'?'':id),maxLength:128,spellcheck:false})
    return {id,label,check,wire}
  })
  const refresh=initial=>{
    const prev=initial??preferred.value
    area.hidden=choice.value!=='enabled'
    setOptions(preferred,new Option('自动选择已启用的档位',''))
    for(const {id,label,check,wire} of tiers) {
      wire.disabled=wire.parentElement.hidden=area.hidden||!check.checked
      if(id!=='off' && check.checked)preferred.add(new Option(label,id))
    }
    if([...preferred.options].some(x=>x.value===prev))preferred.value=prev
  }
  choice.onchange=choices.onchange=()=>refresh()
  refresh(model?.reasoning)
  return ()=>{
    if(choice.value!=='enabled')return choice.value==='disabled'?{reasoningEfforts:false}:{}
    if(preferred.options.length===1)providerProblem(tiers[1].check,'支持思考的模型至少需要一个开启档位。')
    const reasoningEfforts={}
    for(const {check,id,wire} of tiers)if(check.checked){
      const value=wire.value.trim()
      if(!value&&id!=='off')providerProblem(wire,'请填写已选思考档位对应的接口参数值。')
      reasoningEfforts[id]=value||null
    }
    return {reasoningEfforts,reasoning:preferred.value||undefined}
  }
}

// Offer the frequent protocol switches directly. The additional object only
// contains DSH compat keys, never a free-form request body.
function providerCompat(parent,caption,prior) {
  const area=providerDetails(parent,caption)
  const controls=providerBox(area)
  const extra=providerField(area,'其他兼容选项（JSON 对象）',{rows:3,spellcheck:false},'textarea')
  area.append(paragraph('兼容选项会下发到员工工作区，请勿填写密钥或敏感信息。'))
  const binary={'':'默认',true:'支持',false:'不支持'}
  const formats=['openai','deepseek','openrouter','together','baseten','zai','qwen','chat-template','qwen-chat-template','string-thinking','ant-ling']
  const drafts=new Map()
  let active
  const messages=[
    ['supportsTemperature','温度参数',binary],
    ['forceAdaptiveThinking','强制自适应思考',{'':'默认',true:'开启',false:'关闭'}]
  ]
  const completions=[
    ['maxTokensField','输出上限字段',{'':'默认',max_tokens:'max_tokens',max_completion_tokens:'max_completion_tokens'}],
    ['supportsUsageInStreaming','流式用量统计',binary],
    ['thinkingFormat','思考参数格式',{'':'默认',...Object.fromEntries(formats.map(k=>[k,k]))}],
    ['supportsReasoningEffort','思考强度参数',binary]
  ]
  return {
    protocol(openai) {
      if(active)active.text=extra.value
      if(!drafts.has(openai)){
        const values=active?{}:{...prior}
        const entries=(openai?completions:messages).map(([id,label,options])=>{
          const x=providerChoice(controls,label,options,values[id])
          delete values[id]
          return [id,x]
        })
        drafts.set(openai,{entries,text:providerObject(values)?JSON.stringify(values,null,2):''})
      }
      active=drafts.get(openai)
      controls.replaceChildren(...active.entries.map(([,x])=>x.parentElement))
      extra.placeholder=openai?'例如 {"supportsStore":false}':'例如 {"supportsStrictTools":true}'
      extra.value=active.text
    },
    read() {
      let config={}
      if(extra.value.trim()){
        try {config=JSON.parse(extra.value)}
        catch {providerProblem(extra,'请检查兼容选项的 JSON 格式。')}
        if(!config||typeof config!=='object'||Array.isArray(config))providerProblem(extra,'兼容选项需要使用 JSON 对象。')
      }
      for(const [id,x] of active.entries) {
        if(Object.hasOwn(config,id))providerProblem(extra,'请在上方选择 '+id+'，无需在 JSON 中重复填写。')
        if(x.value)config[id]=x.value==='true'?true:x.value==='false'?false:x.value
      }
      return providerObject(config)
    }
  }
}

function providerConnection(parent,config={}) {
  const category=providerDetails(parent,'供应商默认设置')
  const common=providerBox(category)
  const input=providerInputModes(common,'默认输入类型','默认（文本）',config.defaultInput)
  const reasoning=providerChoice(common,'供应商默认思考强度',{'':'按模型自动选择',...Object.fromEntries(enabledTiers)},config.reasoning)
  const cache=providerChoice(common,'提示词缓存',{'':'默认',none:'不缓存',short:'短期',long:'长期'},config.cacheRetention)
  const transport=providerChoice(common,'传输方式',{'':'默认（仅支持 SSE）',sse:'SSE'},config.transport)
  category.append(paragraph('默认输入类型和思考强度用于没有单独设置相应选项的模型。'))
  const capacities=providerNumbers(providerBox(category),config,[
    ['defaultContextWindow','新模型预填上下文长度',2,2097152],['defaultMaxTokens','新模型预填最大输出',1,393216]
  ])
  const compat=providerCompat(category,'供应商协议兼容',config.compat)

  const retry=providerDetails(parent,'超时与重试')
  const times=providerNumbers(providerBox(retry),config,[
    ['timeoutMs','请求超时（毫秒）',1,600000],['streamIdleTimeoutMs','流式空闲超时（毫秒）',1,600000]
  ])
  retry.append(paragraph('超时最多 600,000 毫秒（10 分钟）。测试连接最多等待 30 秒。'))
  const policy=config.retryPolicy
  const rules=providerBox(retry)
  const mode=providerChoice(rules,'重试策略',{'':'默认（最多 5 次）',normal:'按次数重试',always:'持续重试直至成功或取消'},policy?.mode)
  const attempts=providerNumbers(rules,policy,[['maxRetries','最多重试次数',0]])
  const codes=providerField(retry,'可重试的错误代码',{value:policy?.retryableCodes?.join(', ')??'',placeholder:'留空使用默认值，多个代码用逗号分隔'})
  const backoff=providerBox(retry)
  const delays=providerNumbers(backoff,policy?.backoff,[
    ['initialDelayMs','初始等待（毫秒）'],['maxDelayMs','最长等待（毫秒）'],['jitterRatio','随机浮动比例（0–1）',0,1,'any']
  ])
  mode.onchange=()=>{
    for(const x of [attempts.inputs.maxRetries,codes])x.disabled=x.parentElement.hidden=mode.value!=='normal'
    backoff.hidden=!mode.value
    for(const x of Object.values(delays.inputs))x.disabled=!mode.value
  }
  mode.onchange()

  const limits=providerDetails(parent,'思考与图片预算')
  limits.append(create('strong','各档思考预算（Token）'))
  const budgets=providerNumbers(providerBox(limits),config.thinkingBudgets,
    enabledTiers.slice(0,4).map(([id,name])=>[id,name+' · '+id,0]))
  limits.append(create('strong','图片处理'))
  const images=providerNumbers(providerBox(limits),config,[
    ['requestImagePixelBudget','单图像素上限'],['requestImageMaxDimension','单图最长边（像素）'],
    ['requestImageMaxBytes','单图大小上限（字节）'],['maxRequestImageBytes','图片总上限（Base64 字节）'],
    ['maxRequestImages','保留图片数上限'],['requestImageBudgetCount','分摊图片预算的份数'],
    ['imageOffloadCountQuantum','超限时每批移除张数']
  ])
  return {
    protocol:compat.protocol,
    defaults:capacities.read,
    read() {
      const retryPolicy=mode.value?{mode:mode.value,backoff:delays.read(),...attempts.read()}:undefined
      if(mode.value==='normal'){
        const list=codes.value.split(/[,，]/).map(code=>code.trim()).filter(Boolean)
        if(list.length)retryPolicy.retryableCodes=list
      }
      return {defaultInput:input(),reasoning:reasoning.value||undefined,...capacities.read(),
        cacheRetention:cache.value||undefined,transport:transport.value||undefined,compat:compat.read(),
        ...times.read(),retryPolicy,thinkingBudgets:budgets.read(),...images.read()}
    }
  }
}

function providerInputModes(parent,caption,fallback,initial) {
  const choices={'':fallback,text:'仅文本',image:'文本和图片'}
  let value=initial?'text':''
  if(initial?.includes('image')){
    value=initial.includes('text')?'image':'onlyImage'
    if(value==='onlyImage')choices.onlyImage='仅图片'
  }
  const choice=providerChoice(parent,caption,choices,value)
  return ()=>{
    if(choice.value===value)return initial
    if(choice.value==='image')return ['text','image']
    if(choice.value==='text')return ['text']
  }
}

function providerHeadersForm(parent,prior,changed) {
  const area=providerDetails(parent,'自定义请求头')
  area.oninput=changed
  const headers=new Map()
  const ordinary=prior?.ordinaryHeaders??[]
  area.append(paragraph('值仅在服务端加密保存。默认密钥头，回复中禁止回显。版本号、环境名等非敏感值可选普通头，允许在回复中出现。'))
  const rows=providerBox(area,'provider-options')
  const add=button('添加请求头',()=>append())
  area.append(add)
  function append(storedName) {
    const row=providerBox(rows,'provider-headers')
    const name=providerField(row,'请求头名称',{required:true,value:storedName??'',readOnly:!!storedName,
      maxLength:128,placeholder:'X-Project',spellcheck:false})
    const value=providerField(row,'请求头值',{type:'password',autoComplete:'new-password',required:!storedName,
      maxLength:4096,placeholder:storedName?'留空沿用':'仅保存在服务端'})
    const kind=providerChoice(row,'请求头类型',{secret:'密钥头',ordinary:'普通头'},
      ordinary.includes(storedName)?'ordinary':'secret')
    headers.set(name,{value,kind})
    row.append(button('移除',()=>{
      headers.delete(name)
      row.remove()
      add.disabled=false
      changed()
    }))
    add.disabled=headers.size>=32
    if(!storedName){changed();name.focus()}
  }
  prior?.headerNames?.forEach(append)
  return newTarget=>{
    const result=Object.create(null),seen=new Set(),ordinaryHeaders=[]
    for(const [name,{value,kind}] of headers){
      const key=name.value.trim()
      if(seen.has(key.toLowerCase()))providerProblem(name,'同名请求头只能填写一次，名称不区分大小写。')
      if(newTarget&&!value.value)providerProblem(value,'更换接口地址或协议时，请重新填写或移除已保存的请求头。')
      if(kind.value==='ordinary'){
        if(!value.value&&!ordinary.includes(key.toLowerCase()))
          providerProblem(value,'改为普通头时，必须重新填写非敏感值。')
        ordinaryHeaders.push(key.toLowerCase())
      }
      result[key]=value.value
      seen.add(key.toLowerCase())
    }
    return {headers:result,ordinaryHeaders}
  }
}

function providerModelPicker(item,parts,selectModel) {
  const input=item.id,box=input.closest('.provider-picker')
  const menu=providerBox(box,'provider-candidates')
  menu.id='models-'+item.uid
  menu.role='listbox'
  menu.ariaLabel='可用模型'
  let models=[],active,committed
  function commit(){
    committed=input.value
    close()
  }
  function close(){
    menu.hidden=true
    menu.replaceChildren()
    input.ariaExpanded=models.length?'false':null
    input.removeAttribute('aria-activedescendant')
    active=null
  }
  function show(query=''){
    if(!models.length)return
    close()
    const used=new Set(parts.filter(p=>p!==item).map(p=>p.id.value.trim()))
    for(const model of models){
      const label=model.name&&model.name!==model.id?model.id+' · '+model.name:model.id
      if(!label.toLowerCase().includes(query))continue
      const option=create('div',label)
      option.id=menu.id+'-'+menu.childElementCount
      option.role='option'
      option.ariaSelected=String(input.value===model.id)
      if(used.has(model.id)){
        option.ariaDisabled='true'
        option.append(create('small','已添加'))
      }else option.onclick=()=>{
        input.value=model.id
        selectModel(model)
        commit()
      }
      menu.append(option)
    }
    if(!menu.childElementCount)menu.append(paragraph('没有匹配项，可手动填写模型标识。'))
    menu.hidden=false
    const bounds=el('fields').getBoundingClientRect(),field=input.getBoundingClientRect()
    const below=bounds.bottom-field.bottom
    menu.classList.toggle('above',below<menu.offsetHeight+4 && field.top-bounds.top>below)
    input.ariaExpanded='true'
  }
  menu.onmousedown=e=>e.preventDefault()
  input.onblur=commit
  input.onfocus=()=>show()
  input.onclick=()=>{if(menu.hidden)show()}
  input.addEventListener('input',()=>show(input.value.trim().toLowerCase()))
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      if(!models.length)return
      e.preventDefault()
      if(menu.hidden)show()
      const options=[...menu.children].filter(o=>o.onclick)
      if(!options.length)return
      const step=e.key==='ArrowDown'?1:-1
      const index=active?options.indexOf(active)+step:step===1?0:options.length-1
      active?.classList.remove('active')
      active=options[(index+options.length)%options.length]
      active.classList.add('active')
      input.setAttribute('aria-activedescendant',active.id)
      active.scrollIntoView({block:'nearest'})
    }else if(!menu.hidden&&(e.key==='Escape'||e.key==='Enter')){
      e.preventDefault()
      if(e.key==='Enter'&&active)active.click()
      else if(e.key==='Escape'){
        input.value=committed
        input.oninput()
        close()
      }else commit()
    }
  }
  return candidates=>{
    models=candidates
    commit()
    input.role=models.length?'combobox':null
    input.ariaAutoComplete=models.length?'list':null
    if(models.length)input.setAttribute('aria-controls',menu.id)
    else input.removeAttribute('aria-controls')
    input.placeholder=models.length?'搜索或填写 ID':'上游模型 ID'
    box.classList.toggle('available',!!models.length)
  }
}

function editProvider(prior) {
  dialog(prior?'编辑供应商':'添加供应商','测试并保存',async()=>{
    const response=await request('provider',payload('save'))
    return response.renewGrants?'配置已保存。原路由已失效，请重新授权相关员工。':'默认模型测试通过，配置已保存。'
  })
  const editor=providerBox(el('fields'),'provider-editor')
  const basic=providerBox(editor,'provider-grid provider-basic')
  const label=providerField(basic,'供应商名称',{value:prior?.label??'',maxLength:48,required:true,placeholder:'例如 内部推理服务'})
  const protocol=providerChoice(basic,'接口协议',{'openai-completions':'OpenAI Chat Completions','anthropic-messages':'Anthropic Messages'},
    prior?.protocol??'openai-completions')
  const target=providerField(basic,'接口根地址',{type:'url',value:prior?.endpoint??'',maxLength:512,required:true,placeholder:'https://example.org/v1'})
  const invalidAddress='请填写有效的接口根地址，例如 https://example.org/v1 或 http://localhost:8000/v1。'
  const key=providerField(basic,'服务端密钥',{type:'password',autoComplete:'new-password',maxLength:4096,required:!prior?.configured,
    placeholder:prior?.configured?'留空沿用当前密钥':'仅保存在服务端'})
  const guidance=paragraph(''),warning=create('p','HTTP 会明文传输密钥和对话内容，请仅在可信网络中使用。','provider-warning')
  editor.append(guidance,warning)
  const discovery=providerBox(editor,'provider-test')
  const status=paragraph('')
  status.setAttribute('role','status')
  const discover=button('获取可用模型',async()=>{
    if(!target.reportValidity()||!key.reportValidity())return
    const stamp=connectionVersion
    if(candidates.length)setCandidates([])
    discover.disabled=true
    status.textContent='正在获取…'
    try{
      const {models}=await request('provider',payload('listModels'))
      if(stamp!==connectionVersion)return
      setCandidates(models)
      status.textContent=models.length?'已获取 '+models.length+' 个模型':'未获取到可用模型，可手动填写模型标识。'
    }catch(e){
      if(stamp===connectionVersion)status.textContent=e.message
    }finally{
      if(stamp===connectionVersion)discover.disabled=false
    }
  })
  discovery.append(discover,status)
  const list=providerBox(editor,'provider-models')
  const parts=[]
  let candidates=[],connectionVersion=0
  function setCandidates(models){
    candidates=models
    for(const part of parts)part.updatePicker(models)
  }
  function resetCandidates(){
    connectionVersion++
    if(candidates.length)setCandidates([])
    if(status.textContent)status.textContent='连接信息已更改，请重新获取模型。'
    discover.disabled=false
    warning.hidden=!/^http:/i.test(target.value.trim())
  }
  target.oninput=()=>{
    target.setCustomValidity(target.validity.typeMismatch?invalidAddress:'')
    resetCandidates()
  }
  key.oninput=resetCandidates
  const more=button('添加模型',()=>{add();changed()})
  const actions=providerBox(editor,'provider-actions')
  const defaults=providerChoice(actions,'供应商默认模型',{},'')
  actions.append(more)
  const result=paragraph('')
  result.setAttribute('role','status')
  let version=0
  function changed(){
    version++
    result.textContent=''
    el('problem').textContent=''
  }
  editor.addEventListener('input',changed)
  editor.addEventListener('invalid',event=>revealProviderField(event.target),true)
  const settings=providerBox(editor,'provider-settings')
  const connection=providerConnection(settings,prior?.config)
  const headers=providerHeadersForm(settings,prior,()=>{resetCandidates();changed()})
  const openai=()=>protocol.value==='openai-completions'
  protocol.onchange=()=>{
    resetCandidates()
    const switched=prior&&protocol.value!==prior.protocol
    guidance.textContent=(openai()?'OpenAI 兼容接口通常填写到 /v1。':'Messages 接口可填写到根路径。')+
      (switched?'更换协议需重填密钥和请求头，保存后仅保留当前协议的兼容选项及可用生成参数。':
        prior?'更换地址或协议需重填凭据。切换上游、移除模型或调整上下文及输出上限需重新授权。':'')
    connection.protocol(openai())
    for(const part of parts)part.protocol(openai())
  }
  protocol.onchange()
  const refresh=()=>{
    const prev=defaults.value
    setOptions(defaults)
    more.disabled=parts.length>=32
    const ids=new Set()
    parts.forEach((part,index)=>{
      const id=part.id.value.trim()
      part.id.setCustomValidity(id&&ids.has(id)?'已添加此模型，请选择其他模型。':'')
      ids.add(id)
      defaults.add(new Option(part.name.value.trim()||id||'待填写模型',part.uid))
      part.title.textContent='模型 '+(index+1)
      part.remove.hidden=parts.length<2
    })
    if(parts.some(x=>x.uid===prev))defaults.value=prev
  }
  function add(model) {
    if(parts.length>=32)return
    const container=providerBox(list,'provider-model','section')
    const bar=providerBox(container,'provider-model-title')
    const item={uid:crypto.randomUUID(),title:create('strong')}
    item.remove=button('移除模型',()=>{
      if(parts.length<=1)return
      parts.splice(parts.indexOf(item),1)
      container.remove()
      refresh()
      changed()
    })
    bar.append(item.title,item.remove)
    const grid=providerBox(container)
    item.id=providerField(providerBox(grid,'provider-picker'),'模型标识',{required:true,value:model?.id??'',autoComplete:'off',maxLength:128})
    item.name=providerField(grid,'显示名称',{required:true,maxLength:64})
    const context=providerField(grid,'上下文长度',{required:true,type:'number',min:2,max:2097152})
    const output=providerField(grid,'最大输出',{required:true,type:'number',min:1,max:393216})
    const edited=new Set()
    for(const field of [item.name,context,output])field.addEventListener('input',()=>edited.add(field))
    const checkLimits=()=>output.setCustomValidity(output.valueAsNumber>=context.valueAsNumber?'最大输出必须小于上下文长度。':'')
    context.oninput=output.oninput=checkLimits
    function fill(selected){
      const {defaultContextWindow=65536,defaultMaxTokens=4096}=connection.defaults()??{}
      if(selected&&!edited.has(item.name))item.name.value=selected.name||selected.id.slice(0,64)
      if(!edited.has(context))context.value=selected?.contextWindow??defaultContextWindow
      if(!edited.has(output)){
        const limit=selected?.maxTokens??defaultMaxTokens
        // Leave room for input without guessing a larger context window.
        output.value=limit>=context.valueAsNumber?Math.min(defaultMaxTokens,Math.floor(context.valueAsNumber/2)):limit
      }
      checkLimits()
    }
    fill(model)
    item.updatePicker=providerModelPicker(item,parts,selected=>{
      fill(selected.id===model?.id?model:selected)
      refresh()
      changed()
    })
    item.updatePicker(candidates)
    const input=providerInputModes(grid,'输入类型','跟随供应商',model?.input)
    const thinking=providerThinking(grid,model)
    const sampling=providerSampling(container,model?.sampling)
    const compat=providerCompat(container,'模型协议兼容',model?.compat)
    item.protocol=api=>{sampling.protocol(api);compat.protocol(api)}
    item.protocol(openai())
    item.read=()=>({id:item.id.value.trim(),name:item.name.value.trim(),contextWindow:context.valueAsNumber,
      maxTokens:output.valueAsNumber,input:input(),...thinking(),sampling:sampling.read(),compat:compat.read()})
    parts.push(item)
    item.id.oninput=item.name.oninput=refresh
    refresh()
    if(model&&model.id===prior?.defaultModel)defaults.value=item.uid
    if(!model)item.id.focus()
  }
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
  const footer=providerBox(editor,'provider-test')
  footer.append(test,paragraph('测试和保存会向默认模型发送简短消息，消耗少量 Token。'))
  editor.append(result)
  for(const model of prior?.models??[null])add(model)
  function payload(action) {
    const endpoint=target.value.trim()
    let address
    try{address=new URL(endpoint)}catch{providerProblem(target,invalidAddress)}
    const newTarget=prior&&(address.href.replace(/\/+$/,'')!==prior.endpoint||prior.protocol!==protocol.value)
    if(newTarget&&!key.value)providerProblem(key,'更换接口地址或协议时，请重新填写密钥。')
    const details={action,id:prior?.id,revision:prior?.revision,protocol:protocol.value,
      endpoint,key:key.value.trim(),...headers(newTarget)}
    if(action==='listModels')return details
    return {...details,label:label.value.trim(),defaultModel:parts.find(x=>x.uid===defaults.value)?.id.value.trim(),
      models:parts.map(item=>item.read()),config:connection.read()}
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
    setOptions(preferred,...active.map(c=>new Option(c.title,c.id)))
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
