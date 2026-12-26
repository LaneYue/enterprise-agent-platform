import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

// Only the first component below HOME is reserved. This rejects both
// ../outside and .config/... while allowing project/.cache/... and HOME.
export function visibleHomePath(root,path) {
  const rel=relative(root,path)
  return !isAbsolute(rel) && !rel.startsWith('.')
}

export function isAllowedSessionDirectory(env,cwd) {
  const root=env?.HOME,config=env?.WORKTHINK_HOME
  if(![root,config,cwd].every(path=>typeof path==='string' && isAbsolute(path))) return false
  try {
    // Never infer a wider HOME from a relocated or linked DSH store.
    if(root===dirname(root) || config!==join(root,'.workthink') ||
        realpathSync(root)!==root || realpathSync(config)!==config || !lstatSync(config).isDirectory()) return false
    const session=realpathSync(cwd)
    if(session!==resolve(cwd) || !lstatSync(session).isDirectory()) return false
    // Only a specific default workspace may enter the private DSH tree.
    return session.startsWith(join(config,'workspaces')+sep) || visibleHomePath(root,session)
  } catch { return false }
}
