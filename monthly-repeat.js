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
function monthlyPattern(task) {
  const {start_date:start,due_date:due,is_lunar:lunar}=task;
  if(!start && !due) return null;
  const a=num(start || due), b=num(due || start);
  if(!Number.isFinite(a) || !Number.isFinite(b) || b<a) return null;
  const aMonth=monthOf(a,lunar), bMonth=monthOf(b,lunar);
  if (aMonth===null || bMonth===null) return null;
  const span=distance(aMonth,bMonth,lunar);
  if(span===null || span<0) return null;
  function occurrence(first) {
    const last=shift(first,span,lunar);
    if(last===null) return null;
    const s=first+(a-aMonth), e=last+(b-bMonth);
    if(monthOf(s,lunar)!==first || monthOf(e,lunar)!==last) return null;
    return {start:start?iso(s):null,due:due?iso(e):null};
  }
  return {aMonth,span,occurrence};
}

// Return real solar endpoints for the occurrence covering selected; in dueOnly
// mode require the due endpoint itself, even for overlapping ranges.
export function monthlyOccurrence(task,selected,dueOnly=false) {
  const {start_date:start,due_date:due,is_lunar:lunar}=task;
  if ((dueOnly && !due) || selected < (start || due)) return null;
  const pattern=monthlyPattern(task);
  if (!pattern) return null;
  const {aMonth,span,occurrence}=pattern;
  const targetMonth=monthOf(num(selected),lunar);
  if(targetMonth===null) return null;
  let first=dueOnly ? shift(targetMonth,-span,lunar) : targetMonth;
  for(let i=0;first!==null && first>=aMonth && i<=span;i++,first=shift(first,-1,lunar)) {
    const dates=occurrence(first);
    if(dates && (dates.start || dates.due)<=selected && selected<=(dates.due || dates.start)
      && (!dueOnly || dates.due===selected)) return dates;
    if(dueOnly) break;
  }
  return null;
}

function lunarParts(solar) {
  if(!solar) return null;
  const c=new KoreanLunarCalendar();
  if(!c.setSolarDate(...solar.split('-').map(Number))) throw new Error('음력 변환 범위를 벗어났습니다.');
  const {year,month,day,intercalation}=c.getLunarCalendar();
  return {date:[year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-'),leap:intercalation};
}

// The original schema stores one leap flag. In a range spanning a leap
// month, the stored solar endpoints identify which side is intercalary.
export function endpointLeap(task,side) {
  if(!task.lunar_leap) return false;
  if(!task.monthly_repeat || !task.is_lunar || !task[side+'_date']) return true;
  const part=lunarParts(task[side+'_date']);
  return part.date===task['lunar_'+side] ? part.leap : true;
}

export function nextMonthlyDates(task,through) {
  const pattern=monthlyPattern(task);
  if(!pattern || !task.monthly_repeat) throw new Error('매달 반복할 날짜를 확인하세요.');
  const lunar=task.is_lunar;
  const cutoff=num(through);
  const current=monthOf(cutoff,lunar);
  const limit=num(lunar?'2050-12-31':'9999-12-31');
  // Always advance at least once, even for early completion. Skip elapsed
  // occurrences and invalid dates without drifting to a different day.
  let first=current===null ? null : current>pattern.aMonth ? current : shift(pattern.aMonth,1,lunar);
  for(; first!==null && first<=limit; first=shift(first,1,lunar)) {
    const dates=pattern.occurrence(first);
    if(!dates || num(dates.start || dates.due)<=cutoff) continue;
    if((dates.due || dates.start).length!==10) break;
    const a=lunar && lunarParts(dates.start), b=lunar && lunarParts(dates.due);
    return {start_date:dates.start,due_date:dates.due,lunar_start:a?.date??null,
      lunar_due:b?.date??null,lunar_leap:!!(a?.leap||b?.leap),completed:false};
  }
  throw new Error('지원 범위 안에 다음 반복 날짜가 없습니다. 기존 일정은 유지됩니다.');
}
