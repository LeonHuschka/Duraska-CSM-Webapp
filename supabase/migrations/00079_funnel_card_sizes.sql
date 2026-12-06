-- Set in the link editor: page 2's picture card height (percent of its
-- width; 80 is 5:4), the OnlyFans button's height in pixels, and how far up
-- the header picture the black fade reaches (percent of the picture).
alter table public.funnel_pages add column if not exists card_height smallint not null default 80;
alter table public.funnel_pages add column if not exists button_height smallint not null default 52;
alter table public.funnel_pages add column if not exists fade_height smallint not null default 55;
