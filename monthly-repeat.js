import KoreanLunarCalendar from 'korean-lunar-calendar';

// Month boundaries are represented by UTC day numbers. Lunar months, including
// intercalary months, are physical months rather than Gregorian month offsets.
const DAY = 86400000;
const num = iso => Date.parse(iso + 'T00:00:00Z') / DAY;
const iso = n => new Date(n * DAY).toISOString().slice(0,10);
const lunarMonths = new Map(), spans = new Map();
function memo(cache, key, calculate) {
  if (cache.has(key)) return cache.get(key);
  const value = calculate();
  if (cache.size >= 4096) cache.clear();
  cache.set(key,value);
  return value;
}
function monthOf(n,lunar) {
  const d = new Date(n * DAY);
  if (!lunar) return n - d.getUTCDate() + 1;
  return memo(lunarMonths,n,()=>{
    const c = new KoreanLunarCalendar();
    if (!c.setSolarDate(d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate())) return null;
    return n - c.getLunarCalendar().day + 1;
  });
}
function shift(first,offset,lunar) {
  if (!lunar) {
    const d = new Date(first * DAY);
    d.setUTCMonth(d.getUTCMonth()+offset,1);
    return d.getTime()/DAY;
  }
  while (offset && first !== null) {
    first = monthOf(first + (offset>0 ? 30 : -1),true);
    offset -= Math.sign(offset);
  }
  return first;
}
function distance(a,b,lunar) {
  if (!lunar) {
    const x=new Date(a*DAY),y=new Date(b*DAY);
    return 12*(y.getUTCFullYear()-x.getUTCFullYear())+y.getUTCMonth()-x.getUTCMonth();
  }
  return memo(spans,a+':'+b,()=>{
    let count=0;
    while(a!==null && a<b) { a=shift(a,1,true); count++; }
    return a===b ? count : null;
  });
}
// Return real solar endpoints for the occurrence covering selected; in dueOnly
// mode require the due endpoint itself, even for overlapping ranges.
export function monthlyOccurrence(task,selected,dueOnly=false) {
  const {start_date:start,due_date:due,is_lunar:lunar}=task;
  if ((!start && !due) || (dueOnly && !due) || selected < (start || due)) return null;
  const target=num(selected), targetMonth=monthOf(target,lunar);
  const a=num(start || due), b=num(due || start);
  const aMonth=monthOf(a,lunar), bMonth=monthOf(b,lunar);
  if ([targetMonth,aMonth,bMonth].includes(null)) return null;
  const span=distance(aMonth,bMonth,lunar);
  if(span===null || span<0) return null;
  let first=dueOnly ? shift(targetMonth,-span,lunar) : targetMonth;
  for(let i=0;first!==null && first>=aMonth && i<=span;i++,first=shift(first,-1,lunar)) {
    const last=shift(first,span,lunar);
    if(last!==null) {
      const s=first+(a-aMonth), e=last+(b-bMonth);
      if(s<=target && target<=e && (!dueOnly || target===e) &&
         monthOf(s,lunar)===first && monthOf(e,lunar)===last)
        return {start:start?iso(s):null,due:due?iso(e):null};
    }
    if(dueOnly) break;
  }
  return null;
}
