import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { invite } from '../../apps/scheduler/src/cli.mjs'
import { until } from './platform-lab.mjs'
import { post } from './platform-access.mjs'

export async function employee(browser,lab,name,{start=true}={}) {
  const {cfg,pool,row}=lab
  const context=await browser.newContext({locale:'zh-CN',baseURL:cfg.origin,viewport:{width:1440,height:900}})
  const invitation=await invite(pool,name)
  const password=randomBytes(24).toString('hex')
  const result=await post(context,cfg.origin,'/platform/activate',{invitation,password})
  assert.equal(result.status(),200)
  const wake=async()=>{
    const response=await post(context,cfg.origin,'/platform/workspace/ensure')
    assert([200,202].includes(response.status()))
    return until(async()=>{
      const state=await row(name)
      if (state.state==='failed') throw new Error('Start failed '+state.failure)
      return state.state==='ready' && state
    },'Workspace unavailable',240000)
  }
  const open=async()=>{
    const page=await context.newPage()
    page.setDefaultTimeout(20000)
    await page.goto('/')
    await page.locator('[data-workthink-name]').first().waitFor({timeout:60000})
    for(const title of ['预览版说明','开始使用']) {
      const button=page.getByRole('dialog',{name:title}).getByRole('button',{name:title==='开始使用'?'关闭':'继续',exact:true})
      if(await button.waitFor({timeout:1500}).then(()=>true,()=>false)) await button.click()
    }
    return page
  }
  if(start) await wake()
  return {context,open,wake,name,password}
}

// Open HOME directly, or create and select a named folder below it.
export async function addWorkspace(page,name) {
  const button=label=>page.getByRole('button',{name:label,exact:true})
  await button('添加工作区').click()
  const dialog=page.getByRole('dialog',{name:'选择工作区目录'})
  if(name) {
    await button('新建文件夹').click()
    await page.getByRole('textbox',{name:'文件夹名称'}).fill(name)
    await button('创建').click()
    await dialog.getByRole('button',{name,exact:true}).first().waitFor()
  }
  await dialog.getByRole('button',{name:'打开',exact:true}).click()
  await button('选择工作区').filter({hasText:name??'workthink'}).waitFor()
}

export async function sendSheet(page,buffer,prompt) {
  const draft=page.locator('[data-composer-input]:visible')
  await draft.drop({files:{name:'数据.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer}})
  await page.locator('div[title="数据.xlsx"]').first().waitFor()
  await draft.click()
  await page.keyboard.insertText(prompt)
  await page.getByRole('button',{name:'发送消息',exact:true}).click()
}
