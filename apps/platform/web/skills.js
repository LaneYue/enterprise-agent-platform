// Loaded on demand in an authenticated employee workbench. Text from an
// imported file, another employee or the model is always rendered as text.
const create=(tag,text,cls)=>{
  const element=document.createElement(tag)
  if (text!=null) element.textContent=text
  if (cls) element.className=cls
  return element
}
const sources={company:'内置',team:'团队共享',personal:'我的技能',dataset:'企业数据'}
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

export function openLibrary(insert) {
  if (document.querySelector('dialog[data-workthink-skills]')) return
  if (!document.querySelector('link[data-workthink-skills]')) {
    const link=create('link')
    link.rel='stylesheet'
    link.href='/platform/skills.css'
    link.dataset.workthinkSkills=''
    document.head.append(link)
  }
  const dialog=create('dialog')
  dialog.dataset.workthinkSkills=''
  dialog.setAttribute('aria-label','技能库')
  const title=create('h2','技能库'),main=create('div',null,'wt-main'),notice=create('div',null,'wt-notice')
  notice.setAttribute('role','status')
  const controller=new AbortController()
  let data=[],tab='all',query='',busy=false,dirty=false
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
    const url='/platform/skills'+(history?'?history='+encodeURIComponent(history):'')
    const res=await fetch(url,{method:body?'POST':'GET',cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),
      headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined})
    const result=await res.json()
    if(!res.ok) throw Error(result.error||'暂时无法访问技能库，请稍后重试。')
    return result
  }
  async function catalog() {
    const {skills,sources}=await request()
    const tables=sources.map(source=>({
      name:source.name,title:source.title,source:'dataset',enabled:true,revision:source.revision,
      category:'只读 · 第 '+source.revision+' 版 · '+source.count+' 行',description:source.description,
      content:'可用字段\n'+source.fields.join('、')+'\n\n使用后，Agent 会在当前工作区生成 Excel 副本，原表保持不变。',
      prefix:'请使用企业数据表「'+source.title+'」（'+source.name+' 第 '+source.revision+' 版），',
      prompt:'核对明细并生成分析工作簿。',
    }))
    return [...skills,...tables]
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
    const {name}=await request(payload)
    dirty=false
    data=await catalog()
    const item=data.find(x=>x.name===name)
    if(item) detail(item)
    else list()
    notice.textContent=message
  })
  const label=item=>item.title+(['team','personal'].includes(item.source)?' · '+sources[item.source]+' /'+item.name:'')
  const current=(item,run)=>act(async()=>{
    data=await catalog()
    const fresh=data.find(entry=>entry.source===item.source && entry.name===item.name)
    if(!fresh || fresh.enabled!==item.enabled || fresh.revision!==item.revision || fresh.publication!==item.publication) {
      if(tab==='dataset' && !data.some(entry=>entry.source==='dataset')) tab='all'
      list()
      notice.textContent='可用范围或版本已变更，列表已刷新。请重新选择，原草稿已保留。'
      return
    }
    run(fresh)
  })
  const use=item=>{
    const action=button('使用',()=>current(item,fresh=>{
      insert(fresh.source==='dataset'?{...fresh,name:'wt-analysis'}:fresh)
      dialog.close()
    }),'wt-use')
    action.disabled=!item.enabled
    action.setAttribute('aria-label','使用 '+label(item))
    action.title='插入到对话框，发送前可继续编辑'
    return action
  }
  function list() {
    start('技能库')
    const search=create('input')
    search.type='search'
    search.placeholder='搜索技能、命令或用途'
    search.setAttribute('aria-label','搜索技能')
    search.value=query
    search.dataset.focus=''
    const tabs=line(),rows=create('ul')
    const display=()=>{
      rows.replaceChildren()
      const options=data.filter(item=>(tab==='all'||item.source===tab) &&
        [item.title,item.name,item.category,item.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
      for (const item of options) {
        const li=create('li')
        const open=button('',()=>current(item,detail),'wt-summary')
        open.setAttribute('aria-label','查看 '+label(item))
        open.append(line(create('b',item.title),create('small',state(item))),
          create('span',item.description))
        li.append(open,use(item))
        rows.append(li)
      }
      if(!options.length) rows.append(create('li',query?'没有匹配的技能。':tab==='personal'?
        '可新建个人技能，也可导入已有的 SKILL.md。':'暂无共享技能。','wt-empty'))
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
    main.append(line(search,button('导入',()=>importFile()),button('新建',()=>edit(),'wt-solid')),tabs,rows)
    display()
  }
  function detail(item) {
    start(item.title)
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
    file.accept='.md,text/markdown'
    file.setAttribute('aria-label','选择 SKILL.md')
    main.append(create('p','选择 UTF-8 编码的单个 SKILL.md，最大 48 KiB。请先检查内容，移除密钥和个人数据。'),file)
    const input=field('文件内容','---\nname: my-weekly\ntitle: 客户周报\ndescription: 每周汇总客户反馈\n---\n编写步骤…','',49152,11)
    file.onchange=()=>act(async()=>{
      const entry=file.files[0]
      if(!entry) return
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
