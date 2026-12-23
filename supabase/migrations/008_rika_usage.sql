-- Migration 008: Rika daily quota tracking
-- Stores one lightweight counter row per user per UTC day (zero chat content stored)

create table if not exists public.rika_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  usage_date date not null default (timezone('utc'::text, now())::date),
  request_count integer not null default 0 check (request_count >= 0),
  last_request_at timestamptz,
  updated_at timestamptz not null default timezone('utc'::text, now()),
  primary key (user_id, usage_date)
);

-- Ensure column exists if table was already created from an earlier version
alter table public.rika_usage
  add column if not exists last_request_at timestamptz;

create index if not exists idx_rika_usage_date on public.rika_usage (usage_date);

alter table public.rika_usage enable row level security;

-- Users may read only their own usage count; mutations go strictly through consume_rika_quota RPC
drop policy if exists "Users can view own rika usage" on public.rika_usage;
create policy "Users can view own rika usage"
  on public.rika_usage for select
  using (auth.uid() = user_id);

-- Atomic server-side quota + anti-spam cooldown check using caller's authenticated uid
drop function if exists public.consume_rika_quota(integer);
create or replace function public.consume_rika_quota(
  p_limit integer default 25,
  p_cooldown_seconds integer default 3
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_today date := (now() at time zone 'UTC')::date;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 500));
  v_cooldown integer := greatest(0, least(coalesce(p_cooldown_seconds, 3), 60));
  v_row public.rika_usage%rowtype;
  v_retry_after integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  insert into public.rika_usage (user_id, usage_date, request_count, last_request_at, updated_at)
  values (v_uid, v_today, 0, null, v_now)
  on conflict (user_id, usage_date) do nothing;

  select * into v_row
  from public.rika_usage
  where user_id = v_uid and usage_date = v_today
  for update;

  if v_cooldown > 0 and v_row.last_request_at is not null then
    v_retry_after := ceil(v_cooldown - extract(epoch from (v_now - v_row.last_request_at)))::integer;
    if v_retry_after > 0 then
      return jsonb_build_object(
        'allowed', false,
        'reason', 'cooldown',
        'retry_after', v_retry_after,
        'used', v_row.request_count,
        'limit', v_limit,
        'remaining', greatest(0, v_limit - v_row.request_count),
        'usage_date', v_today
      );
    end if;
  end if;

  if v_row.request_count >= v_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'daily_limit',
      'retry_after', 0,
      'used', v_row.request_count,
      'limit', v_limit,
      'remaining', 0,
      'usage_date', v_today
    );
  end if;

  update public.rika_usage
  set request_count = request_count + 1,
      last_request_at = v_now,
      updated_at = v_now
  where user_id = v_uid and usage_date = v_today
  returning * into v_row;

  return jsonb_build_object(
    'allowed', true,
    'reason', null,
    'retry_after', 0,
    'used', v_row.request_count,
    'limit', v_limit,
    'remaining', greatest(0, v_limit - v_row.request_count),
    'usage_date', v_today
  );
end;
$$;

revoke all on function public.consume_rika_quota(integer, integer) from public;
grant execute on function public.consume_rika_quota(integer, integer) to authenticated;
