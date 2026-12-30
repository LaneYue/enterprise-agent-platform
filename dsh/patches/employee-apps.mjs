// Browser presentation for the managed workspace host or HTTPS LAN path. RPC access is checked by the gateway.
const mode = String.raw`const employeeApps = /^w-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.localhost$/.test(globalThis.location?.hostname ?? '') || (globalThis.location?.protocol === 'https:' && /^\/w-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\/|$)/.test(globalThis.location?.pathname ?? ''));`
const cliApps = ['feishu', 'wecom', 'dingtalk', 'tencent-meeting']
const packages = [...cliApps, 'notion', 'tencent-docs', 'linear']
  .map(name => '@deepseek-ai/dsh-' + name)

// These anchors belong to the distributed DSH 0.3.0-rc.1 bundles. prepareBrand
// verifies their upstream hashes before applying the changes.
export function employeePluginManager(input, replaceOnce) {
  const edit = (before, after) => { input = replaceOnce(input, before, after) }
  const guard = anchor => edit(anchor, '!employeeApps && ' + anchor)
  const pageClass = 'PluginManagerPage_module_css_default.'
  const tag = (kind, name) => '(0,react_jsx_runtime.' + kind + ')(`div`,{className:' + pageClass + name + ','
  const tab = '`connectors`'

  // Keep the native overlay, slot-scoped children and account registrations
  // while replacing the global plugin panel with a connector-only route.
  edit('const PANEL_ID=`plugins`;', [
    mode,
    'const employeeConnectorNames = ' + JSON.stringify(packages) + ';',
    'const employeeAppsLabel = language => language === `zh` ? `应用` : `Apps`;',
    'const PANEL_ID = employeeApps ? `workthink.apps` : `plugins`;',
  ].join('\n'))
  edit('activePanelId!==`plugins`)', 'activePanelId!==PANEL_ID)')
  edit('order:0,label:()=>t(`panel`),locale:NS',
    'order:employeeApps?15:0,label:()=>employeeApps?employeeAppsLabel(ctx.locale.getSnapshot().active):t(`panel`),locale:NS')
  guard('installPluginReference(ctx,t);const controller=')
  // Inside a managed workspace the connector-only panel has no settings
  // pages. Let the employee Settings section host the native cards instead.
  const items = '"plugins.item":{kind:`list`,scope:`root`}'
  edit(items, '...(employeeApps ? {} : {' + items + '})')
  edit('openBundle:packageName=>{ctx.layout.selectPanel(PANEL_ID);instance.actions.setTab(`installed`);instance.actions.setView({kind:`package`,name:packageName})}',
    'openBundle:packageName=>{\n' +
    '  if (employeeApps && !employeeConnectorNames.includes(packageName)) return;\n' +
    '  ctx.layout.selectPanel(PANEL_ID);\n' +
    '  instance.actions.setTab(`installed`);\n' +
    '  instance.actions.setView({kind:`package`,name:packageName,...(employeeApps ? {returnTab:`connectors`} : {})});\n' +
    '}')

  // The original page reads bundles and plugins in parallel. Its app details
  // use only bundle metadata. Avoid the generic inventory and update queries.
  edit('this.ctx.remote.pluginManager.listBundles({}),this.ctx.remote.pluginManager.listPlugins()',
    'this.ctx.remote.pluginManager.listBundles(employeeApps ? {names:employeeConnectorNames} : {}),' +
    'employeeApps ? {ok:true,value:[]} : this.ctx.remote.pluginManager.listPlugins()')
  edit('if(!bundles.ok||!plugins.ok){const inventory=',
    'if(!bundles.ok||!plugins.ok){\n' +
    '  if (employeeApps) { this.patch({status:`error`}); continue; }\n' +
    '  const inventory=')
  guard('this.getSnapshot().status!==`error`)await this.checkAllVersions(')

  // The two native detail types still use their existing navigation. Derive
  // the managed list from the connector slot even before that slot has loaded.
  edit('const tab=tabs.some(item=>item.id===selectedTab)?selectedTab:INSTALLED_TAB;',
    'const generalTab=tabs.some(item=>item.id===selectedTab)?selectedTab:INSTALLED_TAB;')
  edit('if(tab!==selectedTab)setTab(tab)},[tab,selectedTab,setTab]',
    'if(!employeeApps&&generalTab!==selectedTab)setTab(generalTab)},[generalTab,selectedTab,setTab]')
  edit('const openPkg=view.kind===`package`||view.kind===`row`?listed.find(pkg=>pkg.name===view.name):void 0;', [
    'const bundleView = view.kind === `package` || view.kind === `row`;',
    'const connectorDetail = employeeApps && bundleView && view.returnTab === ' + tab,
    '  && employeeConnectorNames.includes(view.name);',
    'const openPkg = employeeApps ? (connectorDetail ? state.packages.find(pkg => pkg.name === view.name) : void 0)',
    '  : bundleView ? listed.find(pkg => pkg.name === view.name) : void 0;',
  ].join('\n'))
  edit('const onInstalled=tab===INSTALLED_TAB;', [
    'const tab = employeeApps ? (connectorDetail ? INSTALLED_TAB : ' + tab + ') : generalTab;',
    'const onInstalled=tab===INSTALLED_TAB;',
  ].join('\n'))
  edit('const showsMainList=showsCards&&!showsMoreList&&tabPage===void 0;const installedCards=onInstalled&&showsCards;',
    'const showsMainList=!connectorDetail&&showsCards&&!showsMoreList&&tabPage===void 0;' +
    'const installedCards=!employeeApps&&onInstalled&&showsCards;')
  edit('openPackage:name=>{setTab(INSTALLED_TAB);setView({kind:`package`,name,returnTab:tab})}',
    'openPackage:name=>{if(employeeApps)props.refresh();setTab(INSTALLED_TAB);setView({kind:`package`,name,returnTab:tab})}')
  edit('installedCards&&!loaded?(0,react_jsx_runtime.jsxs)',
    'connectorDetail && openPkg === void 0 ? (0,react_jsx_runtime.jsxs)(`div`,{className:' + pageClass + 'detail,children:[' +
    '(0,react_jsx_runtime.jsx)(DetailTop,{crumbLabel:t(`backToPackage`,{name:employeeAppsLabel(language)}),' +
    'crumbText:employeeAppsLabel(language),onBack:backToList}),' +
    'refreshing||!loaded?(0,react_jsx_runtime.jsx)(ListSkeleton,{label:t(`loading`)}):' +
    '(0,react_jsx_runtime.jsx)(FailureNotice,{message:language===`zh`?`无法读取应用详情`:`Could not load app details`,' +
    'retryLabel:t(`retry`),onRetry:props.refresh})]}) : null,' +
    'installedCards&&!loaded?(0,react_jsx_runtime.jsxs)')
  edit('const tabPanel=tabPage===void 0?', 'const tabPanel=!employeeApps&&tabPage===void 0?')
  edit('${tabs.length>0?` ${' + pageClass + 'pageBarWithTabs}',
    '${!employeeApps&&tabs.length>0?` ${' + pageClass + 'pageBarWithTabs}')
  edit('"data-plugin-header-part":`title`,children:t(`title`)',
    '"data-plugin-header-part":`title`,children:employeeApps?employeeAppsLabel(language):t(`title`)')
  guard(tag('jsxs', 'pageIntro'))
  guard(tag('jsxs', 'toolbar'))
  guard('tabs.length>0?' + tag('jsx', 'pageTabs'))
  edit('name:contributedTab.label}', 'name:employeeApps?employeeAppsLabel(language):contributedTab.label}')
  edit('crumbText:contributedTab.label,onBack:backToList',
    'crumbText:employeeApps?employeeAppsLabel(language):contributedTab.label,onBack:backToList')

  // Keep account configuration, bundle documentation and status. Generic
  // plugin updates, removal, component rows and source controls are absent.
  edit('crumbLabel:inMore?t(`backToPackage`,{name:t(`moreTitle`)}):t(`backToList`),crumbText:t(inMore?`moreTitle`:`crumbRoot`)',
    'crumbLabel:employeeApps?t(`backToPackage`,{name:appsLabel}):inMore?t(`backToPackage`,{name:t(`moreTitle`)}):t(`backToList`),' +
    'crumbText:employeeApps?appsLabel:t(inMore?`moreTitle`:`crumbRoot`)')
  edit('renderFactory,inMore,versions,detail,onBack', 'renderFactory,inMore,versions,detail,appsLabel,onBack')
  edit('inMore:backToMore,detail:', 'inMore:backToMore,appsLabel:employeeAppsLabel(language),detail:')
  edit('renderSlot(`plugins.detail.actions`,{subject}),updateAvailable(pkg)?',
    'renderSlot(`plugins.detail.actions`,{subject}),!employeeApps&&updateAvailable(pkg)?')
  edit('newer===void 0?null:(0,react_jsx_runtime.jsx)(UpdateVersionButton,{version:newer,t,busy,onUpdate:updateVersion}),pkg.installed||pkg.removable?',
    'employeeApps||newer===void 0?null:(0,react_jsx_runtime.jsx)(UpdateVersionButton,{version:newer,t,busy,onUpdate:updateVersion}),!employeeApps&&(pkg.installed||pkg.removable)?')
  const updateAvailable = 'updateAvailable(pkg)||newer!==void 0'
  const updateBadge = '?(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Tag,' +
    '{className:' + pageClass + 'statusTag,tone:`info`,children:t(`statusUpdateAvailable`)}):null,renderSlot(`plugins.detail.badge`,{subject})'
  edit(updateAvailable + updateBadge, '!employeeApps&&(' + updateAvailable + ')' + updateBadge)
  guard('(0,react_jsx_runtime.jsx)(`p`,{className:' + pageClass + 'detailName,children:(0,react_jsx_runtime.jsx)(`code`,{"data-plugin-name":true,children:pkg.name})})')
  edit('pkg.availability===`missing`||pkg.error!==void 0&&pkg.rows.length===0?null:',
    'employeeApps||pkg.availability===`missing`||pkg.error!==void 0&&pkg.rows.length===0?null:')
  guard('(0,react_jsx_runtime.jsx)(VersionSection,{pkg,check:versions,')
  guard('(0,react_jsx_runtime.jsx)(SourceSection,{pkg,t})')
  return input
}

