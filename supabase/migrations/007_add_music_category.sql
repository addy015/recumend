-- Add 'music' category to items.category CHECK constraint
alter table public.items drop constraint if exists items_category_check;

alter table public.items
  add constraint items_category_check
  check (category in ('movie', 'show', 'anime', 'book', 'game', 'yt', 'music', 'docu', 'app', 'other'));
