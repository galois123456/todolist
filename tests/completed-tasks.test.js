import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { createClient } from '@supabase/supabase-js';
import { clearCompletedTasks } from '../completed-tasks.js';

const task = (id, completed = true, user_id = 'owner') => ({ id, completed, user_id, title: id, priority: 'medium', category_id: 'school' });
const today = '2026-12-01';
const detail = (row_id, entry_date, user_id='owner', body='세부사항') => ({row_id,entry_date,user_id,body,updated_at:'2026-11-01T00:01:02.123456+00:00'});
// Use the installed Supabase query builder with a memory-only HTTP transport.
function fixture(rows, cap = 1000, details = []) {
  const requests = [], notices = [], acknowledged = [];
  const f = { rows, details, requests, notices, acknowledged, deletedDetails:[], current: true, accept: true };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = async (input, init) => {
    const url = new URL(input), p = url.searchParams, method = init.method;
    requests.push({ method, path: url.pathname, p });
    if (f.fail?.(method,url.pathname)) return json({message: '테스트 오류'}, 400);
    if (url.pathname === '/rest/v1/todo_timetable_details') {
      if (!['row_id,entry_date,updated_at','row_id,entry_date'].includes(p.get('select'))) return json({message:'잘못된 시간표 조회'},400);
      const own=p.get('user_id'), before=p.get('entry_date'), nonempty=p.get('body');
      let matched=f.details.filter(r=>(!own || own==='eq.'+r.user_id) && (!before || r.entry_date < before.slice(3)) && (!nonempty || r.body!==''));
      const clause=p.get('or');
      if (method==='GET') {
        if(clause){
          const m=clause.match(/^\(entry_date\.gt\.([^,]+),and\(entry_date\.eq\.([^,]+),row_id\.gt\.([^)]+)\)\)$/);
          if (!m) return json({message:'잘못된 시간표 커서'},400);
          matched=matched.filter(r=>r.entry_date>m[1] || (r.entry_date===m[2] && r.row_id>m[3]));
        }
        matched.sort((a,b)=>a.entry_date.localeCompare(b.entry_date)||a.row_id.localeCompare(b.row_id));
        matched=matched.slice(0,Number(p.get('limit')));
      } else if(method==='DELETE'){
        if (!clause) return json({message:'삭제 키 없음'},400);
        const keys=Array.from(clause.matchAll(/and\(row_id\.eq\.([^,]+),entry_date\.eq\.([^,]+),updated_at\.eq\.([^)]+)\)/g));
        matched=matched.filter(r=>keys.some(k=>k[1]===r.row_id && k[2]===r.entry_date && k[3]===r.updated_at));
        f.details=f.details.filter(r=>!matched.includes(r));
      }
      return json(matched.slice(0,cap).map(r=>Object.fromEntries(p.get('select').split(',').map(k=>[k,r[k]]))));
    }
    if (url.pathname !== '/rest/v1/todo_tasks' || p.get('select') !== 'id') return json({message: '잘못된 조회 대상'}, 400);
    const own = p.get('user_id'), done = p.get('completed');
    let matched = f.rows.filter(r => (!own || own === 'eq.' + r.user_id) && (!done || done === 'eq.' + r.completed));
    const idFilter = p.get('id');
    if (method === 'GET') {
      if (idFilter) matched = matched.filter(r => r.id > idFilter.slice(3));
      matched = matched.sort((a,b) => a.id.localeCompare(b.id)).slice(0, Number(p.get('limit')));
    } else if (method === 'DELETE') {
      if (!idFilter?.startsWith('in.(')) return json({message:'삭제 대상 ID 없음'}, 400);
      const ids = new Set(idFilter.slice(4, -1).split(','));
      matched = matched.filter(r => ids.has(r.id));
      f.rows = f.rows.filter(r => !matched.includes(r));
    }
    return json(matched.slice(0, cap).map(r => ({id:r.id})));
  };
  f.db = createClient('https://example.invalid', 'test-anon-key', {global:{fetch},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  f.run = (opts={}) => clearCompletedTasks({ db:f.db, owner:'owner',today, getVisibleIds:()=>new Set(['a']), isCurrent:()=>f.current,
    ask:msg=>{notices.push(msg);return f.accept;}, onDeleted:(kind,rows)=>kind==='tasks'?acknowledged.push(...rows.map(r=>r.id)):f.deletedDetails.push(...rows), ...opts });
  return f;
}

test('필터 밖의 건수와 첨부 삭제를 알리고 취소 시 DELETE 요청을 보내지 않는다', async () => {
  const f = fixture([task('a'),task('b'),task('c',false),task('other',true,'else')],100,[detail('r','2026-11-30')]);
  f.accept = false;
  assert.equal(await f.run(), null);
  assert.match(f.notices[0], /완료한 일정 2건/);
  assert.match(f.notices[0], /보이는 1건, 보이지 않는 1건/);
  assert.match(f.notices[0], /지난 시간표 세부사항 1건/);assert.equal(f.details.length,1);
  assert.match(f.notices[0], /링크·사진.*되돌릴 수 없습니다/);
  assert.ok(f.requests.every(r => r.method === 'GET')); assert.equal(f.rows.length, 4);
});
test('확인한 계정의 완료 일정만 삭제하고, 확인 뒤 완료·되돌리기한 일정은 건드리지 않는다', async () => {
  const f = fixture([task('a'),task('b'),task('c',false),task('d',false),task('other',true,'else')]);
  const result=await f.run({ask:()=>{f.rows[1].completed=false;f.rows[2].completed=true;return true;}});
  assert.deepEqual(result,{total:{tasks:2,details:0},deleted:{tasks:1,details:0}}); assert.deepEqual(f.acknowledged,['a']);
  assert.deepEqual(f.rows.map(r=>r.id),['b','c','d','other']);
  for (const {path,p} of f.requests) {
    assert.equal(p.get('user_id'),'eq.owner');
    if(path==='/rest/v1/todo_tasks')assert.equal(p.get('completed'),'eq.true');
    else {assert.equal(path,'/rest/v1/todo_timetable_details');assert.equal(p.get('entry_date'),'lt.'+today);assert.equal(p.get('body'),'neq.');}
  }
});
test('페이지 제한보다 많은 일정을 빠짐없이 조회하고 작은 단위로 삭제한다', async () => {
  const f=fixture(Array.from({length:613},(_,i)=>task('t'+String(i).padStart(4,'0'))),51);
  assert.deepEqual(await f.run(),{total:{tasks:613,details:0},deleted:{tasks:613,details:0}});assert.equal(f.rows.length,0);
  assert.equal(new Set(f.acknowledged).size,613);
  assert.ok(f.requests.filter(r=>r.method==='DELETE').every(r=>r.p.get('id').split(',').length<=51));
});
test('빈 목록·로그아웃이면 묻지 않고, 삭제 도중 계정 전환 시 다음 요청을 중단한다', async () => {
  const f=fixture([task('a',false)]);
  assert.equal(await f.run({owner:null}),null);assert.equal(f.requests.length,0);
  assert.deepEqual(await f.run(),{total:{tasks:0,details:0},deleted:{tasks:0,details:0}});assert.equal(f.notices.length,0);
  const g=fixture([task('a'),task('b')],1);
  assert.equal(await g.run({onDeleted:()=>{g.current=false;}}),null);
  assert.deepEqual(g.rows.map(r=>r.id),['b']);
});
test('조회 실패는 삭제하지 않고, 일부 요청 실패 후에는 서버에 남은 일정만 다시 확인한다', async () => {
  const f=fixture([task('a'),task('b'),task('c')],1);
  f.fail=m=>m==='GET'; await assert.rejects(f.run(),e=>e.message==='테스트 오류');assert.equal(f.notices.length,0);
  let n=0; f.fail=m=>m==='DELETE' && ++n===2;
  await assert.rejects(f.run(),e=>e.message==='테스트 오류');
  assert.deepEqual(f.acknowledged,['a']); assert.deepEqual(f.rows.map(r=>r.id),['b','c']);
  f.fail=null;
  assert.deepEqual(await f.run(),{total:{tasks:2,details:0},deleted:{tasks:2,details:0}}); assert.match(f.notices.at(-1),/완료한 일정 2건/);
});

test('모든 시간표의 어제까지 기록만 정리하고 오늘·미래·다른 계정·빈칸·변경된 기록을 보존한다', async () => {
  const f=fixture([task('a'),task('late',false)],100,[
    detail('r1','2026-11-30'),detail('r2','2025-01-02'),detail('r1',today),detail('r2','2027-01-01'),
    detail('r1','2026-11-30','other'),detail('r-empty','2026-11-29','owner',''),detail('r3','2026-11-20')]);
  const result=await f.run({ask:msg=>{
    assert.match(msg,/완료한 일정 1건/);assert.match(msg,/지난 시간표 세부사항 3건.*2026-12-01 이전/);
    f.details.at(-1).updated_at='2026-12-01T02:01:02.123456+00:00'; // A different device edited it.
    f.details.push(detail('r1','2025-01-02'),detail('r2','2026-11-30')); // cross-pairs not confirmed
    return true;
  }});
  assert.deepEqual(result,{total:{tasks:1,details:3},deleted:{tasks:1,details:2}});
  assert.equal(f.details.length,7);assert.deepEqual(f.rows.map(r=>r.id),['late']);
  for(const r of f.requests.filter(r=>r.method==='DELETE')) {
    assert.equal(r.p.get('user_id'),'eq.owner');
    if(r.path.endsWith('details'))assert.equal(r.p.get('entry_date'),'lt.'+today);
    else assert.equal(r.path,'/rest/v1/todo_tasks');
  }
});
test('완료 일정 0건이어도 같은 날짜·다른 교시와 같은 교시·다른 날짜를 빠짐없이 정리한다', async () => {
  const rows=Array.from({length:68},(_,i)=>detail('r'+String(i%17).padStart(3,'0'),'2026-11-'+String(1+Math.floor(i/17)).padStart(2,'0')));
  const f=fixture([],9,rows.reverse());const result=await f.run();
  assert.deepEqual(result.deleted,{tasks:0,details:68});assert.equal(f.details.length,0);
  assert.match(f.notices[0],/완료한 일정 0건/);assert.ok(f.requests.filter(r=>r.method==='DELETE').every(r=>r.path.endsWith('details')));
});
test('시간표 조회 오류 시 어떤 일정도 삭제하지 않고, 삭제 도중 오류면 확인된 결과로만 재시도한다', async () => {
  const f=fixture([task('a')],100,[detail('r','2026-11-30')]);
  f.fail=(m,p)=>m==='GET' && p.endsWith('details');
  await assert.rejects(f.run(),e=>e.message==='테스트 오류');assert.equal(f.notices.length,0);assert.equal(f.rows.length,1);
  f.fail=(m,p)=>m==='DELETE' && p.endsWith('details');
  await assert.rejects(f.run(),e=>e.message==='테스트 오류');assert.equal(f.rows.length,0);assert.equal(f.details.length,1);
  f.fail=null;assert.deepEqual((await f.run()).deleted,{tasks:0,details:1});
});

const source=readFileSync(new URL('../src.js',import.meta.url),'utf8');
const render=source.slice(source.indexOf('function renderTasks()'),source.indexOf("['search', 'statusFilter'"));
const bulk=source.slice(source.indexOf('// 완료 일정 삭제'),source.indexOf("$('taskList').addEventListener('click', async e",source.indexOf('// 완료 일정 삭제')));
function screen(rows,details=[]) {
  const fixtureDb=fixture(rows,100,details), dom=new JSDOM(readFileSync(new URL('../index.html',import.meta.url),'utf8'));
  const $=id=>dom.window.document.getElementById(id);
  const state={user:{id:'owner'},tasks:[...rows],categories:[],editId:null}, notices=[], asks=[];
  const forgotten=[];
  const ctx={ $,state,db:fixtureDb.db,clearCompletedTasks,window:{confirm:msg=>{asks.push(msg);return true;}},
    timetable:{render(){},forgetDetails:rows=>forgotten.push(['week',rows])},
    timetableList:{render:()=>false,renderAll(){},refresh:async()=>true,forgetDetails:rows=>forgotten.push(['list',rows])},localDate:()=>today,compareTasks:()=>0,isOverdue:()=>false,
    categoryStyle:()=>'',categoryName:()=>'',priorityName:{medium:'보통'},taskDateLabel:()=>'',escapeHtml:String,
    prepareTask:()=>{state.editId=null;},errorText:e=>e.message,showNotice:(text,failed)=>notices.push({text,failed}) };
  ctx.renderAll=()=>vm.runInContext('renderTasks()',ctx);
  ctx.loadData=async()=>{state.tasks=[...fixtureDb.rows];ctx.renderAll();return true;};
  vm.createContext(ctx);vm.runInContext(render+bulk,ctx);ctx.renderAll();
  return {ctx,$,state,notices,asks,fixtureDb,forgotten,close:()=>dom.window.close()};
}
test('제목 오른쪽에 버튼이 하나만 있고, 연속 클릭도 한 번만 확인·삭제하며 편집 중인 삭제 일정은 닫힌다', async () => {
  const s=screen([task('a'),task('b'),task('c',false)],[detail('r','2026-11-10')]);
  try {
    const heading=s.$('taskList').querySelector('.completed-heading'),button=heading.querySelector('h3 + [data-clear-completed]');
    assert.equal(heading.firstElementChild.textContent,'완료한 일정');assert.equal(button.textContent,'전체 삭제');
    assert.equal(s.$('taskList').querySelectorAll('[data-clear-completed]').length,1);
    s.state.editId='a';button.click();assert.equal(button.disabled,true);button.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(s.asks.length,1);assert.equal(s.state.completedDelete,null);assert.equal(s.state.editId,null);
    assert.equal(s.$('taskList').querySelector('.completed-section .task-card'),null);
    assert.ok(s.$('taskList').querySelector('[data-clear-completed]'));assert.equal(s.forgotten.length,2);
    assert.equal(s.$('taskList').querySelector('[data-edit]').dataset.edit,'c');
    assert.match(s.notices.at(-1).text,/완료한 일정 2건과 지난 시간표 세부사항 1건을 삭제/);
  } finally {s.close();}
});
test('취소 시 필터와 편집 중인 일정은 유지되고 전체 삭제 버튼을 다시 사용할 수 있다', async () => {
  const s=screen([task('a'),task('b')]);
  try {
    s.$('search').value='a';s.ctx.renderAll();s.state.editId='b';
    let prompt;s.ctx.window.confirm=msg=>{prompt=msg;return false;};
    const button=s.$('taskList').querySelector('[data-clear-completed]');await s.ctx.deleteAllCompleted(button);
    assert.match(prompt,/보이는 1건, 보이지 않는 1건/);
    assert.equal(button.disabled,false);assert.equal(s.state.editId,'b');assert.equal(s.$('search').value,'a');
    assert.equal(s.fixtureDb.rows.length,2);assert.equal(s.notices.length,0);
  } finally {s.close();}
});
