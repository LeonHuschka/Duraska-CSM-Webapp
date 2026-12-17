-- Only the server may change the plan or record approval.
create table public.auto_cut_reviews (
  request_id uuid primary key references public.content_requests(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  locked_until timestamptz not null default now(),
  state jsonb not null default '{}'::jsonb
);
alter table public.auto_cut_reviews enable row level security;
revoke all on public.auto_cut_reviews from anon, authenticated;
grant select, insert, update, delete on public.auto_cut_reviews to service_role;
