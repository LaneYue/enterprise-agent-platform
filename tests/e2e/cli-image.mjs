// Passed on stdin to an offline worker with only the DingTalk index on tmpfs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { attachCli, cliConfig } from './plugins/apps/cli.js'

const app={kind:'official',id:'dingtalk'}
const root='/opt/workthink/cli/dingtalk'
const guides=root+'/guides'
const entry=await readFile('node_modules/@deepseek-ai/dsh-dingtalk/skills/dingtalk/SKILL.md')
const digest=createHash('sha256').update(entry).update('\0').update(guides).digest('hex').slice(0,16)
const index=root+'/cache/dingtalk/image/skill-'+digest+'/dingtalk'
const check=()=>assert.rejects(cliConfig(app),/unsupported/)
await check()
await mkdir(index,{recursive:true})
await writeFile(index+'/SKILL.md',entry)
await check()
await symlink(root,index+'/guides')
await check()
await unlink(index+'/guides')
await symlink(guides,index+'/guides')
await cliConfig(app)
await writeFile(index+'/SKILL.md','incorrect')
await check()

const ctx=new Context()
try {
  const wecom={kind:'official',id:'wecom'}
  let registrations=0
  ctx.provide('cliAccounts',{register(){registrations++}})
  // PENDING awaiting upstreamSkills, then ACTIVE without an account registration.
  await assert.rejects(attachCli(ctx,wecom),/activation/)
  ctx.provide('upstreamSkills',{register(){}})
  assert.equal(registrations,0)
  await assert.rejects(attachCli(ctx,wecom),/activation/)
  assert.equal(registrations,1)
} finally {await ctx.fiber.dispose()}
console.log('Missing or corrupt DingTalk index, pending plugin and missing account rejected')
