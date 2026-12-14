// Small repeatable end-to-end samples of the Office service. They exclude
// the browser and network; report private bytes separately from resident RSS.
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir, arch, platform } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { discoverRuntime } from '@deepseek-ai/libreoffice-kit'
import { openDocument } from '@deepseek-ai/libreoffice-kit/editor'
import { EditorService } from '../../plugins/office-ui/editor/service.js'
import { word, xml } from './fixtures.mjs'

const mb = bytes => Math.round(bytes / 1048576)
function sample(pids) {
  const memory = { nodeRssMiB: mb(process.memoryUsage().rss) }
  assert.ok(pids.every(pid => Number.isInteger(pid) && pid > 0))
  if (platform() === 'win32') {
    const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-Process -Id ' + pids.join(',') + ' | Select-Object WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress'],
    { windowsHide: true, encoding: 'utf8' })
    const processes = [JSON.parse(result)].flat()
    assert.equal(processes.length, pids.length)
    const sum = key => mb(processes.reduce((total, row) => total + row[key], 0))
    memory.helpersPrivateMiB = sum('PrivateMemorySize64')
    memory.helpersRssMiB = sum('WorkingSet64')
  } else {
    const lines = execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' })
    memory.helpersRssMiB = mb(lines.trim().split(/\s+/).reduce((sum, x) => sum + Number(x) * 1024, 0))
  }
  return memory
}

const runtime = await discoverRuntime()
assert.ok(runtime.nativePreview, 'This probe needs the native Office editor on Windows or macOS.')
const temp = await realpath(tmpdir())
const results = { platform: platform(), arch: arch(), node: process.version, kit: runtime.version, samples: [] }
for (const users of [1, 3, 6]) {
  const home = await mkdtemp(join(temp, 'workthink-bench-'))
  const root = username => join(home, username)
  const ctx = {
    officeKit: { openDocument },
    dshLoginOwnership: { lookup: id => id },
    sessions: { get: id => ({ header: { cwd: root(id) } }) },
    sandboxPolicy: { resolve: ({ session }) => ({ mode: 'workspace-write', workspaceRoot: session.header.cwd }) },
  }
  const docs = new EditorService(ctx, home)
  try {
    const report = { users }
    const sessions = Array.from({ length: users }, (_, i) => 'person-' + i)
    const signal = new AbortController().signal
    const call = (username, action, data = {}) => docs.request({ username, personalRoot: root(username) },
      { sessionId: username, action, ...data }, signal)
    for (const id of sessions) {
      await mkdir(root(id))
      await writeFile(join(root(id), 'brief.docx'), word(['月度业绩简报', ...Array.from({ length: 90 },
        (_, i) => '第 ' + (i + 1) + ' 项，本月已完成销售数据核对。')]))
    }
    async function measure(key, work) {
      const begin = performance.now()
      const result = await Promise.all(sessions.map(work))
      report[key] = Math.round(performance.now() - begin)
      return result
    }
    const views = await measure('openMs', who => call(who, 'open', { path: 'brief.docx' }))
    const frames = new Map()
    const render = async (who, n) => {
      const result = await call(who, 'render', {
        id: views[n].id, x: 0, y: 0, width: 12000, height: 12000, pixelsX: 800, pixelsY: 800,
        since: frames.get(who),
      })
      frames.set(who, result.frame)
      return result
    }
    await measure('paintMs', render)
    const pids = [...docs.records.values()].map(r => r.view.doc.processId)
    Object.assign(report, sample(pids))
    const times = []
    for (let i = 0; i < 6; i++) {
      await Promise.all(sessions.map(async (who, n) => {
        const then = performance.now()
        await call(who, 'edit', { id: views[n].id, event: { op: 'text', text: '[' + who + ']' } })
        await render(who, n)
        times.push(performance.now() - then)
      }))
    }
    times.sort((a, b) => a - b)
    report.editToPaintMedianMs = Math.round(times[Math.floor(times.length / 2)])
    report.editToPaintP95Ms = Math.round(times[Math.ceil(times.length * .95) - 1])
    await measure('saveMs', (who, i) => call(who, 'save', { id: views[i].id }))
    for (const who of sessions) {
      const body = xml(await readFile(join(root(who), 'brief.docx')))
      for (const name of sessions) assert.equal(body.includes('[' + name + ']'), name === who)
    }
    await measure('closeMs', (who, i) => call(who, 'close', { id: views[i].id }))
    assert.equal(docs.records.size, 0)
    results.samples.push(report)
    console.table([report])
  } finally {
    await docs.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
await mkdir('output/workthink-office', { recursive: true })
await writeFile('output/workthink-office/bench.json', JSON.stringify(results, null, 2) + '\n')
