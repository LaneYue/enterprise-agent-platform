import { derive,validToken,shortLogin } from './shared.mjs'
import { openSecret,seal } from './vault.mjs'

// A restored volume already contains a DSH login hash. Rewrap only that
// workspace's internal password, never the source deployment's master key.
function purpose(row,setup) {
  return 'dsh:'+(setup?'setup':'employee')+':'+row.id
}

export function internalPassword(key,row,setup=false) {
  const sealed=setup?row.dsh_setup:row.dsh_login
  if(sealed==null) return derive(key,setup?'setup':'employee',row.id)
  const value=openSecret(key,purpose(row,setup),sealed)
  if(!validToken(value)) throw Error('个人工作区的内部登录信息不可用。')
  return value
}

export function rewrapLogin(source,target,row) {
  const login=seal(target.userKey,purpose(row,false),internalPassword(source.userKey,row))
  // Only an interrupted first start may need the old setup account.
  const setup=row.provisioned?null:seal(target.adminKey,purpose(row,true),internalPassword(source.adminKey,row,true))
  return {login,setup}
}

// Existing homes keep their original DSH owner. Email and legacy names
// cannot be used as DSH usernames or filesystem paths.
export function internalUsername(row) {
  return shortLogin(row.login) ? row.login : row.id.replaceAll('-','')
}
