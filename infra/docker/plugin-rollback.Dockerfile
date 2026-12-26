# No checkout, home or credentials enter this build. Only read files from
# the older image. All commands run in the current, trusted personal image.
ARG CURRENT
ARG PREVIOUS
FROM ${PREVIOUS} AS previous
FROM ${CURRENT}
ARG PLUGIN
USER root
WORKDIR /opt/workthink
RUN --mount=type=bind,from=previous,source=/opt/workthink,target=/previous node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { cpSync, readFileSync, rmSync } from 'node:fs'
const name=process.env.PLUGIN
assert(/^[a-z][a-z-]*$/.test(name))
const dir='plugins/'+name
const manifest=dir+'/package.json'
const read=file=>JSON.parse(readFileSync(file,'utf8'))
assert.equal(read(manifest).name,'@workthink/'+name)
for (const file of [manifest,'package-lock.json','dsh/patches/upstream.json']) {
  assert.deepEqual(read(file),read('/previous/'+file))
}
// Remove files introduced only in the newer version of this plugin.
rmSync(dir,{recursive:true})
cpSync('/previous/'+dir,dir,{recursive:true,verbatimSymlinks:true})
JS
USER workthink
