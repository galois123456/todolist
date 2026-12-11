-- ver1.49 → ver1.50. 앱 배포 전 한 번 실행하세요. 기존 일정은 그대로 유지됩니다.
begin;
alter table public.todo_tasks add column if not exists monthly_repeat boolean not null default false;
alter table public.todo_tasks drop constraint if exists todo_tasks_monthly_repeat_valid;
alter table public.todo_tasks add constraint todo_tasks_monthly_repeat_valid check (
  not monthly_repeat or (not yearly_repeat and (start_date is not null or due_date is not null))
);
notify pgrst, 'reload schema';
commit;
