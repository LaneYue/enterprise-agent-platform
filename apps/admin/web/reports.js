'use strict'

const reportOutcomes={success:'成功',denied:'已拒绝',pending:'请求中',incomplete:'用量缺失',limited:'已拦截',
  error:'调用失败',deferred:'已延后',failed:'失败',queued:'排队中'}
function outcomeTone(code) {
  if(code==='success') return 'ready'
  if(['pending','queued','deferred','incomplete'].includes(code)) return 'waiting'
  if(['denied','limited','error','failed'].includes(code)) return 'failed'
  return ''
}
function localDay(value=new Date()) {
  return new Date(value.getTime()+28800000).toISOString().slice(0,10)
}
const reportFilters={}
function reportPage(usage) {
  return async (root,overview,signal)=>{
    const type=usage?'usage':'audit'
    const current=reportFilters[type]??{from:usage?localDay().slice(0,8)+'01':'',to:usage?localDay():'',page:1}
    let submitted,sequence=0,edited=false,exporting=false,hydrated=false,hasRows=false
    const toolbar=create('div',null,'feature-toolbar')
    const back=create('button','返回模型用量')
    back.type='button'
    back.onclick=()=>navigate('models')
    if(usage)toolbar.append(back)
    const download=create('button','导出 CSV')
    download.type='button'
    download.onclick=async()=>{
      const snapshot=submitted,stamp=sequence
      if(!snapshot||edited)return
      exporting=download.disabled=true
      try {
        const blob=await request('report',{...snapshot,export:true})
        if(signal.aborted||sequence!==stamp||submitted!==snapshot)return
        const a=create('a')
        a.href=URL.createObjectURL(blob)
        a.download='workthink-'+type+'-'+localDay()+'.csv'
        a.click()
        setTimeout(()=>URL.revokeObjectURL(a.href),1000)
      } catch(e){if(!signal.aborted&&sequence===stamp)message(e.message)}
      finally {
        exporting=false
        download.disabled=edited||!submitted||!hasRows
      }
    }
    download.disabled=true
    toolbar.append(create('small','按北京时间筛选，导出包含全部匹配记录'),download)
    const presets=create('div',null,'date-presets')
    presets.append(create('span','快捷范围'))
    const presetDefs=[
      ['今天',()=>{const d=localDay();return [d,d]}],
      ['近 7 天',()=>{const now=Date.now();return [localDay(new Date(now-6*86400000)),localDay(new Date(now))]}],
      ['本月',()=>{const d=localDay();return [d.slice(0,8)+'01',d]}],
      ['全部时间',()=>['','']],
    ]
    const presetButtons=[]
    const syncPresets=()=>{
      for(const {btn,range} of presetButtons) {
        const [f,t]=range()
        btn.setAttribute('aria-pressed',String(from.value===f&&to.value===t))
      }
    }
    for(const [labelText,range] of presetDefs) {
      const btn=create('button',labelText,'preset-btn')
      btn.type='button'
      btn.onclick=()=>{
        const [f,t]=range()
        from.value=f
        to.value=t
        syncPresets()
        void read(1,!hydrated)
      }
      presetButtons.push({btn,range})
      presets.append(btn)
    }
    const filters=create('form',null,'report-filters')
    const field=(name,kind,choices={})=>{
      const label=create('label',name)
      const e=kind==='select'?enhanceSelect(create('select')):create('input')
      if(kind==='select')for(const [v,name] of Object.entries(choices))e.add(new Option(name,v))
      else {e.type=kind;e.maxLength=128}
      label.append(e)
      filters.append(label)
      return e
    }
    const from=field('开始日期','date'),to=field('结束日期','date')
    const accounts={'':'全部员工'}
    const login=field('员工账号','select',accounts)
    for(const p of [...overview.employees,...overview.pending])login.add(new Option(p.login,p.login))
    const option=field(usage?'供应商':'操作类型','select',{'':'全部'})
    const model=usage?field('模型标识','text'):null
    if(model) {model.placeholder='完整模型 ID';model.value=current.model??''}
    const search=create('button','查询','primary')
    const reset=create('button','重置')
    reset.type='button'
    reset.onclick=()=>{
      from.value=to.value=login.value=option.value=''
      if(model)model.value=''
      syncPresets()
      void read(1)
    }
    filters.append(search,reset)
    from.value=current.from??''
    to.value=current.to??''
    syncPresets()
    const includeAccount=value=>{
      if(value&&![...login.options].some(o=>o.value===value))login.add(new Option(value+'（历史）',value))
    }
    includeAccount(current.login)
    login.value=current.login??''
    const summary=create('div',null,'ledger-summary')
    const content=create('div')
    const pager=create('div',null,'foot')
    const alert=create('p',null,'danger-text')
    alert.setAttribute('role','alert')
    root.append(toolbar,presets,filters,alert,summary,content,pager)
    const columns=usage?['时间','员工','供应商 / 模型',num('普通输入'),num('缓存命中'),num('输出'),num('总 Token'),'结果']:['时间','操作','操作者','关联员工','对象及版本','来源','结果']
    const label=(name,id)=>name+' · '+(id==='builtin'?'内置':id.slice(0,8))
    const rowFor=r=>{
      const time=new Date(r.time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
      const formatted=stack(time.slice(0,time.indexOf(' ')),time.slice(time.indexOf(' ')+1))
      const outcomeLabel=reportOutcomes[r.outcome]??r.outcome
      const tone=outcomeTone(r.outcome)
      const badge=outcomeLabel?create('span',outcomeLabel,tone?'tag '+tone:'tag'):null
      if(!usage)return cells([formatted,eventNames[r.kind]??r.kind,
        r.employeeAction?'员工 · '+r.actor:r.actor==='admin'?'管理员':r.actor==='system'?'系统':r.actor,r.login,
        r.resource,r.source,badge])
      const count=value=>num(r.outcome==='success'?fmt(value):'—')
      const detail=button('详情',()=>{
        dialog('请求详情','关闭',async()=>{el('modal').close();return null})
        const grid=create('div',null,'detail-grid')
        const cell=(title,val,wide=false)=>{
          const box=create('div',null,'detail-item'+(wide?' wide':''))
          box.append(create('small',title),create('b',val))
          grid.append(box)
        }
        cell('供应商与模型',r.provider+' · '+r.model+' · '+r.protocol,true)
        cell('Token 用量',r.outcome==='success'?'普通输入 '+fmt(r.input)+' + 缓存命中 '+fmt(r.cached)+' + 输出 '+fmt(r.output)+' = '+fmt(r.tokens)+' Token':
          r.outcome==='incomplete'?'服务未返回完整用量，未计入 Token 总数。':outcomeLabel??'—',true)
        cell('HTTP 状态',String(r.status??'—'))
        cell('请求结果',outcomeLabel??'—')
        cell('供应商编号',r.providerId,true)
        cell('请求编号',r.id,true)
        el('fields').append(grid)
        el('cancel').hidden=true
      })
      const result=create('div',null,'usage-result')
      result.append(badge??create('span','—'),detail)
      return cells([formatted,r.login,stack(label(r.provider,r.providerId),r.model),count(r.input),count(r.cached),count(r.output),count(r.tokens),result])
    }
    async function read(page,first=false) {
      const n=++sequence
      edited=false
      submitted=null
      hasRows=false
      const body={type,page,from:from.value,to:to.value,login:login.value,
        ...(usage?{model:model.value.trim(),provider:first?current.provider:option.value}:{kind:first?current.kind:option.value})}
      alert.textContent=''
      search.disabled=download.disabled=true
      for(const {btn} of presetButtons)btn.disabled=true
      for(const b of pager.querySelectorAll('button'))b.disabled=true
      try {
        const result=await request('report',body)
        if(signal.aborted||n!==sequence)return
        hydrated=true
        hasRows=!!result.rows.length
        reportFilters[type]=submitted=body
        const totals=result.summary
        for(const value of result.accounts)includeAccount(value)
        setOptions(option,new Option('全部',''))
        for(const item of result.options)option.add(usage?new Option(label(item.name,item.id),item.id):new Option(eventNames[item.kind]??item.kind,item.kind))
        const selected=(usage?body.provider:body.kind)??''
        if(selected&&![...option.options].some(o=>o.value===selected))option.add(new Option(selected,selected))
        option.value=selected
        summary.textContent=usage?fmt(totals.tokens)+' Token · 普通输入 '+fmt(totals.input)+' · 缓存命中 '+
          fmt(totals.cached)+' · 输出 '+fmt(totals.output)+' · 共 '+fmt(totals.count)+' 条'+
          (totals.incomplete?' · 用量缺失 '+fmt(totals.incomplete)+' 条':'')+
          (totals.pending?' · 请求中 '+fmt(totals.pending)+' 条':'')+
          (totals.limited?' · 已拦截 '+fmt(totals.limited)+' 条':''):'共 '+fmt(totals.count)+' 条记录'
        const frame=create('div',null,'table-wrap ledger-table')
        const table=create('table'),head=create('thead'),rows=create('tbody')
        head.append(cells(columns,true))
        for (const r of result.rows) {
          const row=rowFor(r)
          for(const cell of row.cells)cell.dataset.label=head.rows[0].cells[cell.cellIndex].textContent
          rows.append(row)
        }
        table.append(head,rows)
        frame.append(table)
        content.replaceChildren(result.rows.length?frame:create('p','没有匹配的记录。','feature-empty'))
        const pages=Math.max(1,Math.ceil(totals.count/result.pageSize))
        const prev=button('上一页',()=>read(page-1)),next=button('下一页',()=>read(page+1))
        prev.disabled=page<=1
        next.disabled=page>=pages
        pager.replaceChildren(prev,create('small','第 '+page+' / '+pages+' 页'),next)
        download.disabled=exporting||!result.rows.length
      } catch(e){if(!signal.aborted&&n===sequence)alert.textContent=e.message}
      finally {
        if(n===sequence) {
          search.disabled=false
          for(const {btn} of presetButtons)btn.disabled=false
        }
      }
    }
    filters.onsubmit=e=>{ e.preventDefault();void read(1) }
    filters.oninput=()=>{
      sequence++
      edited=download.disabled=true
      search.disabled=false
      for(const {btn} of presetButtons)btn.disabled=false
      syncPresets()
      alert.textContent='筛选条件已变更，请点击查询。'
      for(const b of pager.querySelectorAll('button'))b.disabled=true
    }
    await read(current.page??1,true)
  }
}
