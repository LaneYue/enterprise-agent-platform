'use strict'

const reportOutcomes={success:'成功',denied:'已拒绝',pending:'预留中',incomplete:'待核对',limited:'已拦截',
  error:'调用失败',deferred:'已延后',failed:'失败',queued:'排队中'}
function localDay(value=new Date()) {
  return new Date(value.getTime()+28800000).toISOString().slice(0,10)
}
const reportFilters={}
function reportPage(usage) {
  return async (root,overview,signal)=>{
    const type=usage?'usage':'audit'
    const current=reportFilters[type]??{from:usage?localDay().slice(0,8)+'01':'',to:usage?localDay():'',page:1}
    let submitted,sequence=0,edited=false,exporting=false
    const toolbar=create('div',null,'feature-toolbar')
    const back=button('返回预算与授权',()=>navigate('models'))
    if(usage)toolbar.append(back)
    const download=button('导出 CSV',async()=>{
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
      finally {exporting=false;download.disabled=edited||!submitted}
    })
    download.disabled=true
    toolbar.append(create('small','按北京时间筛选，导出包含全部匹配记录'),download)
    const filters=create('form',null,'report-filters')
    const field=(name,kind,choices={})=>{
      const label=create('label',name)
      const e=create(kind==='select'?'select':'input')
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
    const reset=button('重置',()=>{
      from.value=to.value=login.value=option.value=''
      if(model)model.value=''
      void read(1)
    })
    filters.append(search,reset)
    from.value=current.from??''
    to.value=current.to??''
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
    root.append(toolbar,filters,alert,summary,content,pager)
    const columns=usage?['时间','员工','供应商 / 模型','用量','估算 / 预留','结果']:['时间','操作','操作者','关联员工','对象及版本','来源','结果']
    const label=(name,id)=>name+' · '+(id==='builtin'?'内置':id.slice(0,8))
    const rowFor=r=>{
      const time=new Date(r.time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
      const formatted=stack(time.slice(0,time.indexOf(' ')),time.slice(time.indexOf(' ')+1))
      if(!usage)return cells([formatted,eventNames[r.kind]??r.kind,
        r.employeeAction?'员工 · '+r.actor:r.actor==='admin'?'管理员':r.actor==='system'?'系统':r.actor,r.login,
        r.resource,r.source,reportOutcomes[r.outcome]??r.outcome])
      const charges=stack(amount(r.estimate/100000000),Number(r.reserved)?
        (r.outcome==='incomplete'?'待核对 ':'在途 ')+amount(r.reserved/100000000):'')
      const price=r.pricing
      const detail=button('计价依据',()=>{
        dialog('本次调用的计价依据','关闭',async()=>{el('modal').close();return null})
        el('fields').append(paragraph(r.provider+' · '+r.model+' · '+r.protocol),
          paragraph('普通输入 '+fmt(r.input)+'，缓存命中 '+fmt(r.cached)+'，输出 '+fmt(r.output)+' Token。'),
          paragraph(price?'每百万 Token 单价为普通输入 '+amount(price.inputFen/100)+'、缓存命中 '+amount(price.cachedFen/100)+'、输出 '+amount(price.outputFen/100)+'。':'历史记录只保留当时金额。'),
          paragraph(r.outcome==='incomplete'?'用量不完整，本月保留 '+amount(r.reserved/100000000)+' 待核对，请按请求编号核对供应商账单。':
            '估算 '+amount(r.estimate/100000000)+'，预留 '+amount(r.reserved/100000000)+'。'),
          paragraph('供应商编号 '+r.providerId),paragraph('请求编号 '+r.id))
        el('cancel').hidden=true
      })
      const result=stack(reportOutcomes[r.outcome]??r.outcome)
      result.className='charge-result'
      result.append(detail)
      return cells([formatted,r.login,stack(label(r.provider,r.providerId),r.model),stack(fmt(r.input+r.cached+r.output)+' Token','缓存 '+fmt(r.cached)),charges,result])
    }
    async function read(page,first=false) {
      const n=++sequence
      edited=false
      submitted=null
      const body={type,page,from:from.value,to:to.value,login:login.value,
        ...(usage?{model:model.value.trim(),provider:first?current.provider:option.value}:{kind:first?current.kind:option.value})}
      alert.textContent=''
      search.disabled=download.disabled=true
      try {
        const result=await request('report',body)
        if(signal.aborted||n!==sequence)return
        reportFilters[type]=submitted=body
        const totals=result.summary
        for(const value of result.accounts)includeAccount(value)
        option.replaceChildren(new Option('全部',''))
        for(const item of result.options)option.add(usage?new Option(label(item.name,item.id),item.id):new Option(eventNames[item.kind]??item.kind,item.kind))
        const selected=(usage?body.provider:body.kind)??''
        if(selected&&![...option.options].some(o=>o.value===selected))option.add(new Option(selected,selected))
        option.value=selected
        summary.textContent=usage?'共 '+fmt(totals.count)+' 条，拦截 '+fmt(totals.limited)+' 次 · '+fmt(totals.tokens)+' Token · 估算 '+
          amount(totals.estimate/100000000)+' · 在途预留 '+amount((totals.reserved-totals.unresolved)/100000000)+
          ' · 待核对 '+amount(totals.unresolved/100000000)+'（'+fmt(totals.incomplete)+' 条）':'共 '+fmt(totals.count)+' 条记录'
        const frame=create('div',null,'table-wrap ledger-table')
        const table=create('table'),head=create('thead'),rows=create('tbody')
        head.append(cells(columns,true))
        for (const r of result.rows) {
          const row=rowFor(r)
          for(const cell of row.cells)cell.dataset.label=columns[cell.cellIndex]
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
      finally {if(n===sequence)search.disabled=false}
    }
    filters.onsubmit=e=>{ e.preventDefault();void read(1) }
    filters.oninput=()=>{
      sequence++
      edited=download.disabled=true
      search.disabled=false
      alert.textContent='筛选条件已变更，请点击查询。'
      for(const b of pager.querySelectorAll('button'))b.disabled=true
    }
    await read(current.page??1,true)
  }
}
