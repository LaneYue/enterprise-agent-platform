// Loaded by the same authenticated admin shell as the employee list.
async function renderMcp(root,overview,signal) {
  const statusText={connected:'已连接',changed:'目录已变化',failed:'连接异常',unconfigured:'待配置'}
  const toolsList=tools=>{
    const list=create('ul',null,'mcp-tools')
    for(const tool of tools) {
      const li=create('li')
      li.append(create('b',tool.name),create('small',tool.description||'未提供说明'))
      list.append(li)
    }
    return list
  }
  function edit(service) {
    const saved=service?.configured
    let proof,stamp=0
    dialog(service?'编辑 MCP 服务':'登记 MCP 服务','测试连接',async()=>{
      const current=stamp
      const payload={id:id.value.trim(),title:title.value.trim(),endpoint:address.value.trim(),
        auth:auth.value,token:auth.value==='bearer'?token.value:'',version:service?.version??0}
      if(proof) {
        if(!confirmed.checked) throw Error('请确认上游服务及凭据仅允许读取已授权数据。')
        const result=await request('mcp',{...payload,action:'save',proof})
        return '已保存第 '+result.revision+' 版工具目录。'
      }
      const response=await request('mcp',{...payload,action:'test'})
      if(stamp!==current||!id.isConnected) return false
      proof=response.proof
      preview.replaceChildren(create('b','连接成功 · '+response.tools.length+' 个只读工具'),
        toolsList(response.tools),paragraph(response.replace?'服务地址或工具目录有变化，或无法读取原配置。保存将撤销原授权，请重新下发。':
        !service?'登记后默认无人可用，请到用户组页面授权。':'工具目录不变，保留原授权。'),consent)
      preview.hidden=false
      el('apply').textContent=service?'确认更新':'确认登记'
      preview.scrollIntoView({block:'nearest'})
      return false
    })
    const title=field('服务名称',service?.title??'','text',{maxLength:48,required:true,placeholder:'例如 库存查询'})
    const id=field('服务标识',service?.id??'','text',{pattern:'[a-z][a-z0-9_]{0,23}',maxLength:24,required:true,
      readOnly:!!service,placeholder:'小写字母开头，例如 inventory'})
    const address=field('服务地址','','text',{maxLength:1024,required:!saved,autocomplete:'off',spellcheck:false,
      placeholder:saved?'留空沿用现有地址':'https://example.org/mcp'})
    const auth=select('身份验证',{...(saved?{keep:'沿用现有设置'}:{}),bearer:'Bearer 令牌',none:'无需令牌'},saved?'keep':'bearer')
    const token=field('访问令牌','','password',{maxLength:4096,autocomplete:'new-password'})
    const consent=create('label',null,'check')
    const confirmed=create('input')
    confirmed.type='checkbox'
    consent.append(confirmed,document.createTextNode('已核对上游服务和账号仅提供只读访问'))
    const preview=create('div',null,'mcp-preview')
    el('fields').append(paragraph('支持 Streamable HTTP，登记时只读取声明为只读的工具。更新地址时须重新指定身份验证方式。'),preview)
    function reset() {
      stamp++
      proof=null
      token.required=auth.value==='bearer'
      token.parentElement.hidden=!token.required
      if(!token.required) token.value=''
      preview.hidden=true
      confirmed.checked=false
      el('apply').textContent='测试连接'
    }
    for(const input of [title,id,address,auth,token]) input.oninput=reset
    reset()
    title.focus()
  }

  async function check(service,control) {
    control.disabled=true
    control.textContent='测试中…'
    try {
      const result=await request('mcp',{action:'check',id:service.id,version:service.version})
      if(signal.aborted) return
      message(statusText[result.status])
      await load()
    } catch(error) {
      if(!signal.aborted) message(error.message)
    } finally {
      control.disabled=false
      control.textContent='测试连接'
    }
  }

  function toggle(service) {
    const label=service.enabled?'停用服务':'启用服务'
    dialog(label+' · '+service.title,label,async()=>{
      await request('mcp',{id:service.id,version:service.version,action:service.enabled?'disable':'enable'})
      return service.enabled?'服务已停用。':'服务已启用。'
    },service.enabled)
    el('fields').append(paragraph(service.enabled?
      '现有授权保留。停用后将拒绝所有新调用。':'将重新核对连接和工具目录。启用后原有授权会生效。'))
  }

  const table=create('table')
  const labels=['服务与标识','只读工具','连接状态','最近检查','操作']
  const header=table.createTHead().insertRow()
  for(const [i,label] of labels.entries()) header.append(create('th',label,i===labels.length-1?'num':null))
  const rows=table.createTBody()
  const wrap=create('div',null,'table-wrap mcp-table')
  wrap.append(table)
  function renderRow(service) {
    const tr=rows.insertRow()
    const cell=(index,...nodes)=>{
      const td=tr.insertCell()
      td.dataset.label=labels[index]
      td.append(...nodes)
    }
    const name=create('div')
    name.append(create('b',service.title),create('small',service.id+' · 第 '+service.revision+' 版'))
    cell(0,name)
    const details=create('details')
    details.append(create('summary',service.tools.length+' 个工具'),toolsList(service.tools))
    cell(1,details)
    const status=!service.configured?'待配置':!service.enabled?'已停用':statusText[service.status]
    const tag=create('span',status,'tag '+(status==='已连接'?'ready':status==='已停用'?'':'failed'))
    cell(2,tag)
    cell(3,create('span',date(service.checkedAt)))
    const actions=create('div',null,'actions')
    actions.append(actionButton('编辑',()=>edit(service),'primary'))
    if(service.configured) actions.append(button('测试连接',e=>check(service,e.currentTarget)),actionSep(),
      actionButton(service.enabled?'停用':'启用',()=>toggle(service),service.enabled?'danger':'positive'))
    cell(4,actions)
  }

  const tools=create('div',null,'toolbar mcp-bar')
  const add=button('登记服务',()=>edit())
  add.className='primary'
  tools.append(create('h2','已登记服务'),add)
  const note=create('small','正在加载服务目录…')
  root.append(tools,note)
  try {
    const {services}=await request('mcp',{action:'list'})
    if(signal.aborted) return
    if(!services.length) {
      note.textContent='还没有登记服务。登记后可在用户组页面按范围下发只读工具。'
      return
    }
    for(const service of services) renderRow(service)
    note.textContent='展开工具可查看用途。连接状态来自最近一次检查或调用。服务地址和令牌只保存在服务端。'
    root.append(wrap)
    root.append(note)
    note.classList.add('mcp-note')
  } catch(error) {
    if(!signal.aborted) {note.className='danger-text';note.textContent=error.message}
  }
}
