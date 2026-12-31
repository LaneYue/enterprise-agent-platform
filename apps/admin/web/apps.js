'use strict'
async function renderApps(root,overview,signal) {
  const api=body=>request('apps',body)
  const {apps,deliveries,official}=await api({action:'list'})
  if(signal.aborted)return
  const choices=official.filter(item=>!apps.some(app=>app.id===item.id))
  const cliIds=new Set(official.filter(o=>o.cli).map(o=>o.id))
  const errors={conflict:'与已有配置冲突，保留个人设置',integrity:'应用包校验失败，将重新下载',
    activation:'启动未完成，请检查并发布修复版',unsupported:'请升级员工镜像',network:'暂时无法同步，将自动重试',
    install:'试装失败，请检查可用空间和依赖',package:'请检查应用包'}
  const states={synced:'已同步',pending:'待同步',failed:'同步失败'}
  const screen=create('section',null,'org')
  root.append(screen)

  function edit(kind,current,versions=[]) {
    const custom=kind==='custom'
    let proof,reading=false,archive,sourceRevision,images={},importFailed=false
    dialog(current?'更新应用 · '+current.manifest.title:custom?'添加自定义应用':'添加官方应用','测试配置',async()=>{
      if(reading)throw Error('正在读取应用包，请稍后再试。')
      if(importFailed)throw Error('本次导入未成功，请重新选择应用包，或取消后重新打开。')
      const app={kind,id:id.value.trim()}
      if(!cliIds.has(app.id))app.skill=skill.value
      if(custom) {
        const ui={...images,description:description.value.trim()}
        for(const [name,control] of Object.entries(copy))if(control.value.trim())ui[name]=control.value.trim()
        Object.assign(app,{title:title.value.trim(),endpoint:endpoint.value.trim(),ui,
          clientId:clientId.value.trim(),scope:scope.value.trim()})
      }
      const input={id:app.id,app,publication:current?.publication,archive,sourceRevision}
      if(proof) {
        const result=await api({...input,action:'publish',proof})
        return '已发布第 '+result.revision+' 版。'+(current?'原有分发范围保留。':'请在「用户组与授权」中下发。')
      }
      const test=await api({...input,action:'test'})
      if(!preview.isConnected)return false
      proof=test.proof
      preview.replaceChildren(create('b','离线试装通过 · '+(app.title??official.find(o=>o.id===app.id)?.title??app.id)+' · 第 '+test.revision+' 版'),
        paragraph('员工可使用应用在本人授权范围内提供的全部功能，可能包括写入、删除和对外发送。'),
        paragraph(test.count?'更新将同步给 '+test.count+' 名员工。':'发布后可在「用户组与授权」中选择下发范围。'))
      if(test.identityChanged)preview.append(paragraph('服务地址、客户端或授权范围有变化，员工需本人重新连接。'))
      if(current&&!current.enabled)preview.append(paragraph('发布后仍保持停用。'))
      preview.hidden=false
      el('apply').textContent='确认发布'
      preview.scrollIntoView({block:'nearest'})
      return false
    })
    const fields=el('fields')
    const upload=custom&&field('导入应用包（可选）','','file',{accept:'.tgz,.tar.gz'})
    const history=versions.length>1?select('从历史版本载入配置',Object.fromEntries(versions.map(v=>
      [v.revision,'第 '+v.revision+' 版 · '+date(v.publishedAt)])),String(current.revision)):null
    const id=custom||current?field('应用标识',current?.id??'','text',{required:true,readOnly:!!current,
      maxLength:20,placeholder:'例如 company-oa'}):select('官方应用',Object.fromEntries(choices.map(o=>[o.id,o.title])),choices[0].id)
    const title=custom&&field('应用名称','','text',{maxLength:48,required:true,placeholder:'例如 内部审批'})
    const description=custom&&field('应用简介','','text',{maxLength:120,required:true,placeholder:'在对话中可完成的工作'})
    const endpoint=custom&&field('个人授权服务地址','','url',{maxLength:1024,required:true,placeholder:'https://example.org/mcp'})
    const copy={},art=create('small','导入新版应用包可设置图标和预览图。','mcp-note')
    if(custom) {
      const options=create('details',null,'app-options')
      options.append(create('summary','账号与连接文案（可选）'))
      for(const [name,label,maxLength,placeholder] of [
        ['accountTitle','账号标题',48,'个人账号'],['connectLabel','连接按钮',24,'连接'],
        ['connectHint','连接提示',160,'连接后即可在对话中使用'],
      ]) {
        copy[name]=field(label,'','text',{maxLength,placeholder})
        options.append(copy[name].parentElement)
      }
      fields.append(options,art)
    }
    const clientId=custom&&field('公开客户端 ID','','text',{maxLength:180,placeholder:'留空使用动态注册'})
    const scope=custom&&field('授权范围','','text',{maxLength:512,placeholder:'多个范围用空格分隔'})
    const advanced=create('details',null,'app-options')
    if(custom) {
      advanced.append(create('summary','OAuth 公共参数（可选）'),clientId.parentElement,scope.parentElement)
      fields.append(advanced)
    }
    const label=create('label','随应用下发的技能说明（可选）')
    const skill=create('textarea')
    skill.rows=4
    skill.placeholder='说明应用用途、查询步骤和交付要求。请勿填写个人信息或密钥。'
    label.append(skill)
    const preview=create('div',null,'app-preview')
    preview.setAttribute('role','status')
    const hint=paragraph('')
    fields.append(label,hint,
      paragraph('测试会在隔离的员工镜像中检查安装和配置，不访问员工账号或第三方数据。'),preview)
    function invalidate() {
      label.hidden=!custom&&cliIds.has(id.value)
      hint.textContent=custom?'使用支持个人 OAuth 的 Streamable HTTP 服务。仅填写公共配置。':
        label.hidden?'程序和技能随员工镜像升级。下发后员工自行登录，已有个人连接会保留。':'沿用 DSH 官方服务地址，员工自行登录。'
      proof=null
      preview.hidden=true
      el('apply').textContent='测试配置'
    }
    function fill(app,revision,file) {
      if(custom){
        importFailed=false
        sourceRevision=revision
        archive=file
        if(!file)upload.value=''
        const {icon,preview:picture}=app.ui??{}
        images={icon,preview:picture}
        art.textContent=[icon&&'应用图标',picture&&'详情预览图'].filter(Boolean).join(' · ')||
          '导入新版应用包可设置图标和预览图。'
        description.value=app.ui?.description??''
        for(const [name,control] of Object.entries(copy))control.value=app.ui?.[name]??''
        id.value=app.id
        title.value=app.title
        endpoint.value=app.endpoint
        clientId.value=app.clientId??''
        scope.value=app.scope??''
        advanced.open=!!(app.clientId||app.scope)
      }
      skill.value=app.skill
      invalidate()
    }
    if(current)fill(current.manifest,current.revision)
    if(history)history.onchange=()=>{
      const item=versions.find(v=>String(v.revision)===history.value)
      fill(item.manifest,item.revision)
    }
    if(upload)upload.onchange=async()=>{
      invalidate()
      const file=upload.files[0]
      if(!file)return
      const problem=el('problem')
      problem.textContent=''
      reading=true
      upload.disabled=true
      if(history)history.disabled=true
      try {
        if(file.size>1024*1024)throw Error('应用包不能超过 1 MiB。')
        const bytes=new Uint8Array(await file.arrayBuffer())
        let binary=''
        for(const byte of bytes)binary+=String.fromCharCode(byte)
        const encoded=btoa(binary)
        const {app}=await api({action:'inspect',archive:encoded})
        if(current&&app.id!==current.id)throw Error('请导入与当前应用标识一致的包。')
        if(upload.isConnected)fill(app,undefined,encoded)
      } catch(error) {
        if(upload.isConnected){importFailed=true;problem.textContent=error.message;upload.value=''}
      } finally {reading=false;upload.disabled=false;if(history)history.disabled=false}
    }
    for(const control of [id,title,description,...Object.values(copy),endpoint,clientId,scope,skill])if(control)control.oninput=invalidate
    invalidate()
  }

  function toggle(item) {
    const verb=item.enabled?'停用':'启用'
    dialog(verb+' · '+item.manifest.title,verb,async()=>{
      await api({id:item.id,publication:item.publication,action:item.enabled?'disable':'enable'})
      return '应用已'+verb+'。'
    },item.enabled)
    const stop=cliIds.has(item.id)?
      '同步后移除应用卡片和技能。保留个人配置和登录信息，正在执行的命令不受影响，镜像中的命令仍可运行。':
      '停用后，员工不能再通过下发的配置发起新调用。已开始的调用会继续并返回结果，写入或发送仍可能生效。分发范围、个人连接和历史文件会保留。'
    el('fields').append(paragraph(item.enabled?stop:'将按当前有效的分发范围重新同步，员工仍自行管理登录。'))
  }

  const bar=create('div',null,'org-line')
  const add=button('添加官方应用',()=>edit('official'))
  add.disabled=!choices.length
  add.className='primary'
  bar.append(create('h2','应用目录'),button('添加自定义应用',()=>edit('custom')),add)
  const note=create('small','「已同步」仅表示指定版本已在工作区生效。分发范围请前往「用户组与授权 → 下发资源」设置。','mcp-note')
  screen.append(bar)
  if(!apps.length) {
    screen.append(create('p','还没有发布应用。添加并测试应用后，再选择接收员工。','org-empty'),note)
    return
  }
  const wrap=create('div',null,'table-wrap mcp-table'),table=create('table')
  const labels=['应用','发布版本','分发结果','状态','操作']
  const header=table.createTHead().insertRow()
  for(const name of labels)header.append(create('th',name))
  const rows=table.createTBody()
  for(const item of apps) {
    const tr=rows.insertRow()
    const cell=(...nodes)=>{
      const td=tr.insertCell()
      td.dataset.label=labels[td.cellIndex]
      td.append(...nodes)
    }
    const targets=deliveries.filter(r=>r.id===item.id)
    const name=create('div')
    name.append(create('b',item.manifest.title),create('small',(item.manifest.kind==='custom'?'自定义':'官方')+' · '+item.id))
    cell(name)
    const version=create('div')
    version.append(create('span','第 '+item.revision+' 版'),create('small',cliIds.has(item.id)?
      '程序和技能随镜像升级':date(item.publishedAt)+' · 试装通过'))
    cell(version)
    const details=create('details'),list=create('ul',null,'mcp-tools')
    const failed=targets.filter(r=>r.status==='failed').length
    details.append(create('summary','已同步 '+targets.filter(r=>r.status==='synced').length+' / '+targets.length+
      (failed?' · '+failed+' 人失败':'')),list)
    for(const row of targets) {
      const person=create('li',row.login+' · '+states[row.status])
      const detail=cliIds.has(item.id)&&row.failure==='activation'?
        '预装应用启动未完成，将自动重试。若持续失败，请检查员工镜像和插件依赖。':
        errors[row.failure]??(row.syncedAt?date(row.syncedAt):'')
      if(detail)person.append(create('small',(row.applied?'第 '+row.applied+' 版 · ':'')+detail))
      list.append(person)
    }
    cell(targets.length?details:create('span',item.enabled?'尚未下发':'已暂停分发'))
    cell(create('span',item.enabled?'已启用':'已停用','tag '+(item.enabled?'ready':'')))
    const controls=create('div',null,'actions')
    if(!cliIds.has(item.id))controls.append(actionButton('更新',async()=>{
      try {
        const history=await api({action:'history',id:item.id})
        if(!signal.aborted)edit(item.manifest.kind,item,history.versions)
      } catch(error) {if(!signal.aborted)message(error.message)}
    },'primary'),actionSep())
    controls.append(actionButton(item.enabled?'停用':'启用',()=>toggle(item),item.enabled?'danger':'positive'))
    cell(controls)
  }
  wrap.append(table)
  screen.append(wrap,note)
}
