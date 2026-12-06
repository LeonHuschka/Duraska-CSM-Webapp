-- Where each header picture sits in its square, top to bottom, in percent
-- (50 is centred): page 1's header, and page 2's.
alter table public.funnel_pages add column if not exists cover_pos smallint not null default 50;
alter table public.funnel_pages add column if not exists open_cover_pos smallint not null default 50;
