// Invoked only inside a networkless throwaway employee image without home mounts.
import { prepare } from './install.js'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { Config } from '@deepseek-ai/dsh-mcp-client'
import { isCli, official, serverName } from './release.js'
import { cliConfig } from './cli.js'
import { connection } from './connector.js'
const release=await prepare(JSON.parse(await text(process.stdin)))
if(isCli(release.app)) {
  const {options}=await cliConfig(release.app)
  const program=join(options.binDir,official.get(release.app.id).program)
  // Only the trusted image executable runs, with throwaway state (including ~/.tmeet).
  await promisify(execFile)(program,['--version'],{timeout:10000,env:{HOME:'/tmp',PATH:'/usr/bin:/bin'}})
} else Config({serverName:serverName(release.app),...connection(release.app)})
process.stdout.write(release.digest)
