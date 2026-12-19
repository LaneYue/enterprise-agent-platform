'use strict'

function renderMaintenance(root,data,signal) {
  const panel=create('section',null,'maintenance')
  const phase={queued:'等待执行',checking:'核对工作区',pausing:'等待调度器暂停',paused:'复查任务与归档',
    stopping:'暂停员工入口',copying:'加密备份中',verifying:'校验中',restoring:'还原中',
    repair:'等待恢复入口',success:'完成',deferred:'已延后',failed:'失败'}
  const reasons={archive:'文件尚未归档或归档异常',transfer:'文件传输或模型请求尚未结束',
    due:'有即将执行或待补发的定时任务',changing:'工作区正在切换',busy:'仍有工作区在处理任务',
    awake:'正在等待所有工作区按正常策略休眠',background:'检测到后台进程',changed:'有新的工作区活动',
    unknown:'无法确认所有工作区均已空闲，请检查状态和 Docker 服务',scheduler:'调度器暂不可用',
    interrupted:'维护意外中断，请检查结果后重试',gateway:'网关尚未就绪，请检查本机 Docker 服务',
    incompatible:'当前网关无法确认入口已暂停，请核对网关与调度器版本后再试',
    connections:'员工连接尚未全部断开，请稍后重试',
    stream_timeout:'数据流长时间无进展，已中止。请检查可用空间、数据库及 Docker 服务',
    scheduler_lost:'调度器未恢复，请重新启动原部署并核对工作区状态',
    workspace_failed:'原工作区唤醒失败，请在运行资源中核对并重试',
    workspace_timeout:'仍有工作区未就绪，请检查调度器、资源和排队情况',
    copy_failed:'备份未完成，请检查存档空间和个人卷',verify_failed:'校验失败，请保留原始资料并选择其他备份',
    restore_failed:'未完成恢复，请核对备份及目标环境。原部署未被替换'}
  const formatter=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hour12:false})
  const when=at=>at?formatter.format(new Date(at)):'—'
  const box=()=>create('div',null,'maintenance-list')
  const line=(...children)=>{
    const row=create('div',null,'maintenance-line')
    row.append(...children)
    return row
  }
  const block=(title,desc)=>{
    const node=create('div')
    node.append(create('b',title))
    if(desc) node.append(create('small',desc))
    return node
  }
  const control=(label,action,primary=false)=>{
    const node=button(label,action)
    node.className=primary?'primary':''
    return node
  }
  const submitJob=async body=>{
    await request('maintenance',body)
    return '已申请维护。可在系统设置查看进度。'
  }
  function plan(schedule) {
    dialog('计划备份','保存计划',async()=>{
      await request('maintenance',{action:'schedule',time:time.value,enabled:enabled.value==='yes',revision:schedule.revision})
      return enabled.value==='yes'?'每日备份已启用。':'计划备份已关闭。'
    })
    const enabled=select('自动备份',{yes:'每天一次',no:'关闭'},schedule.enabled?'yes':'no')
    const time=field('备份时间（北京时间）',schedule.daily_time,'time',{required:true,step:60})
    el('fields').append(paragraph('仅在调度器在线且全部个人工作区已休眠或尚未创建时执行。遇到占用、临近的定时任务或状态不明，将延后 5 分钟再检查。'),
      paragraph('如已关闭自动休眠，运行中的工作区会让计划一直延后，可在确认员工已保存工作后手动备份。'))
  }
  function backupNow() {
    dialog('立即备份','确认备份',async()=>{
      if(!confirm.checked) throw Error('请先确认员工已保存工作。')
      return submitJob({action:'backup',confirm:data.stack})
    })
    el('fields').append(paragraph('备份 '+data.stack+' 的数据库、文件记录和所有个人卷，并自动校验。会暂时关闭员工入口、断开页面，再恢复原入口并重新唤醒原在线工作区。'),
      paragraph('如果任务、归档或文件传输尚未结束，本次操作将延后，手动备份需稍后重新发起。'))
    const label=create('label',null,'check')
    const confirm=create('input')
    confirm.type='checkbox'
    confirm.required=true
    label.append(confirm,document.createTextNode('已确认员工保存编辑并可短暂中断访问'))
    el('fields').append(label)
  }
  function restoreTo(item) {
    dialog('恢复到新部署','校验并恢复',async()=>{
      return submitJob({action:'restore',id:item.id,target:target.value.trim(),port:port.valueAsNumber})
    })
    el('fields').append(paragraph('先校验 '+when(item.created)+' 的备份，再写入独立部署。原部署继续保留，恢复的副本不会自动启动。'))
    const target=field('新部署名','','text',{required:true,maxLength:21,pattern:'[a-z][a-z0-9\\-]{0,20}',placeholder:'例如 recovery-01'})
    const port=field('新的空闲端口','','number',{required:true,min:1024,max:65535,placeholder:'例如 3092'})
    el('fields').append(paragraph('保留账号、对话、文件、用户组和本地授权。原登录会话与一次性链接失效，模型和外部服务需重新配置。'))
    target.focus()
  }
  function render({schedule,runs,archives,managedImage,gatewayImage},page) {
    const active=runs.some(r=>!r.finished_at)
    const current=runs[0]
    const last=archives.items[0]
    const settings=box(),history=box(),log=box()
    const edit=control('计划备份',()=>plan(schedule))
    const start=control('立即备份',backupNow,true)
    start.disabled=edit.disabled=active
    const actions=create('div',null,'actions')
    actions.append(edit,start)
    const next=schedule.enabled?'每天 '+schedule.daily_time+' · 下次检查 '+when(schedule.next_at):'计划备份未开启'
    settings.append(line(block(data.stack+' · '+data.origin,'调度器'+(data.online?'在线':'离线')),actions),
      line(block('备份计划',next),create('small','北京时间')),
      line(block('镜像配置',gatewayImage+' · '+managedImage),create('small','新建工作区使用配置的镜像')),
      line(block('资源策略','最多运行 '+data.policy.max_running+' 个工作区 · 并行启动 '+data.policy.max_starting+' 个 · 每人存档 '+data.policy.archive_mib+' MiB'),
        create('small',data.policy.auto_sleep?'空闲休眠已开启':'自动休眠已关闭')))
    panel.replaceChildren(settings)
    if(current) {
      const info=line(block('最近操作',when(current.created_at)),runLabel(current))
      info.setAttribute('role','status')
      settings.append(info)
    }
    panel.append(create('h2','备份与恢复'))
    if(!last) history.append(line(paragraph(page?'此页暂无备份。':'尚无备份。首次完成备份后可在这里校验或恢复。')))
    for(const item of archives.items) {
      const writing=active&&current.action==='backup'&&current.archive_id===item.id
      const state=writing?(current.verified_at?'校验通过':phase[current.phase]):({invalid:'清单异常',unchecked:'待校验',failed:'校验失败',success:'校验通过'}[item.status]||'待核对')
      const name=block(when(item.created)+(item.homes==null?'':' · '+item.homes+' 个个人卷'),item.id)
      const tone=state==='校验通过'?'ready':!writing&&['invalid','failed'].includes(item.status)?'failed':'waiting'
      const status=create('div')
      status.append(create('span',state,'tag '+tone))
      if(item.checked) status.append(create('small','上次校验 '+when(item.checked)))
      const buttons=create('div',null,'actions')
      const verify=button('校验',()=>{
        dialog('校验备份','开始校验',()=>submitJob({action:'verify',id:item.id}))
        el('fields').append(paragraph('核对 '+when(item.created)+' 的加密备份和全部个人卷。校验期间员工可继续使用工作区。'))
      })
      const restore=actionButton('恢复到新部署',()=>restoreTo(item),'primary')
      verify.disabled=active||item.status==='invalid'
      restore.disabled=verify.disabled||item.status==='failed'
      buttons.append(verify,restore)
      history.append(line(name,status,buttons))
    }
    panel.append(history)
    if(archives.total>10||page) {
      const prev=button('上一页',()=>loadStatus(page-1)),next=button('下一页',()=>loadStatus(page+1))
      prev.disabled=page===0
      next.disabled=archives.total<=(page+1)*10
      panel.append(line(prev,create('small','第 '+(page+1)+' 页 · 共 '+archives.total+' 份'),next))
    }
    panel.append(create('small','请分开保管本机部署密钥与加密备份。上次校验仅代表当时的结果，恢复前会再次检查。'))
    if(runs.length) {
      for(const run of runs) {
        const row=line(block(when(run.created_at),run.archive_id||run.id),runLabel(run))
        if(run.action==='restore'&&run.phase==='success') {
          const instructions=create('details')
          instructions.append(create('summary','查看启动命令'),
            paragraph('在独立 PowerShell 窗口切换至项目目录，启动后重新登录并核对数据。'),
            create('code',"$env:WORKTHINK_STACK = '"+run.target+"'\n$env:WORKTHINK_PLATFORM_PORT = '"+run.port+
              "'\nnpm run platform -- up --no-build"))
          row.append(instructions)
        }
        log.append(row)
      }
      panel.append(create('h2','近期维护记录'),log)
    }
    // Pick up a newly due schedule without collapsing the recovery
    // instructions or replacing controls while an operator is using them.
    if(!signal.aborted) timer=setTimeout(function refresh(){
      if(signal.aborted) return
      if(document.hidden||el('modal').open||panel.querySelector('details[open]')) timer=setTimeout(refresh,3000)
      else void loadStatus(page)
    },active?2500:30000)
  }
  function runLabel(run) {
    const name={backup:run.actor==='system'?'计划备份':'手动备份',verify:'校验备份',restore:'恢复到 '+run.target}[run.action]
    let result=phase[run.phase]
    if(run.service_check==='pending') result='正在校验备份并核对服务'
    if(run.verified_at&&run.phase==='failed') result='校验通过，服务未恢复'
    const detail=reasons[run.reason]||(run.finished_at?'结束于 '+when(run.finished_at):'')
    const restored=run.service_check==='restored'?' · 原服务已恢复':''
    const label=block(name+' · '+result,detail+restored)
    if(['failed','repair'].includes(run.phase)) label.className='danger-text'
    return label
  }
  let timer,requestNumber=0
  async function loadStatus(page) {
    clearTimeout(timer)
    const seq=++requestNumber
    try {
      const result=await request('maintenance',{action:'status',page})
      if(!signal.aborted&&seq===requestNumber) render(result,page)
    } catch {
      if(!signal.aborted&&seq===requestNumber) panel.replaceChildren(paragraph('暂时无法读取维护记录。'),control('重试',()=>loadStatus(page)))
    }
  }
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
  panel.append(paragraph('正在核对平台设置与备份记录…'))
  root.append(panel)
  void loadStatus(0)
}
