import test from 'node:test';
import assert from 'node:assert/strict';
import { taskOnDay, resolveDate, validateTaskDates } from '../calendar-dates.js';
import { dueInPeriod } from '../task-filters.js';
import { shareText } from '../schedule-share.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const task=(start_date,due_date,extra={})=>({monthly_repeat:true,start_date,due_date,...extra});
test('시작 또는 마감 하나만 지정한 월 반복은 첫 회차부터 매월 하루',()=>{
  for(const t of [task(null,'2026-12-15'),task('2026-12-15',null)]) {
    for(const day of ['2026-11-15','2026-12-14','2027-01-16']) assert.equal(taskOnDay(t,day),false);
    for(const day of ['2026-12-15','2027-01-15','2030-07-15']) assert.ok(taskOnDay(t,day));
    assert.equal(dueInPeriod(t,'today','2027-01-15'),!!t.due_date);
  }
});
test('말일을 넘기거나 당기지 않으며 윤년 2월 29일은 표시',()=>{
  const t=task(null,'2026-01-31');
  for(const day of ['2026-02-28','2026-03-01','2026-04-30']) assert.ok(!taskOnDay(t,day));
  assert.ok(taskOnDay(t,'2026-03-31'));
  assert.ok(taskOnDay(task(null,'2025-01-29'),'2028-02-29'));
});
test('다음 달까지의 회차 및 공유 날짜·시간, 없는 시작일은 마감 집계에서도 제외',()=>{
  const t=task('2026-12-31','2027-01-02',{title:'정산',start_time:'08:30',due_time:'16:30'});
  assert.ok(taskOnDay(t,'2027-02-01'));
  assert.match(shareText(t,'2027-02-01'),/2027\. 1\. 31\.\(일\) 08:30 ~ 2027\. 2\. 2\.\(화\) 16:30/);
  assert.ok(dueInPeriod(t,'threeDays','2027-01-31'));
  assert.ok(!taskOnDay(t,'2027-03-02'));
  assert.ok(!dueInPeriod(t,'today','2027-03-02'));
});
test('음력은 양력 월이 아니라 실제 음력 월(평달·윤달)에 반복',()=>{
  const sol=(m,leap=false)=>resolveDate('2025-'+m+'-10',true,leap);
  const t=task(null,sol('06'),{is_lunar:true,lunar_due:'2025-06-10'});
  for(const d of [sol('06'),sol('06',true),sol('07')]) {
    assert.ok(taskOnDay(t,d)); assert.ok(dueInPeriod(t,'today',d));
  }
  const leapStart={...t,due_date:sol('06',true),lunar_leap:true};
  assert.ok(!taskOnDay(leapStart,sol('06')));
  assert.ok(taskOnDay(leapStart,sol('07')));
});
test('날짜 미정 및 중복 반복 거부, 기존 일반·매년 검증 유지',()=>{
  assert.throws(()=>validateTaskDates(task(null,null)),/시작일 또는 마감일/);
  assert.throws(()=>validateTaskDates(task(null,'2026-01-01',{yearly_repeat:true})),/하나만/);
});
test('실제 입력 폼에서 매달·매년 상호 전환 및 둘 다 해제',()=>{
  const dom=new JSDOM(readFileSync(new URL('../index.html',import.meta.url),'utf8'));
  const $=id=>dom.window.document.getElementById(id);
  const source=readFileSync(new URL('../src.js',import.meta.url),'utf8');
  vm.runInNewContext(source.slice(source.indexOf('function syncDateLimits()'),source.indexOf('// 캘린더 직접 이동')),{$});
  $('taskMonthly').click(); assert.ok($('taskMonthly').checked); assert.match($('dateHelp').textContent,/매달/);
  $('taskYearly').click(); assert.ok(!$('taskMonthly').checked);
  $('taskMonthly').click(); assert.ok(!$('taskYearly').checked);
  $('taskMonthly').click(); assert.ok(!$('taskMonthly').checked);
  dom.window.close();
});
