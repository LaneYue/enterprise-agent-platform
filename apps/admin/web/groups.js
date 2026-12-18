'use strict'
// Uses the native admin dialog, table, request and theme helpers. Keep draft
// scopes in this page only; the server recomputes the preview at submission.
async function renderGroups(root,data,signal,initialLogin) {
  const screen=create('section',null,'org')
  root.replaceChildren(screen)
  const groupApi=body=>request('groups',body)
  const live=()=>!signal.aborted && screen.isConnected
  let state
  try {state=await groupApi({action:'list'})} catch(error) {
    if(live()) screen.append(paragraph(error.message))
    return
  }
  if(!live()) return
  const {groups,people,catalog,grants,departments}=state
  const category={model:'模型',skill:'团队技能',mcp:'MCP 工具',data:'只读数据表'}
  const resourceKey=item=>JSON.stringify([item.kind,item.resource,item.revision])
  const modelId=item=>item.resource.slice(item.resource.indexOf('/')+1)
  const subtitle=item=>item.kind==='model'?'模型 · '+modelId(item):category[item.kind]+' · 第 '+item.revision+' 版'+
    (item.kind==='skill'?'':' · '+item.resource)
  const toolbar=create('div',null,'org-tabs')
  const main=create('div')
  const tab=(title,page)=>{
    const node=button(title,()=>show(page))
    toolbar.append(node)
    return node
  }
  const tabs={groups:tab('用户组','groups'),assign:tab('下发资源','assign'),person:tab('员工权限','person')}
  screen.append(toolbar,main)
  let lookup=0
  function show(page,group) {
    lookup++
    for(const [key,node] of Object.entries(tabs)) node.setAttribute('aria-pressed',String(key===page))
    main.replaceChildren()
    if(page==='groups') groupList()
    if(page==='assign') assign(group)
    if(page==='person') inspectPerson()
  }
  function action(name,run,cls='') {
    const node=button(name,run)
    node.className=cls
    return node
  }
  function row(...children) {
    const line=create('div',null,'org-line')
    line.append(...children)
    return line
  }
  function table(labels,items,empty) {
    if(!items.length) return create('p',empty,'org-empty')
    const container=create('div',null,'table-wrap')
    const sheet=create('table'),head=create('thead'),body=create('tbody')
    head.append(cells(labels,true))
    for(const item of items) {
      const tr=cells(item)
      for(const cell of tr.cells) cell.dataset.label=labels[cell.cellIndex]?.content??labels[cell.cellIndex]
      body.append(tr)
    }
    sheet.append(head,body)
    container.append(sheet)
    return container
  }
  function dropdown(title) {
    const box=enhanceSelect(create('select'))
    box.setAttribute('aria-label',title)
    return box
  }
  function groupList() {
    const add=action('新建用户组',()=>edit(),'primary')
    main.append(row(create('h2','用户组 · '+groups.length),add),
      table(['用户组','成员','直接下发',num('操作')],groups.map(group=>{
        const count=grants.filter(g=>g.scope_kind==='group'&&g.scope_id===group.id).length
        const controls=create('div',null,'actions')
        controls.append(actionButton('成员与名称',()=>edit(group),'primary'),
          actionButton('下发资源',()=>show('assign',group),'primary'),actionSep(),actionButton('解散',()=>edit(group,true),'danger'))
        const list=group.members.slice(0,3).join('、')+(group.members.length>3?' 等':'')
        return [create('b',group.name),stack(group.members.length+' 人',list),count+' 项',num(controls)]
      }),'还没有用户组。可将不同部门的员工加入同一个项目组。'),
      paragraph('一名员工可加入多个用户组，所属部门保持不变。改名保留授权，解散后同名新组不会继承。'))
  }
  function edit(group,remove=false) {
    const before=new Set(group?.members)
    const choices=[]
    const title=remove?'解散用户组':group?'编辑用户组':'新建用户组'
    const ref=paragraph(remove?'将移除本组成员关系及直接下发给本组的资源。员工账号、个人卷及其他来源授权保留。':
      '可跨部门选择成员。未选成员时可以先创建空组。')
    dialog(title,'预览影响',async()=>{
      const version=group?{id:group.id,revision:group.revision}:{}
      const payload=remove?{action:'dissolve',...version}:{action:'save',...version,name:name.value,
        members:choices.filter(input=>input.checked).map(input=>input.value)}
      const preview=await groupApi(payload)
      if(ref.isConnected && el('modal').open) confirm(payload,preview)
      return false
    },remove)
    const name=field('用户组名称',group?.name??'','text',{required:true,maxLength:48,readOnly:remove,placeholder:'例如 季度复盘小组'})
    el('fields').append(ref)
    if(remove) return
    const search=field('搜索成员','','search',{placeholder:'员工账号或部门'})
    const selected=create('small')
    const list=create('div',null,'audience org-members')
    const displayCount=()=>{selected.textContent='已选 '+choices.filter(input=>input.checked).length+' 人'}
    for(const member of people) {
      const label=create('label',null,'check'),input=create('input')
      input.type='checkbox'
      input.value=member.login
      input.checked=before.has(member.login)
      input.disabled=!member.enabled && !input.checked
      input.onchange=displayCount
      choices.push(input)
      label.append(input,document.createTextNode(member.login+' · '+(member.department||'无部门')+(member.enabled?'':'（停用）')))
      list.append(label)
    }
    search.oninput=()=>{
      for(const item of list.children) item.hidden=!item.textContent.toLowerCase().includes(search.value.trim().toLowerCase())
    }
    const choose=checked=>{
      for(const input of choices) if(!input.disabled && !input.parentElement.hidden) input.checked=checked
      displayCount()
    }
    el('fields').append(row(selected,button('全选当前',()=>choose(true)),button('取消当前',()=>choose(false))),list)
    displayCount()
    name.focus()
  }
  function assign(initial) {
    const target=dropdown('授权对象')
    const options=[]
    target.add(new Option('选择授权对象',''))
    function add(title,kind,items) {
      if(!items.length) return
      const section=create('optgroup')
      section.label=title
      for(const [id,label] of items) {
        const option=new Option(label,String(options.length))
        option.selected=kind==='group' && id===initial?.id
        section.append(option)
        options.push({kind,id})
      }
      target.append(section)
    }
    add('用户组','group',groups.map(g=>[g.id,'用户组 · '+g.name]))
    add('部门','department',departments.map(name=>[name,'部门 · '+name]))
    add('员工','person',people.map(p=>[p.login,'员工 · '+p.login+(p.enabled?'':'（停用）')]))
    add('全体','all',[['','全体员工（含以后新增的账号）']])
    const mode=dropdown('授权操作')
    mode.add(new Option('下发','grant'))
    mode.add(new Option('撤销','revoke'))
    const preferred=dropdown('本范围新会话默认模型')
    const defaults=create('div',null,'org-default')
    defaults.append(create('b','本范围新会话默认模型'),preferred,
      paragraph('优先顺序为个人、用户组、部门、全员。加入多个组时，采用最近一次明确设置的组默认值。更改只影响新会话。'))
    const box=create('div')
    const summary=create('small')
    const problem=create('p',null,'danger-text')
    problem.setAttribute('role','alert')
    const selected=new Set()
    const verify=action('预览影响',async()=>{
      const payload={action:'assign',scope:scope(),enabled:mode.value==='grant',
        resources:[...selected].map(({kind,resource,revision})=>({kind,resource,revision}))}
      if(choiceChanged||[...selected].some(r=>r.kind==='model'))payload.preferred=preferred.value||null
      verify.disabled=target.disabled=mode.disabled=preferred.disabled=true
      box.inert=true
      try {
        const preview=await groupApi(payload)
        if(live() && verify.isConnected) confirm(payload,preview)
      } catch(error){if(live()) problem.textContent=error.message}
      finally {target.disabled=mode.disabled=false;box.inert=false;update()}
    },'primary')
    const scope=()=>target.value===''?null:options[Number(target.value)]
    let choiceChanged=false,manualChoice=null
    const current=()=>state.defaults.find(d=>d.scope_kind===scope()?.kind&&d.scope_id===scope()?.id)?.resource
    const update=()=>{
      const subject=scope()
      const applied=new Set(subject?grants.filter(g=>g.kind==='model'&&g.scope_kind===subject.kind&&g.scope_id===subject.id)
        .map(g=>g.resource):[])
      const before=current()
      let touched=false
      for(const item of selected)if(item.kind==='model') {
        touched=true
        if(mode.value==='grant')applied.add(item.resource)
        else applied.delete(item.resource)
      }
      const choices=catalog.filter(item=>item.kind==='model'&&applied.has(item.resource)&&item.enabled)
      const keep=manualChoice||before
      setOptions(preferred,...choices.map(item=>new Option(item.title+' · '+modelId(item),item.resource)))
      if(choices.some(item=>item.resource===keep))preferred.value=keep
      else {
        manualChoice=null
        if(!touched&&before!==preferred.value)preferred.add(new Option('选择默认模型','',true,true),0)
      }
      defaults.hidden=!choices.length
      const withdrawing=mode.value==='revoke'
      preferred.disabled=withdrawing&&!touched
      choiceChanged=!preferred.disabled&&!!preferred.value&&preferred.value!==before
      summary.textContent='已选 '+selected.size+' 项'+(choiceChanged?' · 更改默认模型':'')
      verify.disabled=(!selected.size&&!choiceChanged)||selected.size>256
    }
    preferred.onchange=()=>{manualChoice=preferred.value;update()}
    function draw() {
      manualChoice=null
      selected.clear()
      setOptions(preferred)
      problem.textContent=''
      update()
      const subject=scope()
      box.replaceChildren()
      if(!subject) return
      const enabled=mode.value==='grant'
      const granted=new Set(grants.filter(g=>g.scope_kind===subject.kind && g.scope_id===subject.id).map(resourceKey))
      const unavailable=subject.kind==='person'&&!people.find(p=>p.login===subject.id)?.enabled
      const rows=catalog.filter(item=>granted.has(resourceKey(item))!==enabled)
        .map(item=>{
          const choice=create('input')
          choice.type='checkbox'
          choice.disabled=enabled && (!item.enabled||unavailable)
          choice.onchange=()=>{if(choice.checked) selected.add(item);else selected.delete(item)
            if(item.kind==='model'&&mode.value==='revoke')manualChoice=null
            update()}
          const label=create('label',null,'org-choice')
          label.append(choice,stack(item.title,subtitle(item)))
          const status=choice.disabled?'暂不可下发':granted.has(resourceKey(item))?'本范围已授权':'本范围未授权'
          return [label,status]
        })
      box.append(table(['选择资源','当前授权'],rows,enabled?'暂无可新增的资源。新技能须先审核发布。':'此范围暂未直接获得资源。'))
    }
    target.onchange=mode.onchange=draw
    const bar=row(target,mode,summary,verify)
    bar.classList.add('org-assign')
    main.append(bar,problem,defaults,box,
      paragraph('可同时选择模型、团队技能、只读表格和 MCP 工具。只下发技能不会开放数据。撤销只影响所选来源。'))
    draw()
  }
  function inspectPerson() {
    const person=dropdown('核对员工')
    const output=create('div')
    person.add(new Option('选择员工账号',''))
    for(const p of people) person.add(new Option(p.login+' · '+(p.department||'无部门'),p.login))
    main.append(row(person),output,paragraph('个人技能和内置技能由工作台管理。模型授权按来源合并，默认模型只用于新会话。'))
    person.onchange=async()=>{
      const token=++lookup,login=person.value
      output.replaceChildren()
      if(!login) return
      try {
        const result=await groupApi({action:'person',login})
        if(!live() || token!==lookup) return
        const employee=result
        if(employee) {
          const stats=create('div',null,'org-facts')
          const route=result.grants.find(g=>g.kind==='model'&&g.resource===result.preferred)
          const direct=!!employee.hostSource
          const label=route?.title??(direct?sources[employee.hostSource]:'未指定')
          stats.append(stack(employee.department||'未设部门','部门'),
            stack(stateNames[status(employee)]||employee.state,'工作区'),
            stack(fmt(employee.tokens),'本月 Token'),
            stack(employee.enabled?label:'账号已停用',employee.paused?'调用已暂停':
              result.defaultSource?'新会话默认 · '+result.defaultSource:'新会话默认模型'))
          output.append(stats)
        }
        output.append(paragraph(result.groups.length?'所在用户组 · '+result.groups.join('、'):'暂未加入用户组'))
        const byResource=new Map()
        for(const grant of result.grants) {
          const id=resourceKey(grant)
          if(!byResource.has(id)) byResource.set(id,{item:grant,sources:[]})
          byResource.get(id).sources.push(grant.source)
        }
        const rows=[...byResource.values()].map(({item,sources})=>[stack(item.title,subtitle(item)),sources.join('、')])
        if(employee?.enabled&&employee.hostSource)
          rows.unshift([stack('DeepSeek · '+families[employee.models],'个人直授'),sources[employee.hostSource]])
        if(result.grants.some(g=>g.kind==='model'))output.append(paragraph(
          '默认模型按个人、用户组、部门、全员依次选取。多组冲突时采用最近一次设置的组默认值。'))
        output.append(table(['可用资源','授权来源'],rows,
          result.enabled?'没有生效的企业授权。':'账号已停用，所有企业授权均不生效。'))
      } catch(error){if(live() && token===lookup) output.append(paragraph(error.message))}
    }
    if(initialLogin){
      person.value=initialLogin
      initialLogin=null
      void person.onchange()
    }
  }
  function confirm(payload,preview) {
    const remove=payload.action==='dissolve'||payload.enabled===false
    const action=payload.action==='save'?'确认保存':payload.action==='dissolve'?'确认解散':remove?'确认撤销':'确认下发'
    dialog('核对影响',action,async()=>{
      await groupApi({...payload,proof:preview.proof})
      return payload.action==='assign'?'资源授权已更新。':'用户组已更新。'
    },remove)
    const content=create('div',null,'org-preview')
    content.append(create('b',preview.label+(preview.renamed?' → '+preview.name:'')))
    const add=(title,items)=>{if(items?.length) content.append(paragraph(title+' · '+items.join('、')))}
    add('加入',preview.added)
    add('移出',preview.removed)
    if(!preview.added && !preview.removed) add('当前成员',preview.affected)
    if(payload.action==='assign' && payload.scope.kind!=='person')
      content.append(paragraph('范围会随成员变化，后续加入的员工同样适用。'))
    if(preview.choice) content.append(paragraph('本范围新会话默认模型 · '+(preview.choice.label??'无')))
    for(const impact of preview.impacts) {
      content.append(stack(impact.item.title,subtitle(impact.item)))
      add('新增可用',impact.gain)
      add('失去权限',impact.lose)
      add('仍可使用',impact.keep.map(p=>p.login+'（'+p.sources.join('、')+'）'))
      add('账号或服务已停用',impact.inactive)
    }
    if(remove||preview.removed?.length) content.append(paragraph('撤权会阻止后续读取，已导出的副本仍会保留。'))
    el('fields').append(content)
  }
  show(initialLogin?'person':'groups')
}
