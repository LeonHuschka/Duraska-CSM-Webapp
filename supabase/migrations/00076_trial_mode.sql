-- A winner is worked as Trial-Maxxing (three rounds) or as new versions:
-- one row of boxes, each a new idea the team writes out. Versions keep
-- their boxes in the outfit row and never advance.
alter table public.trials add column if not exists mode text not null default 'maxxing';
alter table public.trials drop constraint if exists trials_mode_check;
alter table public.trials add constraint trials_mode_check check (mode in ('maxxing', 'versions'));
