// Loaded on demand in an authenticated employee workbench. Text from an
// imported file, another employee or the model is always rendered as text.
const create=(tag,text,cls)=>{
  const element=document.createElement(tag)
  if (text!=null) element.textContent=text
  if (cls) element.className=cls
  return element
}
const sources={company:'内置',team:'团队共享',personal:'我的技能',dataset:'企业数据'}
const packLabel='个人技能包'
async function encoded(file) {
  const bytes=new Uint8Array(await file.arrayBuffer())
  let text=''
  for(let i=0;i<bytes.length;i+=32768) text+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return btoa(text)
}
const button=(text,run,cls)=>{
  const node=create('button',text,cls)
  node.type='button'
  node.onclick=run
  return node
}
const line=(...children)=>{
  const row=create('div',null,'wt-line')
  row.append(...children)
  return row
}
const time=value=>new Date(value).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'})
function state(item) {
  if(item.shadowed) return '同名命令当前使用个人技能包'
  if(item.source==='package') return item.scope+'技能包'
  if(item.source==='team') return (item.category?'团队 · '+item.category:'团队共享')+' · 第 '+item.revision+' 版'
  if(item.source!=='personal') return item.category??sources[item.source]
  const values=['我的','第 '+item.revision+' 版']
  if(!item.enabled) values.push('已停用')
  if(item.pending) values.push(item.pending===item.revision?'待审核':'第 '+item.pending+' 版待审核')
  if(item.published) values.push(item.published===item.revision?'已发布':'第 '+item.published+' 版已发布')
  if(item.review==='rejected') values.push('已退回')
  if(item.review==='revoked') values.push('已下架')
  return values.join(' · ')
}

