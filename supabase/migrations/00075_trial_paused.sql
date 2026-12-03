-- Trial-Maxxing: a winner can be paused. A paused trial keeps its boxes and
-- takes but is out of SHOOTING and the dashboard until it is resumed.
alter table public.trials drop constraint if exists trials_status_check;
alter table public.trials add constraint trials_status_check
  check (status in ('active', 'paused', 'done', 'archived', 'proposed', 'replaced', 'dismissed'));
