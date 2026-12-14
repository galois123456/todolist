import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createClient} from '@supabase/supabase-js';
import {taskOnDay,resolveDate,validateTaskDates} from '../calendar-dates.js';
import {nextMonthlyDates,endpointLeap} from '../monthly-repeat.js';
import {dueInPeriod} from '../task-filters.js';
const monthly=(start_date,due_date)=>({id:'a',user_id:'owner',title:'월말',category_id:'class',completed:false,
  updated_at:'2026-12-01T12:00:00.000Z',monthly_repeat:true,start_date,due_date});
test('완료한 회차 이전은 사라지고 다음 회차부터 마감 필터와 달력에 표시',()=>{
  const t=monthly(null,'2026-12-14');
  Object.assign(t,nextMonthlyDates(t,'2026-12-14'));
  assert.equal(t.due_date,'2027-01-14');assert.equal(t.completed,false);
  assert.ok(!taskOnDay(t,'2026-12-14'));assert.ok(!dueInPeriod(t,'month','2026-12-15'));
  assert.ok(taskOnDay(t,'2027-01-14'));assert.ok(dueInPeriod(t,'today','2027-02-14'));
});
test('일찍 완료·밀린 일정·31일·윤년·기간·지원 범위 끝',()=>{
  assert.equal(nextMonthlyDates(monthly('2027-01-31',null),'2026-12-10').start_date,'2027-03-31');
  assert.equal(nextMonthlyDates(monthly(null,'2023-01-29'),'2028-01-31').due_date,'2028-02-29');
  assert.equal(nextMonthlyDates(monthly(null,'2025-01-10'),'2026-12-14').due_date,'2027-01-10');
  const t=monthly('2026-12-31','2027-01-02');
  Object.assign(t,nextMonthlyDates(t,'2027-01-01'));
  assert.equal(t.start_date,'2027-01-31'); assert.equal(t.due_date,'2027-02-02');
  assert.equal(nextMonthlyDates(t,'2027-02-02').start_date,'2027-03-31');
  assert.throws(()=>nextMonthlyDates(monthly(null,'9999-12-01'),'2026-01-01'),/유지/);
});
test('음력 기간의 평달→윤달→평달 이동과 재저장 시 두 끝 날짜 보존',()=>{
  const sol=(value,leap=false)=>resolveDate('2025-'+value,true,leap);
  const t={...monthly(sol('05-20'),sol('06-02')),is_lunar:true,lunar_start:'2025-05-20',lunar_due:'2025-06-02'};
  for(const [start,due,a,b] of [[sol('06-20'),sol('06-02',true),false,true],
    [sol('06-20',true),sol('07-02'),true,false],[sol('07-20'),sol('08-02'),false,false]]) {
    Object.assign(t,nextMonthlyDates(t,t.due_date));
    assert.equal(endpointLeap(t,'start'),a);assert.equal(endpointLeap(t,'due'),b);
    assert.deepEqual(validateTaskDates(t),{start,due});
    assert.deepEqual(validateTaskDates({...t,start_date:null,due_date:null},t),{start,due});
  }
});

const source=readFileSync(new URL('../src.js',import.meta.url),'utf8');
const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const actions=part('async function toggleTask','function renderCalendar()')+
  part('async function submitTask','function renderCategories()');