export function openLibrary(insert,currentSession) {
  if (document.querySelector('dialog[data-workthink-skills]')) return
  if (!document.querySelector('link[data-workthink-skills]')) {
    const link=create('link')
    link.rel='stylesheet'
    link.href=new URL('skills.css',import.meta.url).href
    link.dataset.workthinkSkills=''
    document.head.append(link)
  }
  const dialog=create('dialog')
  dialog.dataset.workthinkSkills=''
  dialog.setAttribute('aria-label','技能库')
  const title=create('h2','技能库'),main=create('div',null,'wt-main'),notice=create('div',null,'wt-notice')
  notice.setAttribute('role','status')
  const controller=new AbortController()
  let data=[],tab='all',query='',busy=false,dirty=false,packError=''
  const close=()=>{
    if(busy || (dirty && !window.confirm('放弃尚未保存的内容？'))) return
    dialog.close()
  }
  dialog.addEventListener('cancel',e=>{e.preventDefault();close()})
  dialog.addEventListener('close',()=>{controller.abort();dialog.remove()},{once:true})
  const dismiss=button('×',close,'wt-dismiss')
  dismiss.setAttribute('aria-label','关闭技能库')
  dialog.append(line(title,dismiss),notice,main)
  document.body.append(dialog)
  dialog.showModal()
  const start=label=>{
    title.textContent=label
    notice.textContent=''
    dirty=false
    main.replaceChildren()
    main.scrollTop=0
  }
  async function request(body,history) {
    const url=new URL('skills',import.meta.url).href+(history?'?history='+encodeURIComponent(history):'')
    const res=await fetch(url,{method:body?'POST':'GET',cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),
      headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined})
    const result=await res.json()
    if(!res.ok) throw Error(result.error||'暂时无法访问技能库，请稍后重试。')
    return result
  }
  async function packages(action,payload={}) {
    const sessionId=currentSession()
    const res=await fetch(new URL('../workthink/skill-packages',import.meta.url),{method:'POST',cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(25000)]),
      headers:{'content-type':'application/json','x-workthink-package':'1'},
      body:JSON.stringify({...payload,action,sessionId})})
    if(sessionId!==currentSession()) throw Error('对话已切换，请重新打开技能库。')
    if(res.ok && action==='export') return res.blob()
    const result=await res.json()
    if(!res.ok) throw Error(result.error||'请检查技能包后重试。')
    return result
  }
  async function catalog() {
    packError=''
    const [{skills,sources},native]=await Promise.all([request(),packages('list').catch(async()=>{
      // The new-conversation button can switch composers during a fetch.
      await new Promise(resolve=>setTimeout(resolve,300))
      return packages('list')
    }).catch(()=>{
      packError='个人技能包暂时不可用，请打开对话后刷新。'
      return {packages:[]}
    })])
    const bundles=native.packages.map(item=>({...item,title:item.name,source:'package',enabled:true}))
    // DSH returns the winner for this conversation. A cached platform
    // definition must never send a slash command resolving to a local pack.
    const local=new Set(bundles.map(item=>item.name))
    const tables=sources.map(source=>({
      name:source.name,title:source.title,source:'dataset',enabled:true,revision:source.revision,
      category:'只读 · 第 '+source.revision+' 版 · '+source.count+' 行',description:source.description,
      content:'可用字段\n'+source.fields.join('、')+'\n\n使用后，Agent 会在当前工作区生成 Excel 副本，原表保持不变。',
      prefix:'请使用企业数据表「'+source.title+'」（'+source.name+' 第 '+source.revision+' 版），',
      prompt:'核对明细并生成分析工作簿。',
    }))
    for(const item of [...skills,...tables]) {
      if(item.enabled&&local.has(item.source==='dataset'?'wt-analysis':item.name)) item.shadowed=true
    }
    return [...skills,...bundles,...tables]
  }
  async function act(operation) {
    if (busy) return
    busy=true
    main.inert=true
    notice.textContent=''
    try {await operation()} catch(error) {
      notice.textContent=error instanceof TypeError || error instanceof DOMException?
        '无法连接技能库，请稍后重试。':error.message
    } finally {
      busy=false
      main.inert=false
      main.querySelector('[data-focus]')?.focus()
    }
  }
  const change=(payload,message)=>act(async()=>{
    if(!packError&&((payload.action==='save'&&!payload.revision)||(payload.action==='toggle'&&payload.enabled))) {
      try {payload.sessionId=currentSession()} catch { /* Check the personal roots on a blank workbench. */ }
    }
    const {name}=await request(payload)
    dirty=false
    data=await catalog()
    const item=data.find(x=>x.name===name && x.source==='personal')
    if(item) detail(item)
    else list()
    notice.textContent=message
  })
  const label=item=>item.source==='package'?packLabel+' /'+item.name:
    item.title+(['team','personal'].includes(item.source)?' · '+sources[item.source]+' /'+item.name:'')
  const compose=instruction=>{
    try{insert({instruction});dialog.close()}catch(error){notice.textContent=error.message}
  }
  const current=(item,run,inspect=false)=>act(async()=>{
    data=await catalog()
    const fresh=data.find(entry=>entry.source===item.source && entry.name===item.name)
    if(!fresh || fresh.enabled!==item.enabled || fresh.revision!==item.revision || fresh.publication!==item.publication) {
      if(tab==='dataset' && !data.some(entry=>entry.source==='dataset')) tab='all'
      list()
      notice.textContent='可用范围或版本已变更，列表已刷新。请重新选择，原草稿已保留。'
      return
    }
    if(item.source==='package' && fresh.enabled) {
      if(item.scope!==fresh.scope) throw Error('技能包位置已变更，请重新选择。')
      // A direct invocation uses the DSH catalog. Packaging limits apply
      // only to reading the full tree for a preview or a transfer.
      if(inspect||item.digest) Object.assign(fresh,await packages('detail',{name:item.name,digest:item.digest}))
    }
    run(fresh)
  })
  const use=item=>{
    const action=button('使用',()=>current(item,fresh=>{
      if(fresh.shadowed) throw Error('当前对话的同名命令使用个人技能包。请刷新技能库后重新选择。')
      insert(fresh.source==='dataset'?{...fresh,name:'wt-analysis'}:fresh)
      dialog.close()
    }),'wt-use')
    action.disabled=!item.enabled||!!item.shadowed
    action.setAttribute('aria-label','使用 '+label(item))
    action.title=item.shadowed?state(item):'插入到对话框，发送前可继续编辑'
    return action
  }
  function list() {
    start('技能库')
    if(packError) notice.textContent=packError
    const search=create('input')
    search.type='search'
    search.placeholder='搜索技能、命令或用途'
    search.setAttribute('aria-label','搜索技能')
    search.value=query
    search.dataset.focus=''
    const tabs=line(),rows=create('ul')
    const display=()=>{
      rows.replaceChildren()
      const options=data.filter(item=>(tab==='all'||item.source===tab||(tab==='personal'&&item.source==='package')) &&
        [item.title,item.name,item.category,item.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
      for (const item of options) {
        const li=create('li')
        const open=button('',()=>current(item,detail,true),'wt-summary')
        open.setAttribute('aria-label','查看 '+label(item))
        open.append(line(create('b',item.title),create('small',state(item))),
          create('span',item.description))
        li.append(open,use(item))
        rows.append(li)
      }
      if(!options.length) rows.append(create('li',query?'没有匹配的技能。':tab==='personal'?
        '可在对话中创建技能包，也可导入技能包或 SKILL.md。':'暂无共享技能。','wt-empty'))
    }
    for (const [key,name] of Object.entries({all:'全部',...sources})) {
      if(key==='dataset'&&!data.some(item=>item.source==='dataset')) continue
      const choice=button(name,()=>{
        tab=key
        for (const entry of tabs.children) entry.setAttribute('aria-pressed',String(entry===choice))
        display()
      })
      choice.setAttribute('aria-pressed',String(tab===key))
      tabs.append(choice)
    }
    tabs.classList.add('wt-tabs')
    search.oninput=()=>{query=search.value;display()}
    const actions=line(search,button('创建技能',createSkill,'wt-solid'))
    actions.classList.add('wt-library-top')
    main.append(actions,tabs,rows)
    if(packError) main.append(button('刷新技能包',refresh))
    display()
  }
  function detail(item) {
    start(item.title)
    if(item.source==='package') return packageDetail(item)
    const personal=item.source==='personal'
    const info=[sources[item.source],(item.source==='dataset'?'':'/')+item.name,state(item)]
    const actions=line(button('返回技能库',list))
    if(personal) {
      actions.append(button('编辑',()=>edit(item)),button('版本记录',()=>versions(item)),
        button(item.enabled?'停用':'启用',()=>change({...identity(item),action:'toggle',enabled:!item.enabled},
          item.enabled?'个人技能已停用。':'个人技能已启用。')))
      if(item.pending) actions.append(button('撤回申请',()=>change({...identity(item),action:'cancel',requestId:item.requestId},'申请已撤回。')))
      else if(item.enabled && item.published!==item.revision) actions.append(button('申请共享',()=>confirmAction(item,'share')))
      actions.append(button('删除',()=>confirmAction(item,'delete'),'wt-warn'))
    }
    actions.append(use(item))
    actions.classList.add('wt-actions')
    main.append(create('small',[...new Set(info)].join(' · ')),create('p',item.description),create('pre',item.content),actions)
  }
  function packageFiles(item) {
    const summary=create('details')
    summary.open=true
    summary.append(create('summary','包内文件 · '+item.files.length+' 个 · '+Math.ceil(item.size/1024)+' KiB'))
    for(const file of item.files)
      summary.append(create('small',file.path+' · '+file.size+' 字节'+(file.executable?' · 可执行':'')))
    return summary
  }
  function packageDetail(item) {
    const actions=line(button('返回技能库',list))
    actions.classList.add('wt-actions')
    actions.append(
      button('对话修改',()=>compose('请在原目录修改我现有的 DSH 技能包 /'+item.name+'，保留已有资源，完成后用合成数据验证。修改要求如下。\n')),
      button('导出 ZIP',()=>act(async()=>{
        const blob=await packages('export',{name:item.name,digest:item.digest})
        const link=create('a')
        link.download=item.name+'.zip'
        link.href=URL.createObjectURL(blob)
        link.click()
        setTimeout(()=>URL.revokeObjectURL(link.href),30000)
      })),use(item))
    main.append(create('small',state(item)+' · /'+item.name+(item.modelInvocable===false?' · 仅手动调用':'')),
      create('p',item.description),create('pre',item.content),packageFiles(item),actions)
  }
  function identity(item) {return {name:item.name,revision:item.revision}}
  function confirmAction(item,action) {
    start(action==='share'?'申请共享':'删除个人技能')
    const label=item.title+' · 第 '+item.revision+' 版'
    main.append(create('b',label),create('p',action==='share'?
      '管理员会看到这版技能的标题、说明和正文。发布后，获授权的同事可以阅读和调用。请先移除密码、客户信息和个人数据。':
      '删除会停用个人技能并撤回待审核申请。已发布的版本需由管理员下架。历史版本保留在本人账号中。'),
      line(button('取消',()=>detail(item)),button(action==='share'?'确认申请':'确认删除',()=>
        change({...identity(item),action,requestId:item.requestId},action==='share'?'已提交共享申请。':'已删除个人技能。'),action==='share'?'wt-solid':'wt-warn')))
  }
  function versions(item) {
    act(async()=>{
      const result=await request(null,item.name)
      start('版本记录')
      main.append(line(button('返回',()=>detail(item)),create('small','恢复会创建新版本，已发布内容保持不变。')))
      for(const entry of result.history) {
        const panel=create('details')
        const current=entry.revision===item.revision
        panel.append(create('summary','第 '+entry.revision+' 版 · '+time(entry.created_at)+(current?' · 当前版本':'')),
          create('b',entry.title),create('p',entry.description),create('pre',entry.content))
        if(!current) panel.append(button('恢复此版',()=>change({...identity(item),action:'restore',version:entry.revision},'已恢复为新版本。')))
        main.append(panel)
      }
    })
  }
  function field(label,placeholder,value='',maxLength=50,rows=0) {
    const container=create('label',label)
    const input=create(rows?'textarea':'input')
    Object.assign(input,{value,placeholder,maxLength,required:true})
    if(rows) input.rows=rows
    input.oninput=()=>{dirty=true}
    container.append(input)
    main.append(container)
    return input
  }
  function cancel(fn) {
    if (!dirty || window.confirm('放弃尚未保存的内容？')) fn()
  }
  function createSkill() {
    start('创建技能')
    const task=field('想重复使用哪项工作？','例如，每周合并各部门的销售表，核对金额后生成周报。', '',3000,4)
    task.required=false
    const options=create('details')
    const command=field('命令名（选填）','由 Agent 自动命名，例如 my-weekly','',58)
    command.required=false
    command.pattern='my-[a-z0-9]+(-[a-z0-9]+)*'
    options.append(create('summary','自定义命令名'),command.parentElement)
    const continueChat=()=>{
      if(command.value&&!command.checkValidity()){
        options.open=true
        notice.textContent='命令名以 my- 开头，后接小写字母、数字或单个连字符。'
        command.focus()
        return
      }
      if(command.value&&data.some(item=>item.name===command.value)){
        options.open=true
        notice.textContent='此命令名已在使用，请换一个名称。'
        return
      }
      const subject=task.value.trim()||'本次对话中可复用的工作流程'
      const chosen=command.value?'，命令名用 '+command.value:''
      compose('请将以下工作整理为可跨会话使用的个人技能包'+chosen+'。用合成数据验证后告诉我如何复用。\n'+subject+'\n')
    }
    const actions=line(button('返回',()=>cancel(list)),button('手动编写',()=>cancel(()=>edit())),
      button('导入',()=>cancel(importFile)),button('带入对话',continueChat,'wt-solid'))
    actions.classList.add('wt-actions')
    main.append(options,create('small','带入对话后可以继续编辑，发送后由 Agent 制作。也可以直接在对话中提出需求。'),actions)
    task.focus()
  }
  function edit(item) {
    start(item?'编辑个人技能':'新建个人技能')
    const name=field('技能名称','例如 客户周报',item?.title)
    const command=field('命令名','my-weekly',item?.name??'my-'+crypto.randomUUID().slice(0,8),58)
    command.readOnly=!!item
    if(!item) main.append(create('small','以 my- 开头，可使用小写字母、数字和连字符。保存后仅自己可见。'))
    const description=field('适用场景','例如 汇总本周跟进记录时使用',item?.description,300,2)
    const content=field('技能内容','写下工作步骤、业务规则和期望交付的文件。',item?.content,12000,7)
    main.append(line(button('取消',()=>cancel(()=>item?detail(item):list())),button('保存',()=>{
      for(const input of [name,command,description,content]) if(!input.reportValidity()) return
      change({action:'save',revision:item?.revision??0,name:command.value.trim(),title:name.value,
        description:description.value,content:content.value},'已保存到个人技能。')
    },'wt-solid')))
    name.focus()
  }
  function importFile() {
    start('导入个人技能')
    const file=create('input')
    file.type='file'
    file.accept='.md,.zip,.skill,text/markdown,application/zip'
    file.setAttribute('aria-label','选择 SKILL.md')
    const directory=create('input')
    directory.type='file'
    directory.webkitdirectory=true
    directory.hidden=true
    directory.setAttribute('aria-label','选择技能包文件夹')
    main.append(create('p','选择 SKILL.md、ZIP、.skill 或包含 SKILL.md 的文件夹。完整技能包可带脚本、模板和参考资料，展开后最多 8 MiB、256 个文件。'),
      line(file,button('选择文件夹',()=>directory.click())),directory)
    const preview=async payload=>{
      const pack=await packages('preview',payload)
      start('导入技能包')
      main.append(create('b','/'+pack.name+' · '+pack.title),create('p',pack.description),create('pre',pack.content),
        create('small',[pack.invocation.userInvocable?'可手动调用':'不显示在技能库和 / 菜单',
          pack.invocation.modelInvocable?'允许 Agent 自动调用':'禁止 Agent 自动调用'].join(' · ')),
        packageFiles(pack),create('p','仅导入可信来源。导入不会运行脚本，后续 Agent 可以在你的个人容器内使用这些文件。'),
        line(button('取消',importFile),button('确认导入技能包',()=>act(async()=>{
          await packages('install',{...payload,digest:pack.digest})
          tab='personal'
          query=''
          for(let attempt=0;attempt<8;attempt++) {
            data=await catalog()
            if(!pack.invocation.userInvocable || data.some(item=>item.source==='package'&&item.name===pack.name)) break
            await new Promise(resolve=>setTimeout(resolve,350))
          }
          list()
          notice.textContent=pack.invocation.userInvocable ?
            (data.some(item=>item.source==='package'&&item.name===pack.name)?'已保存个人技能包 /'+pack.name+'。':'技能包已写入个人目录，等待 DSH 发现。请稍后刷新技能库。') :
            '已保存 '+pack.name+'。按该包设置，未列入手动调用菜单。'
        }),'wt-solid')))
    }
    directory.onchange=()=>act(async()=>{
      const entries=[...directory.files]
      directory.value=''
      if(!entries.length) return
      if(entries.length>256 || entries.reduce((sum,f)=>sum+f.size,0)>8*1024*1024) throw Error('技能包过大，请核对文件。')
      const files=[]
      for(const entry of entries) files.push({path:entry.webkitRelativePath.split('/').slice(1).join('/'),data:await encoded(entry)})
      await preview({files})
    })
    const input=field('文件内容','---\nname: my-weekly\ntitle: 客户周报\ndescription: 每周汇总客户反馈\n---\n编写步骤…','',49152,11)
    file.onchange=()=>act(async()=>{
      const entry=file.files[0]
      if(!entry) return
      if(/\.(zip|skill)$/i.test(entry.name)) {
        if(entry.size>9*1024*1024) throw Error('压缩文件过大，请核对文件。')
        await preview({zip:await encoded(entry)})
        return
      }
      if(!/\.md$/i.test(entry.name)||entry.size>49152) throw Error('请选择 48 KiB 以内的 Markdown 文件。')
      try {input.value=new TextDecoder('utf-8',{fatal:true}).decode(await entry.arrayBuffer())}
      catch {throw Error('请使用 UTF-8 编码。')}
      dirty=true
    })
    main.append(create('small','name 须以 my- 开头。支持 title、description 和 Markdown 正文。不会安装脚本或授予权限。'),
      line(button('取消',()=>cancel(list)),button('确认导入',()=>{
        if(input.reportValidity()) change({action:'save',markdown:input.value},'已导入个人技能。')
      },'wt-solid')))
  }
  const refresh=()=>act(async()=>{
    data=await catalog()
    list()
  })
  main.append(button('重新加载',refresh))
  void refresh()
}
