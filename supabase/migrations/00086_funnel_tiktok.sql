-- The link page's TikTok icon: where it leads, or none.
alter table public.funnel_pages add column if not exists tiktok_url text;
