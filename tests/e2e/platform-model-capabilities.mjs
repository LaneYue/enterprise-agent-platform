// Real DSH in an isolated personal container; the upstream speaks OpenAI SSE
// on loopback. Inspect actual image blocks, not just the assistant's wording.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { token } from '../../apps/platform/src/shared.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { manageProvider, providerList } from '../../apps/scheduler/src/providers.mjs'
import { word, slides } from '../office/fixtures.mjs'
import { employee } from './employee.mjs'
import { withLab, until } from './platform-lab.mjs'

const out='output/playwright/model-capabilities'
await mkdir(out,{recursive:true})
const name='版式助手', other='文字助手'
const shot=(page,label)=>page.screenshot({path:out+'/'+label+'.png',animations:'disabled'})
const button=(p,label)=>p.getByRole('button',{name:label,exact:true}).first()
const tool=(id,name,params)=>({tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(params)}}]})
const content=text=>({content:text})

function send(res,model,delta,sequence){
  res.writeHead(200,{'content-type':'text/event-stream'})
  const emit=(choices,usage)=>res.write('data: '+JSON.stringify({
    id:'chatcmpl-check-'+sequence,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model,choices,usage,
  })+'\n\n')
  emit([{index:0,delta:{role:'assistant'},finish_reason:null}])
  emit([{index:0,delta,finish_reason:null}])
  emit([{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}])
  emit([],{prompt_tokens:22,completion_tokens:12,total_tokens:34})
  res.end('data: [DONE]\n\n')
}

