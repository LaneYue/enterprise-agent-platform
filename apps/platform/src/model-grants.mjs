// A model is identified by its immutable route binding and the full model
// id (which can contain slashes). Never send scope membership to an agent.
export function modelSelection(rows) {
  const routes=new Map()
  const seen=new Set()
  let preferred=null,source=null
  for(const r of rows) {
    // SQL orders explicit choices before mere permissions. An assignment is
    // not itself a preference, and an unrelated grant cannot change a tie.
    if(!preferred && r.preferred_order!=null) {
      preferred=r.resource
      source=r.source
    }
    if(seen.has(r.resource))continue
    seen.add(r.resource)
    const {binding,protocol,label,id,name,contextWindow,maxTokens}=r
    if(!routes.has(binding))routes.set(binding,{binding,protocol,label,models:[]})
    routes.get(binding).models.push({id,name,contextWindow,maxTokens})
  }
  return {routes:[...routes.values()],preferred,source}
}

export const modelOrder='preferred_order IS NULL,priority DESC,preferred_order DESC,resource,scope_kind,scope_id'

// The same query serves an authenticated DSH and the admin's inspection
// dialog. Credentials, endpoints and model usage are not part of this view.
export async function availableModels(db,owner) {
  const {rows}=await db.query('SELECT * FROM effective_models WHERE owner_id=$1 ORDER BY '+modelOrder,[owner])
  return modelSelection(rows)
}
