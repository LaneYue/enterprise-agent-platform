import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { composeEntries, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import {
  checkAvailablePort, checkComposition, checkProfile, checkVersions, childEnv, composition, initProfile, installAnchor,
  modules, project, resolvedWebProfile, runtimeDirectory, settings, startupPatches, verify, webArgs,
} from '../../dsh/scripts/runtime.mjs'
import { prepareBrand, replaceOnce } from '../../dsh/scripts/branding.mjs'
import { managedPresets } from '../../dsh/scripts/managed-presets.mjs'

function testHome(t) {
  const root = realpathSync(tmpdir())
  const home = mkdtempSync(join(root, 'workthink-test-'))
  t.after(() => {
    if (dirname(realpathSync(home)) === root && /^workthink-test-[a-z0-9]{6}$/i.test(basename(home))) {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  return settings({ WORKTHINK_HOME: home })
}

test('default installation is separate from the DSH personal profile', () => {
  assert.equal(basename(settings({DSH_HOME:'/unused'}).home), '.workthink')
  assert.equal(settings({}).mode, 'employee')
  assert.equal(settings({}).port, 3080)
  assert.throws(() => settings({ WORKTHINK_HOME: './relative' }))
  assert.throws(() => settings({ WORKTHINK_EXISTING_WEB: '1' }))
  assert.throws(() => settings({ WORKTHINK_EXISTING_WEB: 'true' }))
  assert.throws(() => settings({ WORKTHINK_MODE: 'other' }))
})

test('only local ports are selected, and environment does not enable extra flags', t => {
  for (const value of ['0', '-1', '1023', '65536', '3080 --host 0.0.0.0', '5000.3']) {
    assert.throws(() => settings({WORKTHINK_PORT:value}))
  }
  const options = testHome(t)
  initProfile(options)
  assert.deepEqual(webArgs(options).slice(-5), ['--host','127.0.0.1','--port','3080','--no-open'])
  assert.equal(childEnv(options, {}).DSH_HOME, options.home)
})

test('employee startup uses the WorkThink system prompt identity', async t => {
  const local = testHome(t)
  initProfile(local)
  const profile = await resolvedWebProfile(local)
  for (const options of [local, { ...local, personal: true, host: '172.18.0.2' }]) {
    const plan = await composition(options, profile)
    const ctx = { ...profile, home: options.home, overlayPaths: startupPatches(profile, plan), installAnchor }
    const entries = composeEntries([readProfilePatches('dsh', ctx, profile)])
    assert.deepEqual(entries, plan.entries)
    const prompt = entries.find(row => row.id === 'system-prompt').config
    assert.equal(prompt.includeHarnessIdentity, false)
    assert.match(prompt.personaPrefix, /^You are WorkThink, an office assistant powered by WorkThink Harness\./)
    assert.match(prompt.personaPrefix, /我是 WorkThink 办公助手。/)
    for (const id of ['standard', 'chat', 'ptc', 'minimal', 'cordis']) {
      const plugins = entries.find(row => row.id === 'preset-' + id).config.plugins
      const persona = plugins.find(row => row.id === 'persona').config
      assert.equal(persona.prefix, id === 'cordis'
        ? prompt.personaPrefix + '\nYou help the user customize DeepSeek Harness itself.'
        : prompt.personaPrefix)
      if (id === 'chat' || id === 'minimal') {
        assert.equal(persona.complete, true)
        assert.equal(persona.includeRuntimeContext, false)
      }
      assert(plugins.length > 1)
    }
  }
  const developer = await composition({ ...local, mode: 'developer' }, profile)
  const prompt = developer.entries.find(row => row.id === 'system-prompt').config
  assert.equal(prompt.personaPrefix, 'You are a coding agent powered by the {{model}} model.')
  assert.notEqual(prompt.includeHarnessIdentity, false)
  const chat = developer.entries.find(row => row.id === 'preset-chat').config.plugins
  assert.equal(chat.find(row => row.id === 'persona').config.prefix, '该助手为DeepSeek，由深度求索公司创造。')
})

test('only the dedicated container entrypoint opts into the personal preset', async t => {
  const local = testHome(t)
  initProfile(local)
  const profile = await resolvedWebProfile(local)
  const preset = plan => plan.entries.find(row => row.id === 'permission').config
  const baseline = await composition(local, profile)
  assert.equal(preset(baseline).presets.personal, undefined)
  assert.equal(settings({WORKTHINK_PERSON:'demo', WORKTHINK_MODE:'developer'}).personal, undefined)
  assert.equal(webArgs({ ...local, host:'172.18.0.2' })[1], '127.0.0.1')

  const personal = { ...local, personal:true, host:'172.18.0.2' }
  const plan = await composition(personal, profile)
  checkComposition(plan.entries, personal)
  assert.equal(webArgs(personal)[1], personal.host)
  const login = plan.entries.find(row => row.id === 'dsh-login').config
  assert.equal(login.autoTrustHosts,false)
  assert.equal(login.trustedHosts.__jsExpr, "[ctx.webServer.host + ':' + ctx.webServer.port]")
  assert.equal(preset(plan).defaultPreset, 'personal')
  assert.equal(preset(plan).presets.personal.sandbox, 'danger-full-access')
  assert.equal(preset(plan).presets.personal.approval, 'ask')
  assert.equal(plan.entries.find(row => row.id === 'ui-sidebar-terminal').disabled, true)
  assert.throws(() => webArgs({ ...personal, host:'0.0.0.0' }))
  assert.throws(() => checkComposition(baseline.entries, personal), /执行配置/)
  assert.deepEqual(await composition(local, profile), baseline)
})

test('managed startup backs up legacy official selections once without loading them or changing Web',async t=>{
  const local=testHome(t)
  initProfile(local)
  const original=checkProfile(local)
  const originalFile=join(original,'package.json')
  const originalText=readFileSync(originalFile,'utf8')
  const managed={...local,personal:true,host:'172.18.0.2',managedApps:true}
  mkdirSync(join(original,'workthink-apps')) // Interrupted first start
  initProfile(managed)
  const apps=runtimeDirectory(managed)
  assert.notEqual(apps,original)
  const file=join(apps,'package.json')
  const config=JSON.parse(readFileSync(file,'utf8'))
  const names=config.dsh.profile.bundles
  names.push('@deepseek-ai/dsh-notion','@deepseek-ai/dsh-dingtalk')
  writeFileSync(file,JSON.stringify(config))
  initProfile(managed)
  initProfile(managed)
  const backups=readdirSync(apps).filter(name=>name.endsWith('.bak'))
  assert.equal(backups.length,1)
  assert.equal(readFileSync(join(apps,backups[0]),'utf8'),JSON.stringify(config))
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).dsh.profile.bundles,names.slice(0,-2))
  const profile=await resolvedWebProfile(managed)
  assert.equal(profile.dir,apps)
  assert.equal(profile.patchPath,join(original,'cordis.patch.yml'))
  const plan=await composition(managed,profile)
  checkComposition(plan.entries,managed)
  assert(!plan.entries.some(e=>e.id==='notion'||e.id==='dingtalk'))
  assert(plan.entries.some(e=>e.id==='client-ui-connectors'))
  assert.equal(readFileSync(originalFile,'utf8'),originalText)
  assert.equal(runtimeDirectory(local),original)
  const web=await composition(local,await resolvedWebProfile(local))
  assert(!web.entries.some(e=>e.id==='client-ui-connectors'||e.id==='notion'))
  for(const invalid of ['@deepseek-ai/dsh-notion','other-plugin']){
    names.push(invalid)
    writeFileSync(file,JSON.stringify(config))
    assert.throws(()=>runtimeDirectory(managed),/个人应用列表/)
    names.pop()
  }
})

test('removing legacy official selections preserves the old viewer only in its original slot for rollback', async t => {
  const local = testHome(t)
  const managed = { ...local, personal: true, managedApps: true, host: '172.18.0.2' }
  initProfile(managed)
  const oldViewer = 'dsh-sidebar-superdoc-docx'
  const apps = runtimeDirectory(managed)
  const manifests = [checkProfile(managed), apps].map(dir => {
    const file = join(dir, 'package.json')
    const data = JSON.parse(readFileSync(file))
    const bundles = data.dsh.profile.bundles
    assert(!bundles.includes(oldViewer))
    bundles.splice(-1, 0, oldViewer)
    if (dir === apps) bundles.push('@deepseek-ai/dsh-notion')
    writeFileSync(file, JSON.stringify(data))
    return [file, JSON.stringify(data)]
  })
  for (const options of [local, managed]) {
    initProfile(options)
    await verify(options)
    const profile = await resolvedWebProfile(options)
    assert.deepEqual(profile.skippedBundles, [])
    assert(!profile.layers.some(layer => layer.packageName === oldViewer))
    assert(!profile.layers.some(layer => layer.packageName === '@deepseek-ai/dsh-notion'))
  }
  const [file, original] = manifests[0]
  assert.equal(readFileSync(file,'utf8'),original)
  assert.deepEqual(JSON.parse(readFileSync(manifests[1][0],'utf8')),JSON.parse(original))
  const backup=readdirSync(apps).find(name=>name.endsWith('.bak'))
  assert.equal(readFileSync(join(apps,backup),'utf8'),manifests[1][1])
  const data = JSON.parse(original)
  data.dsh.profile.bundles.splice(-2, 1)
  data.dsh.profile.bundles.push(oldViewer)
  writeFileSync(file, JSON.stringify(data))
  assert.throws(() => checkProfile(local), /不属于匹配/)
})

test('the original Web bundle registers each plugin once across editor switches and restarts', async t => {
  const options = testHome(t)
  initProfile(options)
  const dir = checkProfile(options)
  const file = join(dir, 'package.json')
  const original = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(original).dsh.profile.bundles.at(-1), '@workthink/office-ui')
  t.mock.property(process, 'env', { ...process.env })
  const managed = { ...options, personal:true, managed:true, managedApps:true, host:'172.18.0.2' }
  const overlay = readFileSync(join(project,'infra/docker/managed-models.yml'),'utf8').replace('{RELAY_PORT}','3100')
  managed.localOverlay = join(dir, 'managed.yml')
  writeFileSync(managed.localOverlay, overlay)
  for (const mode of ['native','preview','native']) {
    process.env.WORKTHINK_OFFICE_EDITOR = mode
    initProfile(managed)
    const profile = await resolvedWebProfile(managed)
    const plan = await composition(managed, profile)
    checkComposition(plan.entries, managed)
    const rows = plan.entries.filter(e => e.name?.startsWith('@workthink/'))
    assert.equal(rows.length, 9)
    assert.equal(rows.filter(e => !e.disabled).length, mode === 'native' ? 9 : 8)
    assert.equal(rows.filter(e => e.name === '@workthink/apps').length, 1)
    for (const item of rows) {
      assert.equal(typeof (await import(item.name)).apply, 'function', item.name)
      const without = plan.entries.filter(e => e !== item)
      if (item.name === '@workthink/office-editor') {
        assert.doesNotThrow(() => checkComposition(without, managed))
      } else {
        assert.throws(() => checkComposition(without, managed), /必要组件/)
        assert.throws(() => checkComposition([...without,{...item,disabled:true}], managed), /必要组件/)
      }
      assert.throws(() => checkComposition([...without,{...item,name:'other'}], managed), /来源不符/)
      assert.throws(() => checkComposition([...plan.entries,{...item,id:'second'}], managed), /重复/)
    }
    assert.throws(() => checkComposition([...plan.entries,{id:'legacy',name:'@workthink/office-ui'}], managed), /旧工作区/)
    assert.throws(() => checkComposition([...plan.entries,{id:'extra',name:'@workthink/unknown'}], managed), /未知组件/)
    const extra = {id:'other',name:'@workthink/delivery'}
    const group = {id:'nested',name:'cordis:group',config:[extra]}
    assert.throws(() => checkComposition([...plan.entries,group], managed), /重复/)
    assert.throws(() => checkComposition([...plan.entries,{id:'preset',config:{plugins:[group]}}], managed), /重复/)
    extra.name='@workthink/office-ui'
    assert.throws(() => checkComposition([...plan.entries,group], managed), /旧工作区/)
    assert.equal(readFileSync(file,'utf8'), original)
    assert.equal(readFileSync(join(profile.dir,'package.json'),'utf8'), original)
  }
})

test('only managed startup disables preview commands in the editable profile, once', async t => {
  const local = testHome(t)
  const managed = { ...local, personal: true, host: '172.18.0.2', managedApps: true }
  initProfile(managed)
  const original = [
    '- insert:', '    - id: mcp-server-legacy', "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:', '        serverName: legacy', '        transport: stdio', '        command: synthetic-command',
    '        env: { TOKEN: "${credential:MCP_LEGACY_TOKEN}" }',
    '# Preserve other settings', '- id: ui-chat', '  disabled: !!js false', '',
  ].join('\n')
  writeFileSync(join(checkProfile(managed), 'cordis.patch.yml'), original)
  const profile = await resolvedWebProfile(managed)
  const plan = await composition(managed, profile)
  assert.equal(plan.entries.find(row => row.id === 'mcp-server-legacy').disabled, true)
  assert.doesNotMatch(plan.display ?? '', /mcp-server-legacy|synthetic-command|MCP_LEGACY_TOKEN/)
  assert.equal(readFileSync(profile.patchPath, 'utf8'), original)
  const shared = await composition(local, await resolvedWebProfile(local))
  assert(!shared.entries.find(row => row.id === 'mcp-server-legacy').disabled)
  const paths = startupPatches(profile, plan)
  const migrated = readFileSync(profile.patchPath, 'utf8')
  assert.match(migrated, /# Preserve other settings/)
  const backups = () => readdirSync(dirname(profile.patchPath)).filter(name => name.endsWith('.before-remote-mcp'))
  assert.equal(backups().length, 1)
  assert.equal(readFileSync(join(dirname(profile.patchPath), backups()[0]), 'utf8'), original)
  const reloaded = await resolvedWebProfile(managed)
  assert.deepEqual(reloaded.patches, profile.patches)
  assert.deepEqual(reloaded.patches.at(-1), { id: 'mcp-server-legacy', disabled: true })
  const ctx = { ...reloaded, home: managed.home, overlayPaths: paths, installAnchor }
  const entries = composeEntries([readProfilePatches('dsh', ctx, reloaded)])
  assert.deepEqual(entries, plan.entries)
  const again = await composition(managed, reloaded)
  startupPatches(reloaded, again)
  assert.equal(readFileSync(profile.patchPath, 'utf8'), migrated)
  assert.equal(backups().length, 1)
})

test('managed startup refuses a concurrent personal edit before replacing a legacy profile', async t => {
  const managed = { ...testHome(t), personal: true, managedApps: true, host: '172.18.0.2' }
  initProfile(managed)
  const file = join(checkProfile(managed), 'cordis.patch.yml')
  const input = `- insert:
    - id: mcp-server-test
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config: { serverName: test, transport: stdio, command: synthetic }
`
  writeFileSync(file, input)
  const profile = await resolvedWebProfile(managed)
  const plan = await composition(managed, profile)
  const edit = input.replace('synthetic', 'edited')
  writeFileSync(file, edit)
  assert.throws(() => startupPatches(profile, plan), /无法安全停用/)
  assert.equal(readFileSync(file, 'utf8'), edit)
  assert(!readdirSync(dirname(file)).some(name => name.endsWith('.tmp')))
})

test('managed session defaults stay below personal choices and off the launch overlay',async t=>{
  const managed={...testHome(t),personal:true,managedApps:true,bundledPresets:true,host:'172.18.0.2'}
  initProfile(managed)
  const profile=await resolvedWebProfile(managed)
  profile.layers.push({patches:managedPresets()})
  const plan=await composition(managed,profile)
  checkComposition(plan.entries,managed)
  const config=id=>plan.entries.find(row=>row.id===id).config
  assert.equal(config('permission').defaultPreset,'workspace-write')
  assert.deepEqual(config('permission').presets['workspace-write'],{sandbox:'workspace-write',approval:'ask'})
  assert.equal(config('ui-settings').enabled,false)
  assert.deepEqual(config('ui-chat'),{transcriptView:'compact',collapseTiming:'completion',
    foldedReplies:'final',performanceUsage:'compact',linkOpening:'sidebar'})
  assert.doesNotMatch(plan.display,/ui-chat|ui-settings/)
  assert.deepEqual(plan.repairs,[])
  profile.patches=[{id:'permission',config:{...config('permission'),defaultPreset:'personal'}},
    {id:'ui-chat',config:{transcriptView:'detailed',collapseTiming:'next-input',
      foldedReplies:'all',performanceUsage:'detailed',linkOpening:'sidebar'}}]
  const custom=await composition(managed,profile)
  checkComposition(custom.entries,managed)
  for(const {id,config} of profile.patches)assert.deepEqual(custom.entries.find(row=>row.id===id).config,config)
  assert.deepEqual(custom.repairs,[])
  for(const key of Object.keys(config('ui-chat'))){
    const entries=structuredClone(custom.entries)
    const chat=entries.find(row=>row.id==='ui-chat').config
    delete chat[key]
    assert.throws(()=>checkComposition(entries,managed),/员工显示/,key)
    chat[key]='invalid'
    assert.throws(()=>checkComposition(entries,managed),/员工显示/,key)
  }
  for(const transcriptView of [null,'normal','expanded']){
    profile.patches=[{id:'ui-chat',config:{transcriptView,foldedReplies:'all',linkOpening:'new-tab'}}]
    const legacy=await composition(managed,profile)
    checkComposition(legacy.entries,managed)
    assert.deepEqual(legacy.entries.find(row=>row.id==='ui-chat').config,
      {...config('ui-chat'),transcriptView:transcriptView??'compact',foldedReplies:'all'})
  }
})

for(const invalid of ['null','[]','false','invalid','!!js false']){
  test('managed startup replaces only the last malformed chat config: '+invalid,async t=>{
    const managed={...testHome(t),personal:true,managedApps:true,bundledPresets:true,host:'172.18.0.2'}
    initProfile(managed)
    const file=join(checkProfile(managed),'cordis.patch.yml')
    const saved=['- id: ui-chat','  config: {foldedReplies: all}',
      '- id: ui-chat','  config: '+invalid,'- id: ui-chat','  disabled: false',''].join('\n')
    writeFileSync(file,saved)
    const profile=await resolvedWebProfile(managed)
    const defaults=managedPresets()
    profile.layers.push({patches:defaults})
    const expected=structuredClone(profile.patches)
    expected[1].config=defaults.find(row=>row.id==='ui-chat').config
    const plan=await composition(managed,profile)
    checkComposition(plan.entries,managed)
    assert.deepEqual(plan.entries.find(row=>row.id==='ui-chat').config,expected[1].config)
    assert.equal(readFileSync(file,'utf8'),saved)
    startupPatches(profile,plan)
    const copies=readdirSync(dirname(file)).filter(n=>n.endsWith('.before-settings'))
    assert.equal(copies.length,1)
    assert.equal(readFileSync(join(dirname(file),copies[0]),'utf8'),saved)
    const reloaded=await resolvedWebProfile(managed)
    assert.deepEqual(reloaded.patches,expected)
    assert.deepEqual((await composition(managed,reloaded)).repairs,[])
  })
}

test('managed startup backs up and repairs incomplete or unusable saved settings, once',async t=>{
  const local=testHome(t)
  const managed={...local,personal:true,managedApps:true,bundledPresets:true,host:'172.18.0.2'}
  initProfile(managed)
  const file=join(checkProfile(managed),'cordis.patch.yml')
  const saved=[
    '# Keep the rest of this profile',
    '- id: permission','  config: {defaultPreset: gone}',
    '- id: agent-preset-registry','  config: {default: standard, selectedDefault: missing}',
    '- id: bash-sandbox','  config: {timeoutMs: 0, maxOutputBytes: 56000}',
    '- id: ui-chat','  config: {foldedReplies: all}','',
  ].join('\n')
  writeFileSync(file,saved)
  const shared=await composition(local,await resolvedWebProfile(local))
  assert.equal(shared.entries.find(row=>row.id==='permission').config.defaultPreset,'gone')
  const profile=await resolvedWebProfile(managed)
  const plan=await composition(managed,profile)
  assert.equal(readFileSync(file,'utf8'),saved)
  assert.equal(plan.entries.find(row=>row.id==='permission').config.defaultPreset,'read-only')
  assert.equal(plan.entries.find(row=>row.id==='agent-preset-registry').config.selectedDefault,'standard')
  assert.equal(plan.entries.find(row=>row.id==='bash-sandbox').config.timeoutMs,60000)
  assert.deepEqual(plan.entries.find(row=>row.id==='ui-chat').config,{transcriptView:'compact',
    collapseTiming:'completion',foldedReplies:'all',performanceUsage:'compact',linkOpening:'sidebar'})
  writeFileSync(file,saved.replace('gone','personal'))
  assert.throws(()=>startupPatches(profile,plan),/无法安全修复/)
  writeFileSync(file,saved)
  startupPatches(profile,plan)
  const updated=readFileSync(file,'utf8')
  assert.match(updated,/# Keep the rest/)
  assert.match(updated,/56000/)
  const reloaded=await resolvedWebProfile(managed)
  assert.deepEqual(reloaded.patches,profile.patches)
  const second=await composition(managed,reloaded)
  assert.deepEqual(second.repairs,[])
  startupPatches(reloaded,second)
  assert.equal(readFileSync(file,'utf8'),updated)
  const copies=readdirSync(dirname(file)).filter(n=>n.endsWith('.before-settings'))
  assert.equal(copies.length,1)
  assert.equal(readFileSync(join(dirname(file),copies[0]),'utf8'),saved)
})

test('managed startup never rewrites a preset to a disabled fallback',async t=>{
  const managed={...testHome(t),personal:true,managedApps:true,bundledPresets:true,host:'172.18.0.2'}
  initProfile(managed)
  const file=join(checkProfile(managed),'cordis.patch.yml')
  for(const selectedDefault of ['missing','standard']){
    const saved=`- id: preset-standard
  disabled: true
- id: agent-preset-registry
  config: {default: standard, selectedDefault: ${selectedDefault}}
`
    writeFileSync(file,saved)
    const profile=await resolvedWebProfile(managed)
    const plan=await composition(managed,profile)
    assert.deepEqual(plan.repairs,[])
    startupPatches(profile,plan)
    assert.equal(readFileSync(file,'utf8'),saved)
    assert(!readdirSync(dirname(file)).some(n=>n.endsWith('.before-settings')))
  }
})

test('reruns preserve settings, and refuse a mismatched profile', t => {
  const options = testHome(t)
  initProfile(options)
  const dir = checkProfile(options)
  const file = join(dir, 'cordis.patch.yml')
  const value = '# local preferences\n[]\n'
  writeFileSync(file, value)
  initProfile(options)
  assert.equal(readFileSync(file, 'utf8'), value)
  writeFileSync(join(dir, 'package.json'), '{}')
  assert.throws(() => initProfile(options))
  assert.equal(readFileSync(file, 'utf8'), value)
})

test('a second launch fails before writing a runtime root on an occupied port', async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  try {
    await assert.rejects(checkAvailablePort({ port }), /端口.*已被占用/)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
  await checkAvailablePort({ port })
})

test('orphaned data must not trigger first-run setup', t => {
  for (const name of ['sessions', '.dsh-login', 'workspaces', 'documents', 'storages']) {
    const options = testHome(t)
    mkdirSync(join(options.home, name))
    writeFileSync(join(options.home, name, 'saved'), 'fixture')
    assert.throws(() => initProfile(options))
    assert.equal(existsSync(join(options.home, 'profiles/web/package.json')), false)
  }
  for (const name of ['.credentials.yaml', 'cordis.patch.yml']) {
    const options = testHome(t)
    writeFileSync(join(options.home, name), 'fixture')
    assert.throws(() => initProfile(options))
    assert(!existsSync(join(options.home, 'profiles')))
  }
})

test('existing Web mode never creates a new account store', t => {
  const options = { ...testHome(t), existing: true }
  assert.throws(() => initProfile(options))
  assert(!existsSync(join(options.home,'profiles')))
})

function legacyHome(t) {
  const options = testHome(t)
  initProfile(options)
  const dir = checkProfile(options)
  const file = join(dir, 'package.json')
  const legacy = JSON.parse(readFileSync(file))
  legacy.dsh.profile.bundles.pop()
  writeFileSync(file, JSON.stringify(legacy))
  return { ...options, existing: true }
}

test('a user-installed plugin does not override the release or user settings', async t => {
  const options = legacyHome(t)
  const dir = checkProfile(options)
  const userPatch = join(dir, 'cordis.patch.yml')
  writeFileSync(userPatch, '- id: ui-chat\n  config:\n    performanceUsage: compact\n')
  const profile = await resolvedWebProfile(options, true)
  assert.notEqual(profile.dir, dir)
  assert.equal(profile.patchPath, userPatch)
  assert.equal(profile.patches[0].config.performanceUsage, 'compact')
  assert.equal((await resolvedWebProfile(options)).dir, profile.dir)
  mkdirSync(join(profile.dir, 'node_modules'))
  assert.throws(() => runtimeDirectory(options), /目录已被占用/)
})

test('installed versions and root lockfile agree', () => {
  const lock = JSON.parse(readFileSync(join(project, 'package-lock.json'), 'utf8'))
  const versions = checkVersions()
  assert.equal(lock.packages[''].engines.node, lock.packages['node_modules/@deepseek-ai/dsh'].engines.node)
  for (const [name,version] of Object.entries(versions)) {
    const node = lock.packages['node_modules/' + name]
    assert.equal((node.link ? lock.packages[node.resolved] : node).version, version)
  }
  for (const pkg of Object.values(lock.packages)) {
    if (pkg.resolved && !pkg.link) {
      assert.equal(new URL(pkg.resolved).origin, 'https://registry.npmjs.org')
      assert.match(pkg.integrity, /^sha(256|384|512)-/)
    }
  }
})

test('patch anchors reject unknown and ambiguous sources', () => {
  assert.equal(replaceOnce('hello vendor', 'vendor', 'workthink'), 'hello workthink')
  assert.throws(() => replaceOnce('hello', 'vendor', 'x'))
  assert.throws(() => replaceOnce('vendor vendor', 'vendor', 'x'))
})

test('installation is idempotent and retains login endpoints', async () => {
  assert.deepEqual(await prepareBrand(modules, {check:true}), [])
  const mark = readFileSync(join(project, 'dsh/branding/mark.svg'), 'utf8')
  const paths = [...mark.matchAll(/<path d="([^"]+)" fill="(#[0-9a-f]{6})"\/>/g)]
  assert.equal(paths.length, 2)
  assert.deepEqual(paths.map(([, , fill]) => fill), ['#83ca41', '#ff8621'])
  const loginBrand = readFileSync(join(project, 'dsh/branding/login.html'), 'utf8')
  assert(loginBrand.includes('<div class="wordmark">WorkThink</div>'))
  const wordmark = readFileSync(join(project, 'dsh/branding/wordmark.svg'), 'utf8')
  const wordmarkPaths = [...wordmark.matchAll(/<path d="([^"]+)"/g)]
  assert.equal(wordmarkPaths.length, 10)
  const ellipse = /<ellipse cx="([^"]+)" cy="([^"]+)" rx="([^"]+)" ry="([^"]+)"\/>/.exec(wordmark)
  assert(ellipse, 'wordmark.svg must include the letter o ellipse')
  const wordmarkTransforms = [...wordmark.matchAll(/transform="([^"]+)"/g)].map(([, t]) => t)
  assert.deepEqual(wordmarkTransforms, ['translate(3.2,0) skewX(-7.5)', 'rotate(14 88.6 6.7)'])
  const officeClient = readFileSync(join(project, 'plugins/workbench/client.js'), 'utf8')
  assert(officeClient.includes("h('span', { 'data-workthink-sr': '' }, 'WorkThink')"))
  assert(officeClient.includes("viewBox: '0 0 122 28'"))
  assert(officeClient.includes('strokeWidth: 2.4'))
  assert(officeClient.includes(`cx: ${ellipse[1]}, cy: ${ellipse[2]}, rx: ${ellipse[3]}, ry: ${ellipse[4]}`))
  for (const transform of wordmarkTransforms) {
    assert(officeClient.includes(`transform: '${transform}'`), 'workbench Name transform must match wordmark.svg')
  }
  assert(wordmark.includes('fill="#83ca41"') && wordmark.includes('fill="#ff8621"') && wordmark.includes('opacity="0.92"'))
  assert(officeClient.includes("fill: '#83ca41'") && officeClient.includes("fill: '#ff8621'") && officeClient.includes('opacity: 0.92'))
  for (const [, d] of wordmarkPaths) {
    assert(officeClient.includes(`d: '${d}'`), 'workbench Name wordmark must match wordmark.svg')
  }
  for (const [, d, fill] of paths) {
    assert(loginBrand.includes(`d="${d}" fill="${fill}"`), '3080 login SVG must match mark.svg')
    assert(officeClient.includes(`d: '${d}'`) && officeClient.includes(`fill: '${fill}'`),
      'workbench Mark SVG must match mark.svg')
  }
  assert(officeClient.includes('function installShell(ctx)'))
  assert(officeClient.includes("'workthink-shell.css'"))
  assert(officeClient.includes("document.body.setAttribute('data-workthink-shell', '')"))
  assert(officeClient.includes('--wt-rail: 46px;'))
  assert(officeClient.includes('--wt-gap: 5px;'))
  assert(officeClient.includes('function ComposerBridge('))
  assert(officeClient.includes("{ id: 'workthink.composer', order: 100 }"))
  assert(!officeClient.includes('data-workthink-starters'))
  assert(!officeClient.includes('办公示例'))
  assert(!officeClient.includes('panel-active'))
  assert(!officeClient.includes('body[data-workthink-shell]:has('))
  assert(officeClient.includes('[data-wt-part~="panel-entry-active"] [data-wt-part~="panel-row"]'))
  assert(officeClient.includes('margin-left: calc(-5px + 0.5 * var(--wt-gap));'))
  assert(officeClient.includes('var(--wt-handle-offset, calc(-2.5 * var(--wt-gap)))'))
  assert(officeClient.includes('const sep = token.lastIndexOf(\'_\')'))
  const settingsModels = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-settings-models/lib/client.js'), 'utf8')
  assert(!settingsModels.includes('id:`welcome-notice`'))
  assert(settingsModels.includes('id:`deepseek-official`'))
  const view = readFileSync(join(modules,'@islibaodong/dsh-login/dist/index.js'), 'utf8')
  assert(view.includes('登录 WorkThink'))
  assert(view.includes('初始化 WorkThink'))
  assert(view.includes('data:image/svg+xml;base64,' + Buffer.from(mark).toString('base64')))
  assert(view.includes(paths[0][1]))
  assert(view.includes('/api/auth/login'))
  assert(view.includes('/api/auth/setup'))
  assert(view.includes('const dir = this.deps.personalRoot(username)'))
  assert(view.includes('workspace.personalRoot'))
  assert(view.includes('autocomplete="current-password"'))
  const layout = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-layout/lib/client.js'), 'utf8')
  assert(layout.includes('const productTitle=`WorkThink`'))
  const conversation = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-conversation/lib/client.js'), 'utf8')
  assert(conversation.includes('`WorkThink`'))
  assert(!conversation.includes('HeroShell_module_css_default.previewBadge'))
  assert(!conversation.includes('t(`hero.preview`)'))
  const chat = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-chat/lib/client.js'), 'utf8')
  assert(chat.includes('"chat.deepDiving":`正在处理中`'))
  assert(chat.includes('"chat.deepDivingFor":`正在处理中，用时 {duration} ···`'))
  assert(chat.includes('"chat.deepDiving":`Working`'))
  assert(chat.includes('"chat.deepDivingFor":`Working for {duration} ···`'))
  assert(!chat.includes('深度求索中'))
  assert(!chat.includes('Deep diving'))
  assert(chat.includes('"data-workthink-running-mark":``'))
  assert(chat.includes('"data-workthink-crown":``'))
  assert(chat.includes('"data-workthink-arc":``'))
  for (const [, d, fill] of paths) {
    assert(chat.includes(d) && chat.includes('fill:`' + fill + '`'), 'chat running icon must match mark.svg')
  }
  const primitives = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-primitives/lib/client.js'), 'utf8')
  assert(primitives.includes('M5.75 10.75C5.75 9.6 4.8 8.95'))
  assert(!primitives.includes('M10.2854 5.71481'))
  assert(primitives.includes('M8.1 2.45C4.7 2.4 2.15 4.75'))
  assert(primitives.includes('M12.25 1.4L12.9 3.1L14.6 3.75'))
  assert(!primitives.includes('M2.37091 11.2501'))
  const web = join(modules,'@deepseek-ai/dsh-web-frontend/dist')
  const manifest = JSON.parse(readFileSync(join(web,'manifest.webmanifest')))
  assert.equal(manifest.name, 'WorkThink')
  assert.equal(manifest.short_name, 'WorkThink')
  assert.match(readFileSync(join(web,'index.html'), 'utf8'), /<title>WorkThink<\/title>/)
  assert.equal(readFileSync(join(web,'favicon.svg'), 'utf8'), mark)
  assert.equal(readFileSync(join(web,'favicon-dark.svg'), 'utf8'), mark)
  for(const size of [192,512]) {
    const image=readFileSync(join(web,'icon-'+size+'.png'))
    assert.equal(image.readUInt32BE(16),size)
    assert.equal(image.readUInt32BE(20),size)
  }
})

test('DSH checks both interfaces without rewriting a personal profile root', async t => {
  const options = testHome(t)
  initProfile(options)
  const file = join(checkProfile(options), 'cordis.yml')
  const original = '# sentinel for read-only inspection\n[]\n'
  writeFileSync(file, original)
  for (const mode of ['employee', 'developer']) {
    await verify({ ...options, mode })
    assert.equal(readFileSync(file, 'utf8'), original)
  }
  assert(!existsSync(join(checkProfile(options), 'workthink-display.generated.yml')))
  const plan = await composition(options, await resolvedWebProfile(options))
  const check = (id, change) => {
    const copy = structuredClone(plan.entries)
    change(copy.find(row => row.id === id))
    checkComposition(copy, options)
  }
  assert.doesNotThrow(() => checkComposition(plan.entries, options))
  assert.throws(() => check('ui-approval', row => row.disabled = true), /ui-approval/)
  assert.throws(() => check('dsh-login', row => row.config.takeOverWebRuntime = false), /登录插件/)
  assert.throws(() => check('dsh-login', row => row.config.apiBridgeAuth = false), /登录插件/)
  assert.throws(() => check('dsh-login', row => row.disabled = { __jsExpr: 'false' }), /登录插件/)
  assert.throws(() => check('ui-sidebar-browser', row => row.disabled = true), /浏览器/)
  assert.throws(() => check('ui-chat', row => row.config.linkOpening = 'new-tab'), /员工显示/)
  for(const [key,value] of Object.entries({transcriptView:'standard',collapseTiming:'next-input',
    foldedReplies:'all',performanceUsage:'detailed'}))
    assert.throws(()=>check('ui-chat',row=>row.config[key]=value),/员工显示/,key)
  assert.throws(() => check('better-sidebar', row => row.config.tabsEnabled.browser = false), /员工显示/)
  assert.throws(() => check('web-startup', row => row.disabled = true), /监听/)
  for (const host of ['0.0.0.0', '192.0.2.99', { __jsExpr: 'ctx.someOtherHost' }]) {
    assert.throws(() => check('webserver', row => row.config.host = host), /监听/)
  }
  assert.throws(() => check('webserver', row => row.config.port = 8081), /监听/)
  assert.doesNotThrow(() => check('webserver', row => row.config = { host: '127.0.0.1', port: options.port }))
})

test('compatibility checks reject missing, invalid and empty stores without printing personal values', async t => {
  const options = legacyHome(t)
  const file = join(options.home, '.credentials.yaml')
  const original = join(checkProfile(options), 'cordis.yml')
  writeFileSync(original, '# preserved\n[]\n')
  for (const value of [undefined, 'invalid fixture', 'version: 1\nrefs: {}',
    'version: 1\nrefs:\n  DSH_LOGIN_PASSWORD_USERS: \'[]\'',
    'version: 1\nrefs:\n  DSH_LOGIN_PASSWORD_USERS: \'[{"isAdmin":true,"disabled":true}]\'' ]) {
    if (value) writeFileSync(file, value, { mode: 0o600 })
    await assert.rejects(verify(options), {message: '无法确认原 Web 管理员账号。已停止启动，请核对本地数据目录及备份。'})
    assert(!existsSync(runtimeDirectory(options)))
    assert.equal(readFileSync(original, 'utf8'), '# preserved\n[]\n')
    if (value) assert.equal(readFileSync(file, 'utf8'), value)
  }
})

test('personal sidebar preferences survive both startup and the runtime re-read', async t => {
  const options = legacyHome(t)
  const dir = checkProfile(options)
  const file = join(dir, 'cordis.patch.yml')
  const patch = [
    '- id: better-sidebar', '  config:', '    guideRows: 4', '    editorExplorer: true',
    '    tabsEnabled:', '      jobs: false', '      browser: false', '      git: true',
    '- id: agent-default-model', '  config:', '    provider: never-copy-this-provider', '',
  ].join('\n')
  writeFileSync(file, patch)
  const profile = await resolvedWebProfile(options)
  const plan = await composition(options, profile)
  assert(!existsSync(profile.dir))
  assert(!plan.display.includes('never-copy-this-provider'))
  const prefs = plan.entries.find(row => row.id === 'better-sidebar').config
  assert.equal(prefs.guideRows, 4)
  assert.equal(prefs.editorExplorer, true)
  assert.equal(prefs.tabsEnabled.jobs, false)
  assert.equal(prefs.tabsEnabled.browser, true)
  assert.equal(prefs.tabsEnabled.git, false)
  runtimeDirectory(options, true)
  const overlayPaths = startupPatches(profile, plan)
  assert.deepEqual(startupPatches(profile, plan), overlayPaths)
  assert.equal(dirname(overlayPaths.at(-1)), profile.dir)
  assert.notEqual(profile.dir, dir)
  const ctx = { ...profile, home: options.home, overlayPaths, installAnchor,
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED }
  const reloaded = composeEntries([readProfilePatches('dsh', ctx)])
  assert.deepEqual(reloaded, plan.entries)
  assert.equal(readFileSync(file, 'utf8'), patch)
  const dev = await composition({ ...options, mode: 'developer' }, profile)
  assert.equal(dev.entries.find(row => row.id === 'better-sidebar').config.tabsEnabled.git, true)
  assert.equal(dev.display, undefined)
  writeFileSync(overlayPaths.at(-1), '# private file\n')
  assert.throws(() => startupPatches(profile, plan), /已被占用/)
  assert.equal(readFileSync(overlayPaths.at(-1), 'utf8'), '# private file\n')
})

test('the settings editor sees the same profile and home layers as the loader', async t => {
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  const options = legacyHome(t)
  const original = checkProfile(options)
  writeFileSync(join(original, 'cordis.patch.yml'), '- id: ui-chat\n  config:\n    foldedReplies: all\n')
  const homePatchPath = join(options.home, 'cordis.patch.yml')
  writeFileSync(homePatchPath, '- id: ui-chat\n  config:\n    foldedReplies: final\n')
  const profile = await resolvedWebProfile(options, true)
  const profileContext = { ...profile, home: options.home, installAnchor, overlayPaths: [] }
  const loaded = ConfigEditor.prototype.load.call({ ownerContext: {profileContext}, homePatchPath })
  const expected = readProfilePatches('dsh', profileContext)
  assert.equal(loaded.profile.patches.length, 1)
  assert.deepEqual([...loaded.prefix, ...loaded.home], expected)
})
