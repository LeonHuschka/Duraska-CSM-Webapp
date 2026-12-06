-- Page 2's card: its size (percent of the page's width; the height follows
-- its own ratio, so the picture never stretches), where its picture sits top
-- to bottom (percent, 50 is centred), and how far the OnlyFans button sits
-- above the card's bottom edge (pixels).
alter table public.funnel_pages add column if not exists card_width smallint not null default 100;
alter table public.funnel_pages add column if not exists card_pos smallint not null default 50;
alter table public.funnel_pages add column if not exists button_offset smallint not null default 14;
