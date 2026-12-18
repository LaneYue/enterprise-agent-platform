'use strict'

function bulkEmployees() {
  let preview,version=0,readVersion=0
  const choices=[]
  dialog('批量导入员工','预览名单',async()=>{
    const stamp=version
    const selected=choices.filter(choice=>choice.checked)
    const groupIds=selected.map(choice=>choice.value)
    let result
    try{result=await request('people',{action:'import',text:input.value,groupIds,proof:preview?.proof})}
    catch(error){if(input.isConnected)clear();throw error}
    if(stamp!==version||!input.isConnected)return false
    if(result.links) {
      dialog('已生成 '+result.links.length+' 份邀请','完成',async()=>'已导入员工邀请。')
      const fields=el('fields')
      fields.append(paragraph('启用链接在 24 小时内有效，仅交给对应员工。关闭后不能再次查看，可在员工列表单独重新邀请。'))
      const bar=create('div',null,'copy-bar')
      const barStatus=create('span','共 '+result.links.length+' 份启用链接')
      barStatus.setAttribute('role','status')
      const copyAll=create('button','全部复制','copy-btn')
      copyAll.type='button'
      let allTimer=0
      copyAll.onclick=async()=>{
        clearTimeout(allTimer)
        const lines=result.links.map(e=>[e.login,e.department,...e.groups].filter(Boolean).join(' · ')+'\t'+e.url).join('\n')
        try {
          await navigator.clipboard.writeText(lines)
          el('problem').textContent=''
          copyAll.textContent='已复制全部'
          copyAll.classList.add('copied')
          barStatus.textContent='已复制全部 '+result.links.length+' 份启用链接'
          allTimer=setTimeout(()=>{
            if(!copyAll.isConnected)return
            copyAll.textContent='全部复制'
            copyAll.classList.remove('copied')
            barStatus.textContent='共 '+result.links.length+' 份启用链接'
          },2000)
        } catch {
          copyAll.textContent='全部复制'
          copyAll.classList.remove('copied')
          el('problem').textContent='复制失败，请逐条选中输入框后按 Ctrl+C 复制。'
        }
      }
      bar.append(barStatus,copyAll)
      fields.append(bar)
      for(const entry of result.links) {
        const labelText=[entry.login,entry.department,...entry.groups].filter(Boolean).join(' · ')
        const row=create('div',null,'copy-row')
        const fieldLabel=create('label',labelText)
        const address=create('input')
        Object.assign(address,{type:'text',value:entry.url,readOnly:true})
        address.addEventListener('click',()=>address.select())
        fieldLabel.append(address)
        const copyOne=create('button','复制','copy-btn')
        copyOne.type='button'
        copyOne.setAttribute('aria-label','复制 '+entry.login+' 的启用链接')
        let oneTimer=0
        copyOne.onclick=async()=>{
          clearTimeout(oneTimer)
          try {
            await navigator.clipboard.writeText(entry.url)
            el('problem').textContent=''
            copyOne.textContent='已复制'
            copyOne.classList.add('copied')
            oneTimer=setTimeout(()=>{
              if(!copyOne.isConnected)return
              copyOne.textContent='复制'
              copyOne.classList.remove('copied')
            },1800)
          } catch {
            copyOne.textContent='复制'
            copyOne.classList.remove('copied')
            address.focus();address.select()
            el('problem').textContent='请按 Ctrl+C 复制选中的链接。'
          }
        }
        row.append(fieldLabel,copyOne)
        fields.append(row)
      }
      el('cancel').textContent='关闭'
      return false
    }
    preview=result.count?result:null
    selected.forEach((choice,index)=>{choice.nextSibling.textContent=result.presets[index]})
    rows.replaceChildren(create('b','可邀请 '+result.count+' 人，跳过 '+(result.rows.length-result.count)+' 行'))
    if(result.grants.length) {
      const details=create('details')
      const types={model:'模型',skill:'技能',data:'数据表',mcp:'MCP 工具'}
      details.append(create('summary','核对授权来源（'+result.grants.length+' 条）'),
        paragraph('员工启用后使用当时有效的授权。预设仅加入用户组，后续调岗、退组和撤权继续生效。'))
      for(const g of result.grants){
        const version=g.kind==='model'?g.resource.slice(g.resource.indexOf('/')+1):'第 '+g.revision+' 版'
        details.append(paragraph([g.source,types[g.kind],g.title,version,
          g.preferred_order?'该范围默认模型':'',g.enabled?'':'已停用'].filter(Boolean).join(' · ')))
      }
      rows.append(details)
    }
    for(const r of result.rows) {
      const line=create('div',null,'inspect-line')
      const assignments=[r.department||'未设置部门']
      if(r.groups.length)assignments.push('用户组 · '+r.groups.join('、'))
      line.append(create('span','第 '+r.line+' 行 · '+(r.login||'无账号')),create('span',r.error||assignments.join(' / '),r.error?'danger-text':null))
      rows.append(line)
    }
    if(preview)el('apply').textContent='确认邀请 '+result.count+' 人'
    rows.scrollIntoView({block:'nearest'})
    return false
  })
  const file=field('从文件读取','','file',{accept:'.csv,.tsv,.txt'})
  const fields=el('fields')
  const label=create('label','员工账号和部门')
  const input=create('textarea')
  input.placeholder='员工账号,部门\nsales-01@example.test,销售部\nsales-02,销售部'
  input.required=true
  input.maxLength=64000
  label.append(input)
  const rows=create('div',null,'batch-preview')
  fields.append(label,paragraph('粘贴表格或导入 UTF-8 CSV / TSV，最多 500 行。部门选填，新部门自动创建。已有账号或有效邀请将跳过。'),
    paragraph('按行指定已有用户组时，请使用表头「账号,部门,用户组」。多组用分号分隔，例如「项目组;报表组」。'))
  if(data.userGroups.length) {
    const options=create('div',null,'model-options')
    for(const {name,id} of data.userGroups){
      const label=create('label',null,'check'),choice=create('input')
      choice.type='checkbox'
      choice.value=id
      choice.onchange=clear
      choices.push(choice)
      label.append(choice,document.createTextNode(name))
      options.append(label)
    }
    fields.append(create('b','本批次预设用户组（选填）'),paragraph('勾选的组对本批次所有有效账号生效，和每行指定的组一起加入。'),options)
  }
  fields.append(rows)
  function clear(){
    version++
    preview=null
    rows.replaceChildren()
    el('problem').textContent=''
    el('apply').textContent='预览名单'
  }
  // Group changes invalidate the permission preview, not a pending CSV read.
  // A later file or a manual edit must still win over a slow earlier read.
  input.oninput=()=>{
    readVersion++
    file.value=''
    clear()
  }
  file.onchange=async()=>{
    const source=file.files[0]
    if(!source)return
    const stamp=++readVersion
    input.value=''
    clear()
    try {
      if(source.size>192000)throw Error()
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
      if(text.length>input.maxLength)throw Error()
      if(stamp===readVersion&&input.isConnected)input.value=text
    }catch{
      if(stamp===readVersion&&input.isConnected){
        file.value=''
        el('problem').textContent='请选择 192 KB、64000 个字符以内的 UTF-8 CSV 或 TSV 文件。'
      }
    }
  }
}

