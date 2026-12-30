// Invoked only inside a networkless throwaway employee image without home mounts.
import { prepare } from './install.js'
import { text } from 'node:stream/consumers'
import { Config } from '@deepseek-ai/dsh-mcp-client'
import { serverName } from './release.js'
import { connection } from './connector.js'
const release=await prepare(JSON.parse(await text(process.stdin)))
Config({serverName:serverName(release.app),...connection(release.app)})
process.stdout.write(release.digest)
