// Read only database keys, not task attachments or timetable text. A stable cursor
// avoids offset shifts and respects smaller PostgREST row caps.
async function snapshot(page, isCurrent) {
  const rows = [];
  let maxPage = 1;
  while (isCurrent()) {
    const { data, error } = await page(rows.at(-1));
    if (!isCurrent()) return null;
    if (error) throw error;
    if (!data.length) return { rows, maxPage };
    maxPage = Math.max(maxPage, data.length);
    rows.push(...data);
  }
  return null;
}

// Each action supplies its own table-specific read and delete. There is no
// combined/fallback action; the other data source is not even queried.
async function clearSnapshot({isCurrent, ask, onDeleted}, {page, prompt, remove, batchLimit}) {
  const target = await snapshot(page, isCurrent);
  if (!target || !isCurrent()) return null;
  const total = target.rows.length;
  if (!total) return {total, deleted:0};
  if (!ask(prompt(target.rows))) return null;
  const size = Math.min(batchLimit, target.maxPage);
  let deleted = 0;
  for (let i=0; i<total; i+=size) {
    if (!isCurrent()) return null;
    const {data, error} = await remove(target.rows.slice(i, i+size));
    if (!isCurrent()) return null;
    if (error) throw error;
    onDeleted(data);
    deleted += data.length;
  }
  return {total, deleted};
}

export async function clearCompletedTasks({db, owner, getVisibleIds, ...control}) {
  if (!owner || !control.isCurrent()) return null;
  const ownedCompleted = q => q.eq('user_id', owner).eq('completed', true);
  return clearSnapshot(control, {
    batchLimit:80,
    page(last) {
      const q = ownedCompleted(db.from('todo_tasks').select('id')).order('id').limit(500);
      return last ? q.gt('id', last.id) : q;
    },
    prompt(rows) {
      const visible = getVisibleIds(), shown = rows.filter(r => visible.has(r.id)).length;
      const hidden = shown < rows.length ? `\n현재 목록에 보이는 ${shown}건, 보이지 않는 ${rows.length-shown}건이 포함됩니다.` : '';
      return `완료한 일정 ${rows.length}건을 모두 삭제할까요?${hidden}\n\n첨부한 링크·사진도 함께 삭제되며, 되돌릴 수 없습니다. 진행 중인 일정과 시간표는 그대로 남습니다.`;
    },
    remove: rows => ownedCompleted(db.from('todo_tasks').delete()).in('id', rows.map(r=>r.id)).select('id')
  });
}

export async function clearPastTimetableDetails({db, owner, today, ...control}) {
  if (!owner || !control.isCurrent()) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('기준 날짜를 확인하세요.');
  const ownedPast = q => q.eq('user_id', owner).lt('entry_date', today).neq('body', '');
  return clearSnapshot(control, {
    batchLimit:16,
    page(last) {
      const q = ownedPast(db.from('todo_timetable_details').select('row_id,entry_date,updated_at')).order('entry_date').order('row_id').limit(500);
      return last ? q.or(`entry_date.gt.${last.entry_date},and(entry_date.eq.${last.entry_date},row_id.gt.${last.row_id})`) : q;
    },
    prompt: rows => `모든 시간표에서 지난 세부사항 ${rows.length}건을 삭제할까요?\n대상: ${today} 이전 날짜의 시간표 칸 (현재 필터와 관계없이 적용)\n\n오늘·이후의 세부사항과 매주 반복되는 기본 시간표, 일반 일정은 그대로 남습니다. 삭제 후에는 되돌릴 수 없습니다.`,
    // Match the exact date/period AND the version read before confirmation.
    remove: rows => ownedPast(db.from('todo_timetable_details').delete()).or(rows.map(r =>
      `and(row_id.eq.${r.row_id},entry_date.eq.${r.entry_date},updated_at.eq.${r.updated_at})`
    ).join(',')).select('row_id,entry_date')
  });
}
