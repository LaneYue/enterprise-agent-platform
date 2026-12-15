'use strict'

function bulkEmployees() {
  let preview,version=0
  dialog('批量导入员工','预览名单',async()=>{
    const stamp=version
    const result=await request('people',{action:'import',text:input.value,proof:preview?.proof})
    if(stamp!==version||!input.isConnected)return false
    if(result.links) {
      dialog('已生成 '+result.links.length+' 份邀请','完成',async()=>'已导入员工邀请。')
      const fields=el('fields')
      fields.append(paragraph('启用链接在 24 小时内有效，仅交给对应员工。关闭后不能再次查看，可在员工列表单独重新邀请。'))
      for(const entry of result.links) {
        const address=field(entry.login+(entry.department?' · '+entry.department:''),entry.url,'text',{readOnly:true})
        address.addEventListener('click',()=>address.select())
      }
      el('cancel').textContent='关闭'
      return false
    }
    preview=result.count?result:null
    rows.replaceChildren(create('b','可邀请 '+result.count+' 人，跳过 '+(result.rows.length-result.count)+' 行'))
    for(const r of result.rows) {
      const line=create('div',null,'inspect-line')
      line.append(create('span','第 '+r.line+' 行 · '+(r.login||'无账号')),create('span',r.error||r.department||'未设置部门',r.error?'danger-text':null))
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
  input.placeholder='员工账号,部门\nsales-01,销售部\nsales-02,销售部'
  input.required=true
  input.maxLength=64000
  label.append(input)
  const rows=create('div',null,'batch-preview')
  fields.append(label,paragraph('直接粘贴两列表格，或读取 UTF-8 CSV / TSV，最多 500 行。部门选填，新部门将自动创建。已存在或已邀请的账号会跳过。'),rows)
  input.oninput=()=>{
    version++
    preview=null
    rows.replaceChildren()
    el('problem').textContent=''
    el('apply').textContent='预览名单'
  }
  file.onchange=async()=>{
    input.value=''
    input.oninput()
    const stamp=version
    const source=file.files[0]
    if(!source)return
    try {
      if(source.size>192000)throw Error()
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
      if(stamp===version)input.value=text
    }catch{
      if(stamp===version&&input.isConnected)el('problem').textContent='请选择 192 KB 以内的 UTF-8 CSV 或 TSV 文件。'
    }
  }
}

function resetEmployee(row) {
  dialog('重置密码 · '+row.login,'确认重置',async()=>{
    if(first.value!==second.value)throw Error('两次填写的密码不一致。')
    await request('people',{action:'password',login:row.login,password:first.value})
    return '已重置密码，员工需重新登录。'
  },true)
  const attrs={required:true,minLength:12,maxLength:256,autoComplete:'new-password'}
  const first=field('新密码','','password',attrs)
  const second=field('再次输入密码','','password',attrs)
  el('fields').append(paragraph('使用 12 至 256 个字符。重置后原密码和原登录会话立即失效。个人文件、对话及工作区保留。请单独通知本人。'))
  first.focus()
}

function editDepartments() {
  const names=[...data.departments]
  let preview
  dialog('部门管理','预览影响',async()=>{
    const previous=source.value?names[Number(source.value)-1]:null
    const next=remove.checked?'':name.value.trim()
    if(!remove.checked&&!next)throw Error('请填写部门名称。')
    const result=await request('people',{action:'department',previous,name:next,proof:preview?.proof})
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
