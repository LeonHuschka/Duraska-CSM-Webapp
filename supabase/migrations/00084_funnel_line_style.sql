-- Page 2's line under the name: its size (px), weight (300–900), font (a key
-- the page knows: inter, serif, rounded, mono, script, condensed) and width
-- (percent of the page; the line wraps past it).
alter table public.funnel_pages add column if not exists open_line_size smallint not null default 14;
alter table public.funnel_pages add column if not exists open_line_weight smallint not null default 400;
alter table public.funnel_pages add column if not exists open_line_font text not null default 'inter';
alter table public.funnel_pages add column if not exists open_line_width smallint not null default 100;
