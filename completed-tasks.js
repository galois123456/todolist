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

export async function clearCompletedTasks({ db, owner, today, getVisibleIds, isCurrent, ask, onDeleted }) {
  if (!owner || !isCurrent()) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('기준 날짜를 확인하세요.');
  const ownedCompleted = q => q.eq('user_id', owner).eq('completed', true);
  const ownedPast = q => q.eq('user_id', owner).lt('entry_date', today).neq('body', '');
  const detailFields = 'row_id,entry_date,updated_at';
  const [tasks, details] = await Promise.all([
    snapshot(last => {
      const q = ownedCompleted(db.from('todo_tasks').select('id')).order('id').limit(500);
      return last ? q.gt('id', last.id) : q;
    }, isCurrent),
    snapshot(last => {
      const q = ownedPast(db.from('todo_timetable_details').select(detailFields)).order('entry_date').order('row_id').limit(500);
      // row_id and entry_date are typed database keys, not user-entered text.
      return last ? q.or(`entry_date.gt.${last.entry_date},and(entry_date.eq.${last.entry_date},row_id.gt.${last.row_id})`) : q;
    }, isCurrent)
  ]);
  if (!tasks || !details || !isCurrent()) return null;
  const total = { tasks: tasks.rows.length, details: details.rows.length };
  const deleted = { tasks: 0, details: 0 };
  if (!total.tasks && !total.details) return { total, deleted };
  const visibleIds = getVisibleIds();
  const shown = tasks.rows.filter(row => visibleIds.has(row.id)).length;
  const scope = shown < total.tasks ? ` (현재 목록에 보이는 ${shown}건, 보이지 않는 ${total.tasks - shown}건)` : '';
  const message = `다음 항목을 모두 삭제할까요?\n\n완료한 일정 ${total.tasks}건${scope}\n지난 시간표 세부사항 ${total.details}건 (모든 시간표 · ${today} 이전)\n\n기본 시간표와 오늘·이후의 세부사항은 남습니다. 일정에 첨부한 링크·사진도 함께 삭제되며, 되돌릴 수 없습니다.`;
  if (!ask(message)) return null;

  // Bounded URLs, exact confirmed keys, and status/date predicates on every DELETE.
  // If only some requests succeeded, the caller reconciles both lists before retry.
  for (const [kind, data, size, remove] of [
    ['tasks', tasks.rows, Math.min(80, tasks.maxPage), rows =>
      ownedCompleted(db.from('todo_tasks').delete()).in('id', rows.map(r=>r.id)).select('id')],
    ['details', details.rows, Math.min(16, details.maxPage), rows =>
      ownedPast(db.from('todo_timetable_details').delete()).or(rows.map(r =>
        `and(row_id.eq.${r.row_id},entry_date.eq.${r.entry_date},updated_at.eq.${r.updated_at})`
      ).join(',')).select('row_id,entry_date')]
  ]) {
    for (let i = 0; i < data.length; i += size) {
      if (!isCurrent()) return null;
      const result = await remove(data.slice(i, i + size));
      if (!isCurrent()) return null;
      if (result.error) throw result.error;
      onDeleted(kind, result.data);
      deleted[kind] += result.data.length;
    }
  }
  return { total, deleted };
}
