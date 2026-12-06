import { categoryDescendantIds, categoryPath } from '../model.js';

function searchableText(record, categories, tagsById) {
  const content=record.content||{};
  const custom=Object.values(record.customFields||{});
  const category=categoryPath(categories,record.categoryId);
  const tags=(record.tagIds||[]).map(id=>tagsById.get(id)?.name||'');
  return [
    record.title,record.author,record.source,record.note,category,
    content.series,content.localPath,content.quantityNote,content.textContent,
    ...(content.subjects||[]),...(record.links||[]),...tags,...custom
  ].filter(value=>value!==null&&value!==undefined).join(' ').toLocaleLowerCase();
}

/** Pure library query used by the UI and unit tests. It never mutates stored records. */
export function queryLibrary(records, filters={}, categories=[], tags=[]) {
  const tagMap=new Map(tags.map(tag=>[tag.id,tag]));
  const descendants=filters.categoryId
    ? categoryDescendantIds(categories,filters.categoryId)
    : null;
  const query=String(filters.query||'').trim().toLocaleLowerCase();
  const activeTags=Array.isArray(filters.tagIds)?filters.tagIds:[];
  const rows=records.filter(record=>{
    if(record.deletedAt)return false;
    if(filters.type&&filters.type!=='all'&&record.type!==filters.type)return false;
    if(descendants&&!descendants.has(record.categoryId))return false;
    if(filters.status&&record.content?.status!==filters.status)return false;
    if(filters.rights&&record.content?.rights!==filters.rights)return false;
    if(activeTags.some(id=>!(record.tagIds||[]).includes(id)))return false;
    if(query&&!searchableText(record,categories,tagMap).includes(query))return false;
    return true;
  });
  const sort=filters.sort||'updated';
  rows.sort((a,b)=>{
    if(sort==='title')return String(a.title||'').localeCompare(String(b.title||''));
    if(sort==='created')return String(b.createdAt||'').localeCompare(String(a.createdAt||''));
    if(sort==='rating')return (Number(b.content?.rating)||0)-(Number(a.content?.rating)||0);
    return String(b.updatedAt||'').localeCompare(String(a.updatedAt||''));
  });
  return rows;
}
