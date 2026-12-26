// Use the pinned DSH DeepSeek adapter, including its credentials, tools and
// model metadata. Filter only the advisory catalog for the host credential.
// The host enforces the policy again on each actual request.
import { apply as native } from '@deepseek-ai/dsh-llm-deepseek-api-key'
export { Config,inject,name } from '@deepseek-ai/dsh-llm-deepseek-api-key'

export function apply(ctx,config) {
  return native(ctx,{
    ...config,
    get models() {
      const list=config.models.get()
      const family=ctx.get('workthinkCatalog')?.family ?? 'all'
      if(family==='all')return list
      return list.filter(model=>family==='pro'?model.id==='deepseek-v4-pro':model.id==='deepseek-flash')
    },
  })
}