// Inlined into the pinned connectors client. Use DSH's own row, details,
// navigation, keyboard handling and account slot. No package code runs here.
function distributedConnector(app,t) {
  const {id,title,revision,ui}=app
  const image=role=>ui[role] ? new URL('./api/workthink-apps/'+id+'/'+revision+'/'+role+'.png',document.baseURI).href : undefined
  return {
    connector:{id,packageName:'@workthink-app/'+id,icon:image('icon'),preview:image('preview'),managed:true},
    status:'managed',
    t:(key,args)=>key===id+'.title'?title:key===id+'.description'?ui.description:t(key,args),
  }
}

export function employeeConnectors(input, replaceOnce) {
  const edit = (before, after) => { input = replaceOnce(input, before, after) }
  edit('const zh={title:`连接器`,official:`官方连接器`,',
    mode + '\nconst zh={title:employeeApps?`应用`:`连接器`,official:employeeApps?`官方应用`:`官方连接器`,')
  edit('const imports=new ImportServersController(scope);',
    'if (employeeApps) return;\nconst imports=new ImportServersController(scope);')

  // Reuse the native remote form and submission flow in managed workspaces.
  edit('const[draft,setDraft]=(0,react.useState)(initial);',
    'const[draft,setDraft]=(0,react.useState)(()=>employeeApps&&initial.transport===`stdio`' +
    '?{...initial,transport:`streamable-http`,command:``,args:[],env:[],cwd:``}:initial);')
  edit('onChange:editName}),(0,react_jsx_runtime.jsxs)(`div`,{className:CustomServers_module_css_default.field,',
    'onChange:editName}),!employeeApps?(0,react_jsx_runtime.jsxs)(`div`,{className:CustomServers_module_css_default.field,')
  edit('onChange:setTransport})]}),draft.transport===`stdio`?',
    'onChange:setTransport})]}):null,!employeeApps&&draft.transport===`stdio`?')
  edit('onChange:onUrl}),(0,react_jsx_runtime.jsxs)',
    'onChange:onUrl}),employeeApps?(0,react_jsx_runtime.jsx)(`p`,{' +
    'className:CustomServers_module_css_default.empty,children:t(`form.employeeUrlHint`)}):null,(0,react_jsx_runtime.jsxs)')
  edit('"form.urlPlaceholder":`https://`,"form.auth":`认证`,',
    '"form.urlPlaceholder":`https://`,"form.employeeUrlHint":`公网服务使用 https://，内网服务可使用 http://。`,"form.auth":`认证`,')
  edit('"form.urlPlaceholder":`https://`,"form.auth":`Authentication`,',
    '"form.urlPlaceholder":`https://`,"form.employeeUrlHint":`Use https:// for public services. Internal services may use http://.`,"form.auth":`Authentication`,')

  // The image carries the fixed connector packages. Native installation
  // buttons select a bundled package in the employee profile.
  edit('const{t,install,openPackage,page,openPage,closePage,ensure,retry,setEnabled,version}=props;', [
    'const{t,openPackage,page,openPage,closePage,ensure,retry,setEnabled,version}=props;',
    'const install = employeeApps ? ({spec}) => {',
    '  const connector = CONNECTORS.find(item => spec === `${item.packageName}@${version}`);',
    '  if (connector) setEnabled(connector.packageName, true);',
    '} : props.install;',
  ].join('\n'))
  edit('function statusOf(bundle){if(bundle?.installed!==true)',
    'function statusOf(bundle){if(employeeApps&&bundle?.enabled&&bundle.availability!==`missing`)return`enabled`;if(bundle?.installed!==true)')
  edit('async setEnabled(packageName,enabled){this.patch({busy:',
    'async setEnabled(packageName,enabled){if(employeeApps&&this.store.getSnapshot().busy.includes(packageName))return;this.patch({busy:')
  edit('function ConnectorPage({connector,icon,status,version,language,t,install,openPackage})',
    'function ConnectorPage({connector,icon,status,version,language,t,install,openPackage,busy,failed})')
  edit('status:state.connectors[opened.packageName],version,language,t,install,openPackage',
    'status:state.connectors[opened.packageName],version,language,t,install,openPackage,' +
    'busy:employeeApps&&state.busy.includes(opened.packageName),failed:employeeApps&&state.failed===opened.packageName')
  const button = '"aria-label":t(`installTitle`,{name:title}),onClick:installConnector,children:t(`install`)'
  edit('version!==void 0?(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button,{variant:`outline`,size:`sm`,' + button + '}):null,status===`installed`',
    'version!==void 0?(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button,{variant:`outline`,size:`sm`,disabled:busy,' + button + '}):null,status===`installed`')
  edit('size:`sm`,' + button + '}):null]})]})}',
    'size:`sm`,disabled:employeeApps&&busy,' + button + '}):null]})]})}')
  const preview = '(0,react_jsx_runtime.jsx)(`img`,{className:ConnectorsTab_module_css_default.preview,'
  edit(preview, 'failed?(0,react_jsx_runtime.jsx)(`p`,{' +
    'className:ConnectorsTab_module_css_default.notice,role:`alert`,children:t(`switchFailed`,{name:title})}):null,' + preview)
  // Keep the official row and native account component. A distributed bundle
  // is not a personal installation and must not toggle the employee manifest.
  edit('function statusOf(bundle){if(employeeApps&&bundle?.enabled',
    'function statusOf(bundle){if(employeeApps&&bundle?.workthinkManaged)return "managed";if(employeeApps&&bundle?.enabled')
  edit('ConnectorsTab_module_css_default.end,children:[installed?',
    'ConnectorsTab_module_css_default.end,children:[status==="managed"?' +
    '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Tag,{children:"已下发"}):null,installed?')
  edit('icon:ICONS[opened.id],status:state.connectors[opened.packageName]',
    'icon:ICONS[opened.id],managedAccount:state.connectors[opened.packageName]==="managed"?' +
    'props.renderFactorySlot("connector.account",{account:' + JSON.stringify(cliApps) +
    '.includes(opened.id)?opened.packageName:"mcp:"+opened.id,presentation:"section"}):null,status:state.connectors[opened.packageName]')
  edit('function ConnectorPage({connector,icon,status,version,language,t,install,openPackage,busy,failed})',
    'function ConnectorPage({connector,icon,status,version,language,t,install,openPackage,busy,failed,managedAccount})')
  edit(preview, 'managedAccount,' + preview)

  // The official branch handles its static IDs first. Remaining connector
  // routes are resolved against the current, authenticated dynamic catalog.
  edit('const customView=viewOf$1(page);', [
    'const customView=employeeApps&&page?.startsWith(CONNECTOR_PAGE)',
    '  ?{kind:"managed",id:page.slice(CONNECTOR_PAGE.length)}:viewOf$1(page);',
  ].join('\n'))
  edit('`connectors.custom`,{view:customView,setView:setCustomView}',
    '`connectors.custom`,{view:customView,setView:setCustomView,openPage,language}')
  const image = src => '(0,react_jsx_runtime.jsx)(`img`,{src:'+src+',width:36,height:36,alt:``})'
  edit(image('ICONS[id]'),'connector.managed?(connector.icon?'+image('connector.icon')+':Array.from(title)[0]):'+image('ICONS[id]'))
  edit(image('icon'),'icon?'+image('icon')+':Array.from(title)[0]')
  edit('const[english,chinese]=PREVIEWS[id];',
    'const[english,chinese]=connector.managed?[connector.preview,connector.preview]:PREVIEWS[id];')
  edit('managedAccount,'+preview,'managedAccount,(!connector.managed||connector.preview)&&'+preview)
  edit('revision:list.revision,servers:list.servers','revision:list.revision,managed:list.managed??[],servers:list.servers')
  edit('function CustomServersSection(props){',distributedConnector.toString()+'\nfunction CustomServersSection(props){')
  edit('if(view.kind!==`list`){const raw=open?.raw;', [
    'if(employeeApps&&view.kind==="managed"){',
    '  const app=state.managed?.find(item=>item.id===view.id);',
    '  if(!app)return (0,react_jsx_runtime.jsx)("p",{role:"status",className:ConnectorsTab_module_css_default.notice,',
    '    children:state.status==="ready"?"应用暂不可用，请返回应用列表。":t("loading")});',
    '  const row=distributedConnector(app,t);',
    '  return (0,react_jsx_runtime.jsx)(ConnectorPage,{...row,icon:row.connector.icon,language:props.language,',
    '    managedAccount:renderFactorySlot("connector.account",{account:app.key,presentation:"section"})});',
    '}',
    'if(view.kind!==`list`){const raw=open?.raw;',
  ].join('\n'))
  const heading='"data-custom-servers":true,children:[(0,react_jsx_runtime.jsx)(`h3`,'
  edit(heading,[
    '"data-custom-servers":true,children:[',
    'employeeApps&&state.managed?.length>0?(0,react_jsx_runtime.jsxs)("section",{className:ConnectorsTab_module_css_default.section,',
    '  "data-managed-apps":true,children:[',
    '  (0,react_jsx_runtime.jsx)("h3",{className:ConnectorsTab_module_css_default.heading,children:props.language==="zh"?"自定义应用":"Custom apps"}),',
    '  (0,react_jsx_runtime.jsx)("ul",{className:ConnectorsTab_module_css_default.list,children:state.managed.map(app=>',
    '    (0,react_jsx_runtime.jsx)(ConnectorRow,{...distributedConnector(app,t),openPage:props.openPage},app.key))})',
    ']}):null,(0,react_jsx_runtime.jsx)(`h3`,',
  ].join('\n'))
  return input
}