function setup(edit=false) {
  const t=monthly(null,'2026-12-14');
  const state={user:{id:'owner'},tasks:[t],editId:edit?'a':null,editUpdatedAt:t.updated_at};
  const requests=[],notices=[],nodes={completeTask:{},taskForm:{reportValidity:()=>true},deleteTask:{},taskError:{}};
  const fake={conflict:false,accept:true};
  const db=createClient('https://test.supabase.co','test-key',{auth:{persistSession:false},global:{fetch:async (url,options)=>{
    const payload=options.body ? JSON.parse(options.body) : null;
    requests.push({method:options.method,params:new URL(url).searchParams,payload});
    const data=options.method==='DELETE'?{id:'a'}:fake.conflict?[]:[{id:'a',updated_at:payload.updated_at}];
    return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
  }}});
  const ctx={state,db,nextMonthlyDates,taskOnDay,$:id=>nodes[id],localDate:()=> '2026-12-14',
    checked:r=>{if(r.error)throw r.error;return r.data;},busy:v=>{state.loading=v;},
    readTaskForm:()=>({title:'변경',note:'수정',category_id:'class',monthly_repeat:true,due_date:'2026-12-14',due_time:'16:30'}),
    attachments:{read:()=>({links:[{url:'https://example.org'}],photos:[]})},
    showNotice:m=>notices.push(m),renderAll(){},switchView:view=>{state.view=view;},
    confirm:msg=>{fake.prompt=msg;return fake.accept;},errorText:e=>e.message,prepareTask:()=>{state.editId=null;}};
  vm.createContext(ctx);vm.runInContext(actions,ctx);
  return {ctx,fake,nodes,requests,t,state,notices};
}
test('목록 완료 두 번 클릭: 소유자·수정 시각을 확인해 단 한 번 갱신하고 첨부는 건드리지 않음',async()=>{
  const {ctx,requests,t,state}=setup();
  await Promise.all([ctx.toggleTask('a',{}),ctx.toggleTask('a',{})]);
  assert.equal(requests.length,1);
  const {params,payload,method}=requests[0];
  assert.equal(method,'PATCH');assert.equal(params.get('id'),'eq.a');assert.equal(params.get('user_id'),'eq.owner');
  assert.equal(params.get('completed'),'eq.false');assert.equal(params.get('updated_at'),'eq.2026-12-01T12:00:00.000Z');
  assert.equal(payload.completed,false);assert.equal(payload.due_date,'2027-01-14');assert.ok(!('attachments' in payload));
  assert.equal(t.due_date,'2027-01-14');assert.equal(state.tasks.length,1);
});
test('수정 화면 완료는 편집 내용, 시간, 첨부와 다음 회차를 한 번에 저장',async()=>{
  const {nodes,requests,t,state}=setup(true);
  await nodes.completeTask.onclick({preventDefault(){}});
  assert.equal(requests.length,1);assert.equal(requests[0].payload.attachments.links.length,1);
  assert.equal(t.note,'수정');assert.equal(t.due_time,'16:30');assert.equal(t.completed,false);
  assert.equal(t.due_date,'2027-01-14');assert.equal(state.view,'list');
});
test('다른 기기에서 이미 변경된 경우 로컬 날짜를 넘기거나 완료로 표시하지 않음',async()=>{
  const {ctx,fake,t,notices}=setup();fake.conflict=true;
  await ctx.toggleTask('a',{});
  assert.match(notices[0],/새로고침/);assert.equal(t.due_date,'2026-12-14');assert.equal(t.completed,false);
});
test('삭제 취소 시 변경 없음, 확인하면 반복 원본 하나만 삭제',async()=>{
  const {nodes,requests,state,fake}=setup(true);fake.accept=false;
  await nodes.deleteTask.onclick();assert.match(fake.prompt,/모든 반복/);assert.equal(requests.length,0);
  fake.accept=true;await nodes.deleteTask.onclick();
  assert.equal(requests.length,1);assert.equal(requests[0].method,'DELETE');
  assert.equal(requests[0].params.get('user_id'),'eq.owner');assert.equal(state.tasks.length,0);
});
test('미래 회차를 직접 열어 앞선 회차까지 넘길 때는 확인 후에만 반영',async()=>{
  const {nodes,requests,state,fake,t}=setup(true);
  state.editOccurrence='2027-02-14';fake.accept=false;
  await nodes.completeTask.onclick({preventDefault(){}});
  assert.match(fake.prompt,/2027-03-14/);assert.equal(requests.length,0);
  fake.accept=true;await nodes.completeTask.onclick({preventDefault(){}});
  assert.equal(t.due_date,'2027-03-14');assert.equal(requests.length,1);
});
