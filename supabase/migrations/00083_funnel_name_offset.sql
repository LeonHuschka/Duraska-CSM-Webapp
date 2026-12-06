-- Page 2: the name and what is under it, moved as one, in pixels (positive
-- is down, negative up; 0 sits where it always did).
alter table public.funnel_pages add column if not exists open_name_offset smallint not null default 0;