function resetEmployee(row) {
  dialog('重置密码 · '+row.login,'确认重置',async()=>{
    if(first.value!==second.value)throw Error('两次填写的密码不一致。')
    await request('people',{action:'password',login:row.login,password:first.value})
    return '已重置密码，员工需重新登录。'
  },true)
  const attrs={required:true,minLength:8,maxLength:512,autoComplete:'new-password'}
  const first=field('新密码','','password',attrs)
  const second=field('再次输入密码','','password',attrs)
  el('fields').append(paragraph('使用 8 至 256 个字符。重置后原密码和原登录会话立即失效。个人文件、对话及工作区保留。请单独通知本人。'))
  first.focus()
}

function editDepartments() {
  const names=[...data.departments]
  let preview
  dialog('部门管理','预览影响',async()=>{
    const previous=source.value?names[Number(source.value)-1]:null
    const next=remove.checked?'':name.value.trim()
    if(!remove.checked&&!next)throw Error('请填写部门名称。')
    let result
    try {result=await request('people',{action:'department',previous,name:next,proof:preview?.proof})}
    catch(error){if(source.isConnected)clear();throw error}
    if(result.ok)return '部门信息已更新。'
    if(!source.isConnected)return false
    preview=result
    summary.textContent=(previous?(remove.checked?'删除部门后，原部门授权撤销，员工保留其他来源的权限。':'部门成员与按部门分配的权限将一起改名。'):'将创建新部门。')+
      '涉及 '+result.members.length+' 个账号或邀请、'+result.permissions+' 条部门授权。'+result.members.join('、')
    el('apply').classList.toggle('danger',remove.checked)
    el('apply').textContent=remove.checked?'确认删除':'确认保存'
    return false
  })
  const source=select('选择部门',{'':'新建部门',...Object.fromEntries(names.map((n,i)=>[String(i+1),n]))},'')
  // Numeric option keys sort before the new-department entry.
  const name=field('部门名称','','text',{maxLength:48,required:true})
  const label=create('label',null,'check'),remove=create('input')
  remove.type='checkbox'
  label.append(remove,document.createTextNode('删除此部门，保留员工账号'))
  const summary=paragraph('')
  el('fields').append(label,summary)
  const clear=()=>{
    preview=null
    summary.textContent=''
    el('apply').textContent='预览影响'
    el('apply').classList.remove('danger')
  }
  source.onchange=()=>{
    remove.checked=name.disabled=false
    label.hidden=!source.value
    name.value=source.value?names[Number(source.value)-1]:''
    clear()
  }
  source.onchange()
  remove.onchange=()=>{name.disabled=remove.checked;clear()}
  name.oninput=clear
}
