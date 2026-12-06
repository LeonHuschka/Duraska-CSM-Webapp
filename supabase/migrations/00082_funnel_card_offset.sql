-- Page 2: the space above the card (pixels; more moves it down), and how far
-- down page 2's header picture reaches (percent of the width; 100 is the
-- square under the name, more runs on behind the card with the fade).
alter table public.funnel_pages add column if not exists card_offset smallint not null default 14;
alter table public.funnel_pages add column if not exists open_cover_height smallint not null default 100;
