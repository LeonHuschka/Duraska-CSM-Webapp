-- The link pages' title (empty: the name) and page 2's Instagram and
-- Telegram circles, both set in the editor.
alter table public.funnel_pages add column if not exists page_title text not null default '';
alter table public.funnel_pages add column if not exists icon_size smallint not null default 37;
