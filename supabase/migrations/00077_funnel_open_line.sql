-- Page 2: a line of its own under the name, where page 1 shows the handle.
-- "Available now" moved onto the card.
alter table public.funnel_pages add column if not exists open_line text not null default '';