async function service() {
  const key=token(), secret=token(), requests=[], images=new Map()
  let failure
  const server=createServer(async (req,res)=>{
    try {
      const bytes=[]
      for await(const chunk of req)bytes.push(chunk)
      const body=JSON.parse(Buffer.concat(bytes))
      assert(req.headers.authorization==='Bearer '+key && req.headers['x-office-tenant']===secret)
      assert.equal(req.url,'/v1/chat/completions')
      assert(body.max_completion_tokens>0 && body.max_completion_tokens<=4096)
      assert.equal(body.max_tokens,undefined)
      if(!body.stream) return res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'OK'}}]}))
      const {messages,tools=[],model}=body
      const last=JSON.stringify(messages.at(-1).content)
      const summary=last.includes('CONTEXT CHECKPOINT COMPACTION')
      const full=JSON.stringify(messages)
      const delegated=full.includes('VERIFY-CHILD-27')&&!full.includes('委派复核')
      const dialog=tools.some(t=>t.function.name==='bash')
      const row={model,summary,delegated,dialog,temperature:body.temperature,topP:body.top_p,
        effort:body.reasoning_effort,frequency:body.frequency_penalty,hasCheckpoint:full.includes('CHECKPOINT-2742')}
      requests.push(row)
      const answer=delta=>send(res,model,delta,requests.length)
      if(summary)return answer(content('CHECKPOINT-2742 合成复核标记为 2742。'))
      if(delegated)return answer(content('子任务核对完成。'))
      if(!dialog)return answer(content('合成复核'))
      if(row.hasCheckpoint)return answer(content('已沿用摘要标记 2742。'))
      if(last.includes('委派复核'))return answer(tool('delegate','subagent',{
        name:'check',description:'委派合成复核',prompt:'VERIFY-CHILD-27',
      }))
      if(full.includes('委派复核'))return answer(content('已委派复核。'))
      if(full.includes('生成参数复核'))return answer(content('参数复核完成。'))
      const parts=messages.flatMap(m=>Array.isArray(m.content)?m.content:[])
      for(const part of parts)if(part.type==='image_url'&&!images.has(part.image_url.url)){
        const data=Buffer.from(part.image_url.url.split(',')[1],'base64')
        const {width,height}=await sharp(data).metadata()
        assert(width>=60&&height>=60)
        images.set(part.image_url.url,{width,height})
      }
      const paths=Array.from(new Set(full.match(/\/home\/workthink\/[a-zA-Z0-9_./-]+\.(?:docx|pptx|pdf)/g)??[]))
      if(!paths.length)return answer(content('已收到示例图片。'))
      const called=messages.flatMap(m=>m.tool_calls??[]).map(t=>t.function.name)
      if(!called.includes('skill'))return answer(tool('office','skill',{name:'office'}))
      const n=called.filter(t=>t==='document_render').length
      if(n<paths.length && n<3){
        assert(tools.some(t=>t.function.name==='document_render'))
        return answer(tool('render-'+n,'document_render',{input:paths[n],pages:[1]}))
      }
      row.rendered=n
      return answer(content('版式复核完成。'))
    } catch(error){failure=error;res.writeHead(400).end()}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const model={id:'vision',name,contextWindow:65536,maxTokens:4096,input:['text','image'],
    reasoningEfforts:{off:null,low:'low',medium:'medium',high:'high'},
    sampling:{temperature:0,top_p:0.85,frequency_penalty:0}}
  const item={label:'合成服务',protocol:'openai-completions',defaultModel:'vision',
    endpoint:'http://127.0.0.1:'+server.address().port+'/v1',
    config:{retryPolicy:{mode:'normal',maxRetries:0}},
    models:[model,{id:'plain',name:other,contextWindow:65536,maxTokens:4096,reasoningEfforts:false,
      sampling:{temperature:0.6}}]}
  return {item, key, secret, server, requests, images, check(){if(failure)throw failure}}
}

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const mock=await service()
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  let page
  try{
    const user=await employee(browser,lab,'capabilities')
    const before=await row(user.name)
    const save=body=>manageProvider(cfg,pool,{...mock.item,action:'save',...body})
    const {id}=await save({key:mock.key,headers:{'x-office-tenant':mock.secret}})
    const {binding}= (await providerList(pool))[0]
    const models=mock.item.models.map(m=>binding+'/'+m.id)
    await configureModel(cfg,pool,user.name,'managed',{models,preferred:models[0]})
    page=await user.open()
    const draft=page.locator('[data-composer-input]:visible')
    const trigger=page.getByRole('button',{name:/选择模型，当前/}).first()
    const menu=page.locator('[data-model-menu]:visible')
    const selected=label=>trigger.filter({hasText:label}).waitFor({timeout:12000})
    const input=async text=>{await draft.click();await page.keyboard.insertText(text)}
    const submit=async()=>button(page,'发送消息').click()
    const expect=async text=>{
      await page.getByText(text,{exact:true}).first().waitFor({timeout:30000})
      await delay(600)
      mock.check()
    }
    async function pick(kind,label){
      await trigger.click()
      const row=menu.getByRole('menuitem').filter({hasText:kind}).first()
      if(await row.isVisible())await row.click()
      await menu.getByRole('menuitemradio').filter({hasText:label}).first().click()
      await selected(label)
      if(await menu.isVisible())await draft.click()
    }
    await selected('Medium')
    const png=await sharp({create:{width:80,height:64,channels:3,background:'#143688'}}).png().toBuffer()
    await draft.drop({files:{name:'sample.png',mimeType:'image/png',buffer:png}})
    await input('核对示例图。')
    for(const width of [1440,390])for(const colorScheme of ['light','dark']){
      await page.setViewportSize({width,height:width===390?844:900})
      await page.emulateMedia({colorScheme})
      await trigger.click()
      await menu.getByRole('menuitem').filter({hasText:'推理等级'}).first().click()
      assert.deepEqual(await menu.getByRole('menuitemradio').allInnerTexts(),['Off','Low','Medium','High'])
      await shot(page,'efforts-'+width+'-'+colorScheme)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await menu.getByRole('menuitemradio').filter({hasText:colorScheme==='light'?'Low':'High'}).click()
      if(await menu.isVisible())await draft.click()
      await pick('模型',other)
      assert((await draft.innerText()).includes('核对示例图'))
      if(width===390&&colorScheme==='dark'){
        const before=mock.requests.length
        await submit()
        await page.getByText(/当前模型不支持图片/).first().waitFor()
        assert.equal(mock.requests.length,before)
      }
      await pick('模型',name)
    }
    await page.setViewportSize({width:1440,height:900})
    await page.emulateMedia({colorScheme:'light'})
    await pick('推理等级','High')
    await submit()
    await expect('已收到示例图片。')
    assert.equal(mock.images.size,1)
    const first=mock.requests.find(r=>r.dialog)
    assert.deepEqual([first.effort,first.temperature,first.topP,first.frequency],['high',0,0.85,0])
    console.log('Efforts, responsive themes, retained text and image, actual upstream sampling passed')

    const pdfPage=await browser.newPage()
    await pdfPage.setContent('<h1>Sample 27</h1>')
    const pdf=await pdfPage.pdf({format:'A4'})
    await pdfPage.close()
    for(const [ext,buffer] of [['pdf',pdf],['docx',word()],['pptx',slides()]]){
      const mimeType=ext==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.'+
        (ext==='docx'?'wordprocessingml.document':'presentationml.presentation')
      await draft.drop({files:{name:'sample.'+ext,mimeType,buffer:Buffer.from(buffer)}})
      await page.locator('div[title="sample.'+ext+'"]').first().waitFor()
    }
    await input('请逐一渲染三个样张的第一页。')
    await submit()
    await expect('版式复核完成。')
    assert(mock.requests.some(r=>r.rendered===3))
    assert.equal(mock.images.size,4)
    assert([...mock.images.values()].slice(1).every(pic=>pic.width>300&&pic.height>300))
    await shot(page,'rendered')
    console.log('Real PDF, DOCX and PPTX document_render reached the same authorized provider as images')

    await input('委派复核')
    await submit()
    await until(()=>mock.requests.some(r=>r.delegated),'Missing delegated call',18000)
    await expect('已委派复核。')
    await delay(1200)
    await draft.click()
    await page.keyboard.type('/compact',{delay:50})
    await delay(450)
    await page.keyboard.press('Enter')
    await delay(500)
    if((await draft.innerText()).includes('/compact'))await page.keyboard.press('Enter')
    await page.getByText(/已压缩 \d+ 条历史记录|Compacted \d+ history items/).first().waitFor({timeout:18000})
    const summary=mock.requests.find(r=>r.summary)
    assert(summary && summary.temperature===undefined && summary.topP===undefined)
    await input('沿用摘要继续核对。')
    await submit()
    await expect('已沿用摘要标记 2742。')
    assert(mock.requests.some(r=>r.dialog && r.hasCheckpoint))
    await shot(page,'compact')
    console.log('Subagent, native /compact and new turn using actual checkpoint passed')

    // Remove the effort selected in this very session, not the model.
    const [vision,plain]=mock.item.models
    const reduced={...vision,reasoningEfforts:{off:null,low:'low'}}
    const edited=await save({id,revision:1,models:[reduced,plain]})
    assert.equal(edited.renewGrants,false)
    await input('核对已变更的推理等级。')
    await trigger.click()
    await menu.getByRole('menuitem').filter({hasText:'推理等级'}).click()
    await until(async()=>await menu.getByRole('menuitemradio').count()===2,'Stale reasoning levels',12000)
    assert.deepEqual(await menu.getByRole('menuitemradio').allInnerTexts(),['Off','Low'])
    await menu.getByRole('menuitemradio').filter({hasText:'Low'}).click()
    await selected('Low')
    await submit()
    await page.getByText('已沿用摘要标记 2742。',{exact:true}).nth(1).waitFor()
    assert.equal(mock.requests.findLast(r=>r.dialog).effort,'low')
    console.log('Removed effort was reselected in the original conversation')

    await button(page,'新建会话').click()
    await page.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
    await draft.click()
    await page.keyboard.type('/model',{delay:70})
    await page.getByText('选择本会话使用的模型',{exact:false}).first().click()
    await page.getByText(other,{exact:true}).first().click()
    await selected(other)
    await input('生成参数复核')
    await submit()
    await expect('参数复核完成。')
    assert(mock.requests.some(r=>r.dialog&&r.model==='plain'&&r.temperature===0.6&&r.topP===undefined))
    const change=await save({id,revision:2,models:[reduced,{...plain,sampling:{}}]})
    assert.equal(change.renewGrants,false)
    await input('再次生成参数复核')
    await submit()
    await page.getByText('参数复核完成。',{exact:true}).nth(1).waitFor()
    const last=mock.requests.findLast(r=>r.dialog)
    assert.equal(last.temperature,undefined)
    assert.equal(last.model,'plain')
    assert.equal((await row(user.name)).generation,before.generation)
    assert(mock.requests.filter(r=>!r.dialog).every(r=>r.temperature===undefined))
    console.log('Native /model, per-model defaults, clearing live values, title isolation passed')
  }catch(error){
    if(page){
      await shot(page,'failure').catch(()=>{})
      const visible=await page.locator('body').innerText().catch(()=>'')
      console.log('Synthetic UI',visible.slice(-390).replace(/wt[-_][\w-]+/g,'[route]'))
      console.log('Request counts',mock.requests.length,'image count',mock.images.size,
        'render count',mock.requests.findLast(r=>r.rendered)?.rendered)
    }
    mock.check()
    throw error
  }finally{
    await browser.close()
    mock.server.closeAllConnections()
    mock.server.close()
  }
})
