// Bind each encrypted record to a deployment secret and an immutable
// purpose (e.g. "mcp:" or "model:" followed by the service ID).
import { createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

function keyFor(secret, context) {
  if (!secret || !context) throw Error('缺少服务凭据配置。')
  return createHmac('sha256', secret).update('workthink:credential:v1:'+context).digest()
}

export function seal(key, context, value) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',keyFor(key,context),iv)
  const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url')
}

export function openSecret(key, context, sealed) {
  try {
    const raw=Buffer.from(sealed,'base64url')
    if(raw.length<29 || raw.toString('base64url')!==sealed) throw Error()
    const cipher=createDecipheriv('aes-256-gcm',keyFor(key,context),raw.subarray(0,12))
    cipher.setAuthTag(raw.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString('utf8'))
  } catch { throw Error('请在管理后台重新配置服务凭据。') }
}
