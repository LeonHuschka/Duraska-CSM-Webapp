-- A job meant for TikTok. Only the team sees it: the model shoots it like
-- any other reel, and nothing she is shown says TikTok.
alter table public.content_requests
  add column if not exists is_tiktok boolean not null default false;
