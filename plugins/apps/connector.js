import { accountKey, credentialKey, serverName } from './release.js'

const label=zh=>({zh,en:zh})
function personalCopy(title,ui) {
  return {
    title:label(ui.accountTitle??'个人账号'),connect:label(ui.connectLabel??'连接'),
    activation:{title:label('连接 '+title),body:label('请使用本人账号登录')},
    detail:{disconnected:label(ui.connectHint??'连接后即可在对话中使用'),waitingBrowser:label('请在授权页确认'),
      authorizing:label('正在连接'),connecting:label('正在连接'),connected:label('已连接本人账号'),
      rejected:label('请重新连接'),scope:label('权限不足')},
    signOut:{title:label('退出登录'),body:label('退出当前账号')},
    notice:{connected:label('应用已连接'),signedOut:label('已退出')},
  }
}

export const inject=['mcpManager','mcpAccounts','skills']

// Authentication, sign-out, refresh and the account widget stay native. Never
// send a personal grant to a replacement endpoint, even with the same app id.
export function connection(app) {
  return {transport:'streamable-http',url:app.endpoint,
    oauth:{credentialKey:credentialKey(app),clientId:app.clientId,scope:app.scope},toolLoading:'eager'}
}

export function apply(ctx,app) {
  const server=serverName(app)
  ctx.mcpManager.register(server,connection(app))
  ctx.effect(()=>ctx.mcpAccounts.register({server,copy:personalCopy(app.title,app.ui)}))
}

export function registerSkill(ctx,release,allowed) {
  const {app,revision}=release
  if(!app.skill)return
  const name='app-'+app.id,provider=accountKey(app)
  const summary={name,description:app.title+' · 使用本人账号操作',provider,source:'bundled',rank:10,
    locator:String(revision),invocation:{userInvocable:true,modelInvocable:true}}
  ctx.skills.registerProvider(()=>({
    name:provider,
    async list() {return {candidates:[summary],complete:true}},
    async get(item,{signal}={}) {
      if(item.name!==name||item.locator!==summary.locator||!await allowed(signal))return
      const {locator,rank,...info}=summary
      return {...info,content:app.skill}
    },
  }))
}
