import { fileURLToPath } from 'node:url'
import { loadCase, reviewWord } from './case.mjs'

const args=process.argv.slice(2)
if(!args.length) {
  await import('./synthetic.mjs')
} else {
  const [mode,id,count,review]=args
  if(mode!=='--check-private'||!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id??'')||
      !/^[1-9]\d*$/.test(count)||!(args.length===3||args.length===4&&review==='--review')) {
    throw Error('仅支持离线核对。可选参数 --check-private <目录名> <条目数> [--review]')
  }
  const folder=fileURLToPath(new URL('../../../.local/cases/'+id+'/',import.meta.url))
  try {
    const input=await loadCase(folder,Number(count))
    console.log('已核对单条消息的编号、摘要和两份附件摘要，未发送。')
    if(review) {
      const issues=await reviewWord(folder,input)
      if(issues.length) {
        for(const issue of issues)console.log(issue)
        process.exitCode=1
      } else console.log('Word 严格核对相符。仍需人工复核业务含义、样式及分页。')
    }
  } catch {
    // A filesystem or JSON parser error can contain filenames and source text.
    console.error('离线核对失败。请在私有环境核对目录、摘要、预期清单和文档格式。')
    process.exitCode=1
  }
}
