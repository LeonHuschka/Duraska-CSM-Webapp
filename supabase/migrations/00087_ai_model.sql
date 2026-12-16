-- An AI model beside the filmed ones: same dashboard, vault and planner,
-- but her reels are built from inspo links, notes and reference pictures.

alter table public.personas add column if not exists is_ai boolean not null default false;

-- The reference pictures: her, her truck, anything else a note may call for.
create table if not exists public.ai_refs (
  id uuid primary key default gen_random_uuid(),
  persona_id uuid not null references public.personas(id) on delete cascade,
  kind text not null check (kind in ('model', 'truck', 'other')),
  name text not null,
  file_path text not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_refs_persona on public.ai_refs (persona_id, position);

-- One reel on its way from the inspo to the vault.
create table if not exists public.ai_reels (
  id uuid primary key default gen_random_uuid(),
  persona_id uuid not null references public.personas(id) on delete cascade,
  link_id uuid unique references public.content_links(id) on delete set null,
  url text,
  source_path text not null,
  -- cutting → waiting (for notes) → planning → generating → editing → review → approved
  state text not null default 'cutting'
    check (state in ('cutting', 'waiting', 'planning', 'generating', 'editing', 'review', 'approved', 'failed', 'dismissed')),
  -- where a retry picks up again
  failed_step text,
  error text,
  brief text,
  -- what to change, while a rework runs; the earlier ones stay with their version
  feedback text,
  history jsonb not null default '[]'::jsonb,
  -- the inspo's cuts: [{ start, end, clip, frame }]
  cuts jsonb not null default '[]'::jsonb,
  audio text not null default 'inspo' check (audio in ('inspo', 'generated', 'none')),
  title text,
  version integer not null default 1,
  output_path text,
  cover_path text,
  request_id uuid references public.content_requests(id) on delete set null,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_reels_persona on public.ai_reels (persona_id, created_at desc);

-- The shots of one version, in order.
create table if not exists public.ai_shots (
  id uuid primary key default gen_random_uuid(),
  reel_id uuid not null references public.ai_reels(id) on delete cascade,
  version integer not null,
  position integer not null,
  -- source, cut, seconds, prompts, references, text: see src/lib/ai/plan.ts
  spec jsonb not null,
  image_sent_at timestamptz,
  image_task text,
  image_path text,
  video_token uuid not null default gen_random_uuid(),
  video_task text,
  video_path text,
  error text,
  created_at timestamptz not null default now(),
  unique (reel_id, version, position)
);

-- Members read; only the server writes, after checking who asks.
alter table public.ai_refs enable row level security;
alter table public.ai_reels enable row level security;
alter table public.ai_shots enable row level security;
create policy "ai_refs_select" on public.ai_refs for select to authenticated
  using (public.is_owner() or public.is_persona_member(persona_id));
create policy "ai_reels_select" on public.ai_reels for select to authenticated
  using (public.is_owner() or public.is_persona_member(persona_id));
create policy "ai_shots_select" on public.ai_shots for select to authenticated
  using (exists (
    select 1 from public.ai_reels r
    where r.id = ai_shots.reel_id and (public.is_owner() or public.is_persona_member(r.persona_id))
  ));

-- Is there anything to do? A new inspo of an AI model, notes for a waiting
-- reel, or a reel on its way. Asked every minute, so the app is only woken
-- when there is.
create or replace function public.ai_reels_due()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.ai_reels r
    left join public.content_links l on l.id = r.link_id
    where (r.locked_until is null or r.locked_until < now())
      and (r.state in ('cutting', 'planning', 'generating', 'editing')
        or (r.state = 'waiting' and (r.brief is not null or l.note is not null)))
  ) or exists (
    select 1 from public.content_links l
    join public.personas p on p.id = l.persona_id and p.is_ai
    where l.video_path like '%.mp4' and l.status = 'open'
      and not exists (select 1 from public.ai_reels r where r.link_id = l.id)
  );
$$;
revoke execute on function public.ai_reels_due() from public, anon, authenticated;

select cron.schedule(
  'ai-reels',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://csm-duraskastudios.space/api/cron/ai-reels',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-publish-secret', (select value from public.app_secrets where name = 'publish_cron')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 290000
  )
  where public.ai_reels_due();
  $$
);

-- The model herself, open to the owners of the existing one.
with lisa as (
  insert into public.personas (name, slug, brand_color, platforms, is_ai)
  values ('Lisa', 'lisa', '#f59e0b', '["instagram"]'::jsonb, true)
  on conflict (slug) do nothing
  returning id
)
insert into public.persona_members (persona_id, user_id, role)
select lisa.id, m.user_id, 'owner'
from lisa, public.persona_members m
join public.personas p on p.id = m.persona_id and p.slug = 'alva'
where m.role = 'owner';
