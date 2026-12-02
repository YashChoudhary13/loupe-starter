-- Loupe · D183 — sub-categories, and the first category that is not jewellery.
--
-- A category may now hold sub-categories (Jaipur Bags: Totes, Pouches, ...). When it
-- has active ones, every product in it must carry one: its Shopify tag goes out with
-- the category tag (productSet replaces ALL tags on each push, so the tag can only
-- come from Loupe) and its title label pre-fills the title ending, e.g. "(Tote Bag)".
-- Categories without sub-categories behave exactly as before.
--
-- Rollout: this file first (`npm run db:push`), the app after. The app deployed today
-- keeps saving in between: save_product_draft takes p_subcategory_id DEFAULT NULL and
-- NULL keeps whatever the draft holds, and no category has sub-categories until the
-- owner creates them (scripts/jaipur-bags-category.sql), so reserve_draft_identity's
-- new guard cannot fire on anything the old app lists.

-- Staff are listing while this runs: give up rather than queue every console read behind a
-- lock that does not come (db:push rolls the file back; run it again).
set local lock_timeout = '5s';

create table public.category_subcategories (
  id           uuid        primary key default gen_random_uuid(),
  category_id  uuid        not null references public.categories (id) on delete restrict,
  -- The chip, plural: "Totes".
  name         text        not null check (name = btrim(name) and length(name) between 1 and 60),
  -- The title ending without brackets, singular: "Tote Bag" -> "Jaipur Bags 001 (Tote Bag)".
  -- Also the noun of the SEO title.
  title_label  text        not null check (title_label = btrim(title_label) and length(title_label) between 1 and 60),
  -- Exact Shopify tag; the sub-category's smart collection reads it.
  shopify_tag  text        not null unique check (shopify_tag = btrim(shopify_tag) and length(shopify_tag) between 1 and 100),
  sort_order   integer     not null default 0,
  -- Retire a chip with active = false; a row a draft points at cannot be deleted.
  active       boolean     not null default true,
  created_at   timestamptz not null default now(),
  unique (category_id, name),
  -- The target of product_drafts' composite key below.
  unique (category_id, id)
);

-- CLAUDE.md hard rule 7: RLS on, zero policies. Only Loupe's service role reads it.
alter table public.category_subcategories enable row level security;
-- The exposure decision 20260728121000 asks for: no API role but the service role.
revoke all on public.category_subcategories from public, anon, authenticated;
grant select, insert, update, delete on public.category_subcategories to service_role;

comment on table public.category_subcategories is
  'D183. Sub-categories of a category. A category with active rows requires one on every product (save validation, publish validation, reserve_draft_identity). shopify_tag is sent beside the category tag; title_label pre-fills the title ending and names the product in its SEO title.';

-- Today 'Jewellery' and the six jewellery bullets are hard-coded in the publisher.
alter table public.categories
  add column product_type        text check (product_type is null or (product_type = btrim(product_type) and length(product_type) between 1 and 100)),
  add column default_description text check (default_description is null or length(btrim(default_description)) between 1 and 5000),
  add column default_material    text check (default_material is null or (default_material = btrim(default_material) and length(default_material) between 1 and 100));

comment on column public.categories.product_type is
  'D183. Shopify product type for the category; NULL writes Jewellery.';
comment on column public.categories.default_description is
  'D183. The category''s own standard description, one bullet per line, after the material as the first bullet. NULL writes the jewellery bullets. No magnet line is added to it.';
comment on column public.categories.default_material is
  'D183. Custom material the console fills in when the category is picked (Jaipur Bags: 250 GSM cotton, quilted). NULL leaves the material to the operator.';

-- A draft can only carry a sub-category of its own category. MATCH SIMPLE: a NULL
-- sub-category is not checked, so every existing draft stays valid.
alter table public.product_drafts
  add column subcategory_id uuid,
  add constraint product_drafts_subcategory_of_category
    foreign key (category_id, subcategory_id)
    references public.category_subcategories (category_id, id);

comment on column public.product_drafts.subcategory_id is
  'D183. Required when the category has active sub-categories; must belong to category_id (composite foreign key).';

-- save_product_draft gains p_subcategory_id. The 15-argument version is dropped, not
-- overloaded: PostgREST cannot choose between two candidates that both accept the
-- old app's named arguments.
drop function public.save_product_draft(
  uuid, timestamptz, uuid, uuid, text, integer, integer, integer, text[], jsonb, text, text, text, text, jsonb
);

CREATE FUNCTION public.save_product_draft(p_draft_id uuid, p_expected_updated_at timestamp with time zone, p_category_id uuid, p_material_id uuid, p_title_suffix text, p_price_paise integer, p_weight_g integer, p_stock integer, p_colours text[] DEFAULT NULL::text[], p_images jsonb DEFAULT '[]'::jsonb, p_actor text DEFAULT NULL::text, p_custom_material text DEFAULT NULL::text, p_description_override text DEFAULT NULL::text, p_variant_kind text DEFAULT NULL::text, p_variants jsonb DEFAULT NULL::jsonb, p_subcategory_id uuid DEFAULT NULL::uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  d                      public.product_drafts%rowtype;
  c                      public.categories%rowtype;
  v_held_prefix          text;
  v_foreign              integer;
  v_updated_at           timestamptz;
  v_custom_material      text;
  v_description_override text;
  v_variant_kind         text;
  v_variants             jsonb;
  v_total_stock          integer;
  v_subcategory_id       uuid;
begin
  select * into d from public.product_drafts where id = p_draft_id for update;
  if not found then
    raise exception 'save_product_draft: no product_draft %', coalesce(p_draft_id::text, '<null>')
      using errcode = '22023';
  end if;

  if d.status = 'published' then
    raise exception 'save_product_draft: draft % is already published', p_draft_id
      using errcode = '55000',
            hint = 'A published product is changed in Shopify, not by editing the draft it came from.';
  end if;

  if p_expected_updated_at is not null and d.updated_at <> p_expected_updated_at then
    raise exception 'save_product_draft: draft % changed since it was loaded', p_draft_id
      using errcode = '55000',
            hint = 'Somebody (or another tab) saved this draft after you opened it. Reload it before saving again — nothing you typed has been written.';
  end if;

  select * into c from public.categories where id = p_category_id;
  if not found then
    raise exception 'save_product_draft: unknown category %', coalesce(p_category_id::text, '<null>')
      using errcode = '22023';
  end if;

  -- D183: a sub-category must be one of this category's own. NULL keeps what the
  -- draft holds while its category stays (an app or script that predates
  -- sub-categories); a draft moving to another category starts without one.
  if p_subcategory_id is not null and not exists (
    select 1 from public.category_subcategories s
     where s.id = p_subcategory_id and s.category_id = c.id
  ) then
    raise exception 'save_product_draft: sub-category % is not one of %', p_subcategory_id, c.name
      using errcode = '22023',
            hint = 'Pick the sub-category again under this category. Nothing you typed has been written.';
  end if;
  v_subcategory_id := case
    when p_subcategory_id is not null then p_subcategory_id
    when c.id = d.category_id then d.subcategory_id
  end;

  if d.reserved_sku is not null then
    v_held_prefix := substring(d.reserved_sku from '^[A-Z]+');
    if v_held_prefix is distinct from c.sku_prefix then
      raise exception
        'save_product_draft: draft % holds % from the % sequence and cannot move to % (%)',
        p_draft_id, d.reserved_sku, v_held_prefix, c.name, c.sku_prefix
        using errcode = '22023',
              hint = 'The SKU and handle are frozen — they are the idempotency key for Shopify. Create a NEW draft in the correct category; the abandoned number is a harmless gap.';
    end if;
  end if;

  if p_material_id is not null
     and not exists (select 1 from public.materials where id = p_material_id) then
    raise exception 'save_product_draft: unknown material %', p_material_id
      using errcode = '22023';
  end if;

  v_custom_material := nullif(
    regexp_replace(btrim(coalesce(p_custom_material, '')), '\s+', ' ', 'g'),
    ''
  );
  if p_material_id is not null and v_custom_material is not null then
    raise exception 'save_product_draft: choose a listed material or a custom material, not both'
      using errcode = '22023',
            hint = 'Clear the custom material or choose Custom instead of a listed material.';
  end if;
  if length(v_custom_material) > 100 then
    raise exception 'save_product_draft: custom material is longer than 100 characters'
      using errcode = '22023',
            hint = 'Shorten the custom material name to 100 characters or fewer.';
  end if;

  v_description_override := nullif(btrim(coalesce(p_description_override, '')), '');
  if length(v_description_override) > 5000 then
    raise exception 'save_product_draft: description override is longer than 5000 characters'
      using errcode = '22023',
            hint = 'Shorten the description to 5,000 characters or reset it to the default.';
  end if;

  -- Legacy colour-only callers omit the new fields. Convert their list into
  -- the new rows using the old shared-stock semantics, so applying this
  -- migration does not create a save outage during the app rollout.
  if p_variant_kind is null then
    v_variant_kind := case
      when coalesce(cardinality(p_colours), 0) > 0 then 'colour'
      else 'none'
    end;
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'value', wanted.colour_name,
                 'stock', coalesce(p_stock, 0)
               )
               order by wanted.ordinality
             ),
             '[]'::jsonb
           )
      into v_variants
      from unnest(coalesce(p_colours, array[]::text[]))
           with ordinality as wanted(colour_name, ordinality);
  else
    v_variant_kind := lower(btrim(p_variant_kind));
    v_variants := coalesce(p_variants, '[]'::jsonb);
  end if;

  if v_variant_kind not in ('none', 'colour', 'number', 'size', 'colour_size') then
    raise exception 'save_product_draft: unknown variant kind %', p_variant_kind
      using errcode = '22023',
            hint = 'Choose one stock mode: One stock, By colour, Numbered choices, or By size.';
  end if;

  if jsonb_typeof(v_variants) <> 'array' then
    raise exception 'save_product_draft: variants must be a JSON array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_variants) > 100 then
    raise exception 'save_product_draft: at most 100 choices are supported'
      using errcode = '22023',
            hint = 'Reduce the colour, numbered, or size choices to 100 or fewer.';
  end if;
  if v_variant_kind = 'none' and jsonb_array_length(v_variants) > 0 then
    raise exception 'save_product_draft: one-stock products cannot carry option rows'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements(v_variants) e
     where jsonb_typeof(e) <> 'object'
        or nullif(btrim(e->>'value'), '') is null
        or length(btrim(e->>'value')) > 100
  ) then
    raise exception 'save_product_draft: every choice needs a value of 100 characters or fewer'
      using errcode = '22023',
            hint = 'Remove blank choices and shorten any choice name longer than 100 characters.';
  end if;

  if exists (
    select 1 from jsonb_array_elements(v_variants) e
     where coalesce(e->>'stock', '') !~ '^[0-9]+$'
        or length(e->>'stock') > 9
  ) then
    raise exception 'save_product_draft: every choice needs a whole-number stock of zero or more'
      using errcode = '22023',
            hint = 'Enter stock as a whole number for every colour, numbered, or size choice.';
  end if;

  if v_variant_kind = 'colour' and exists (
    select 1 from jsonb_array_elements(v_variants) e
     group by public.normalise_colour_name(e->>'value')
    having count(*) > 1
  ) then
    raise exception 'save_product_draft: duplicate colour choices'
      using errcode = '22023',
            hint = 'Each colour should appear once. Similar casing and repeated spaces are treated as the same colour.';
  end if;

  if v_variant_kind = 'colour_size' then
    if d.sku_scheme <> 'variant-v1' then
      raise exception 'save_product_draft: start a new draft for colour and size combinations with separate barcodes' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_variants) e
       where nullif(btrim(e->>'sizeValue'), '') is null
          or length(btrim(e->>'sizeValue')) > 100
    ) then
      raise exception 'save_product_draft: every colour needs its selected size' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_variants) e
       group by public.normalise_colour_name(e->>'value'), lower(regexp_replace(btrim(e->>'sizeValue'), '\s+', ' ', 'g'))
      having count(*) > 1
    ) then
      raise exception 'save_product_draft: duplicate colour and size combination' using errcode = '22023';
    end if;
  elsif exists (
    select 1 from jsonb_array_elements(v_variants) e
     where nullif(btrim(e->>'sizeValue'), '') is not null
  ) then
    raise exception 'save_product_draft: sizes beside colours require Colour + size mode' using errcode = '22023';
  end if;

  if v_variant_kind = 'size' and exists (
    select 1 from jsonb_array_elements(v_variants) e
     group by lower(regexp_replace(btrim(e->>'value'), '\s+', ' ', 'g'))
    having count(*) > 1
  ) then
    raise exception 'save_product_draft: duplicate size choices'
      using errcode = '22023',
            hint = 'Each size should appear once. Similar casing and repeated spaces are treated as the same size.';
  end if;

  if v_variant_kind = 'number' then
    if exists (
      select 1 from jsonb_array_elements(v_variants) e
       where btrim(e->>'value') !~ '^[1-9][0-9]*$'
          or length(btrim(e->>'value')) > 3
    ) then
      raise exception 'save_product_draft: numbered choices must be whole numbers from 1 to 100'
        using errcode = '22023',
              hint = 'Use the numbered-choice count to create choices 1 through 100.';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_variants) e
       where (btrim(e->>'value'))::integer > 100
    ) then
      raise exception 'save_product_draft: numbered choices must be 100 or less'
        using errcode = '22023',
              hint = 'This console supports up to 100 photographed numbers on one product.';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_variants) e
       group by (btrim(e->>'value'))::integer
      having count(*) > 1
    ) then
      raise exception 'save_product_draft: duplicate numbered choices'
        using errcode = '22023';
    end if;
  end if;

  if v_variant_kind = 'none' then
    v_total_stock := coalesce(p_stock, 0);
    if v_total_stock < 0 then
      raise exception 'save_product_draft: stock cannot be negative' using errcode = '22023';
    end if;
  else
    select coalesce(sum((e->>'stock')::integer), 0)::integer
      into v_total_stock
      from jsonb_array_elements(v_variants) e;
  end if;

  select count(*) into v_foreign
    from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) e
   where not exists (
     select 1
       from public.image_versions iv
       join public.intake_files f on f.id = iv.intake_file_id
      where iv.id = (e->>'image_version_id')::uuid
        and f.product_draft_id = p_draft_id
   );
  if v_foreign > 0 then
    raise exception 'save_product_draft: % image version(s) do not belong to draft %', v_foreign, p_draft_id
      using errcode = '22023',
            hint = 'Only versions of photographs grouped into this draft can be published as its images.';
  end if;

  if v_variant_kind not in ('colour', 'colour_size') and exists (
    select 1
      from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) e
     where nullif(btrim(e->>'colour'), '') is not null
  ) then
    raise exception 'save_product_draft: only colour variants can have colour-specific images'
      using errcode = '22023',
            hint = 'Clear image colour assignments or switch the stock method back to By colour.';
  end if;

  if v_variant_kind in ('colour', 'colour_size') and exists (
    select 1
      from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) image
     where nullif(btrim(image->>'colour'), '') is not null
       and not exists (
         select 1
           from jsonb_array_elements(v_variants) variant
          where public.normalise_colour_name(variant->>'value') =
                public.normalise_colour_name(image->>'colour')
       )
  ) then
    raise exception 'save_product_draft: an image points to a colour that is not selected'
      using errcode = '22023',
            hint = 'Choose one of this draft''s colour variants for every colour-specific image.';
  end if;

  if v_variant_kind in ('colour', 'colour_size') and exists (
    select 1
      from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) image
     where nullif(btrim(image->>'colour'), '') is not null
     group by public.normalise_colour_name(image->>'colour')
    having count(*) > 1
  ) then
    raise exception 'save_product_draft: more than one image points to the same colour'
      using errcode = '22023',
            hint = 'Shopify supports one featured image per variant. Assign each colour to at most one image.';
  end if;

  update public.product_drafts
     set category_id          = c.id,
         subcategory_id       = v_subcategory_id,
         material_id          = p_material_id,
         custom_material      = v_custom_material,
         description_override = v_description_override,
         title_suffix         = nullif(btrim(coalesce(p_title_suffix, '')), ''),
         price_paise          = p_price_paise,
         weight_g             = p_weight_g,
         stock                = v_total_stock,
         variant_kind         = v_variant_kind
   where id = p_draft_id;

  if v_variant_kind in ('colour', 'colour_size') then
    insert into public.colours (name)
    select distinct public.normalise_colour_name(e->>'value')
      from jsonb_array_elements(v_variants) e
    on conflict (name) do nothing;
  end if;

  delete from public.product_draft_variants where product_draft_id = p_draft_id;

  if v_variant_kind in ('colour', 'colour_size') then
    insert into public.product_draft_variants (
      product_draft_id, colour_id, option_value, size_value, stock, position
    )
    select p_draft_id,
           col.id,
           col.name,
           case when v_variant_kind = 'colour_size' then regexp_replace(btrim(wanted.entry->>'sizeValue'), '\s+', ' ', 'g') else null end,
           (wanted.entry->>'stock')::integer,
           wanted.ordinality - 1
      from jsonb_array_elements(v_variants) with ordinality as wanted(entry, ordinality)
      join public.colours col
        on col.name = public.normalise_colour_name(wanted.entry->>'value');
  elsif v_variant_kind = 'size' then
    insert into public.product_draft_variants (
      product_draft_id, colour_id, option_value, stock, position
    )
    select p_draft_id,
           null,
           regexp_replace(btrim(wanted.entry->>'value'), '\s+', ' ', 'g'),
           (wanted.entry->>'stock')::integer,
           wanted.ordinality - 1
      from jsonb_array_elements(v_variants) with ordinality as wanted(entry, ordinality);
  elsif v_variant_kind = 'number' then
    insert into public.product_draft_variants (
      product_draft_id, colour_id, option_value, stock, position
    )
    select p_draft_id,
           null,
           (btrim(wanted.entry->>'value'))::integer::text,
           (wanted.entry->>'stock')::integer,
           wanted.ordinality - 1
      from jsonb_array_elements(v_variants) with ordinality as wanted(entry, ordinality);
  end if;

  -- D107: an empty p_images means the client had not learned the images yet
  -- (the preview round trip races the first save), never "remove every image".
  -- The group-time defaults survive; removal goes through detach_intake_file.
  if jsonb_array_length(coalesce(p_images, '[]'::jsonb)) > 0 then

  delete from public.product_draft_images pdi
   where pdi.product_draft_id = p_draft_id
     and pdi.image_version_id not in (
       select (e->>'image_version_id')::uuid
         from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) e
     );

  insert into public.product_draft_images (
    product_draft_id, image_version_id, position, colour_id
  )
  select p_draft_id,
         (image.entry->>'image_version_id')::uuid,
         (image.entry->>'position')::integer,
         colour.id
    from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) image(entry)
    left join public.colours colour
      on v_variant_kind in ('colour', 'colour_size')
     and colour.name = public.normalise_colour_name(image.entry->>'colour')
  on conflict (product_draft_id, image_version_id) do update
    set position = excluded.position,
        colour_id = excluded.colour_id;

  end if;

  select pd.updated_at into v_updated_at from public.product_drafts pd where pd.id = p_draft_id;

  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('product_draft', p_draft_id, 'draft.saved',
          jsonb_build_object(
            'category', c.name,
            'subcategory', (select s.name from public.category_subcategories s where s.id = v_subcategory_id),
            'material', coalesce(
              v_custom_material,
              (select m.name from public.materials m where m.id = p_material_id)
            ),
            'description_overridden', v_description_override is not null,
            'price_paise', p_price_paise,
            'stock', v_total_stock,
            'weight_g', p_weight_g,
            'variant_kind', v_variant_kind,
            'variants', v_variants,
            'image_count', (select count(*) from public.product_draft_images held
                              where held.product_draft_id = p_draft_id),
            'reserved', d.reserved_sku is not null),
          p_actor);

  return v_updated_at;
end;
$function$
;

comment on function public.save_product_draft(
  uuid, timestamptz, uuid, uuid, text, integer, integer, integer, text[], jsonb, text, text, text, text, jsonb, uuid
) is
  'Persists the whole editor. An empty p_images leaves the draft''s existing images untouched (D107). p_subcategory_id (D183) must belong to p_category_id; NULL keeps the draft''s sub-category while the category is unchanged and clears it when the category changes.';

revoke all on function public.save_product_draft(
  uuid, timestamptz, uuid, uuid, text, integer, integer, integer, text[], jsonb, text, text, text, text, jsonb, uuid
) from public, anon, authenticated;
grant execute on function public.save_product_draft(
  uuid, timestamptz, uuid, uuid, text, integer, integer, integer, text[], jsonb, text, text, text, text, jsonb, uuid
) to service_role;

-- reserve_draft_identity: identical to the 20260813010000 deployment except the D183
-- guard after the tag check. Same signature, so its grants stay as they are.
create or replace function public.reserve_draft_identity(
  p_draft_id uuid,
  p_actor    text default null,
  p_require_publishable boolean default true
)
returns table (
  draft_id    uuid,
  sku         text,
  sku_number  integer,
  handle      text,
  title       text,
  shopify_tag text,
  reused      boolean
)
language plpgsql
volatile
set search_path = public, pg_temp
as $$
declare
  d              public.product_drafts%rowtype;
  c              public.categories%rowtype;
  v_number       integer;
  v_sku          text;
  v_title        text;
  v_handle       text;
  v_reused       boolean := false;
  v_from_pool    boolean := false;
  v_held_prefix  text;
begin
  -- FOR UPDATE so two concurrent publishes of the SAME draft serialise here and
  -- the second sees the first's reservation instead of allocating a second number.
  select * into d from public.product_drafts where id = p_draft_id for update;
  if not found then
    raise exception 'reserve_draft_identity: no product_draft %', coalesce(p_draft_id::text, '<null>')
      using errcode = '22023';
  end if;

  select * into c from public.categories where id = d.category_id;
  if not found then
    raise exception 'reserve_draft_identity: draft % has no category', p_draft_id
      using errcode = '22023';
  end if;

  if p_require_publishable and (d.price_paise is null or d.price_paise <= 0) then
    raise exception 'reserve_draft_identity: draft % has no price', p_draft_id
      using errcode = '22023',
            hint    = 'Publish is blocked on an empty or zero price (CLAUDE.md hard rule 8).';
  end if;

  if c.shopify_tag is null then
    raise exception 'reserve_draft_identity: category % (%) has no confirmed Shopify tag', c.name, c.sku_prefix
      using errcode = '22023',
            hint    = 'Read the tag off a live product in this category and set categories.shopify_tag. Do not invent one — collections are tag-driven and a wrong tag drops the product out of its collection silently.';
  end if;

  -- D183: a category with sub-categories needs one on every product, Shopify draft
  -- or live. Loupe sends the whole tag list on each push, and the sub-category's
  -- tag is what puts the product in its collection.
  if d.subcategory_id is null and exists (
    select 1 from public.category_subcategories s where s.category_id = c.id and s.active
  ) then
    raise exception 'reserve_draft_identity: draft % has no sub-category, and % requires one', p_draft_id, c.name
      using errcode = '22023',
            hint    = 'Pick a sub-category under the category, then Draft or Publish again.';
  end if;

  if d.reserved_sku is not null and d.reserved_handle is not null then
    -- Retry path. Reuse everything; allocate nothing.
    v_held_prefix := substring(d.reserved_sku from '^[A-Z]+');

    if v_held_prefix is distinct from c.sku_prefix then
      raise exception
        'reserve_draft_identity: draft % holds % from the % sequence, but its category is now % (%)',
        p_draft_id, d.reserved_sku, v_held_prefix, c.name, c.sku_prefix
        using errcode = '22023',
              hint    = 'A reserved SKU and handle are frozen — they are the idempotency key for productSet. Use "Change category" in the console, which deletes the Shopify draft and frees this number first (D101).';
    end if;

    v_reused := true;
    v_sku    := d.reserved_sku;
    v_handle := d.reserved_handle;
    v_number := substring(d.reserved_sku from '[0-9]+$')::integer;
  else
    -- First reservation: drain the freed pool before minting (D101). The
    -- delete-returning under SKIP LOCKED gives each concurrent caller a
    -- different pool row, or none — never the same one twice.
    delete from public.freed_skus f
     where f.sku_prefix = c.sku_prefix
       and f.sku_number = (
         select p.sku_number
           from public.freed_skus p
          where p.sku_prefix = c.sku_prefix
          order by p.sku_number
            for update skip locked
          limit 1
       )
    returning f.sku_number into v_number;

    if v_number is not null then
      v_from_pool := true;
    else
      -- next_sku() is the ONLY source of a NEW number (hard rule 1).
      v_number := public.next_sku(c.sku_prefix);
    end if;
    v_sku := c.sku_prefix || public.pad_sku_number(v_number);
  end if;

  v_title := replace(c.title_pattern, '{n}', public.pad_sku_number(v_number));
  if d.title_suffix is not null and btrim(d.title_suffix) <> '' then
    v_title := v_title || ' ' || btrim(d.title_suffix);
  end if;

  if not v_reused then
    v_handle := btrim(lower(regexp_replace(v_title, '[^a-zA-Z0-9]+', '-', 'g')), '-');
    if v_handle = '' then
      raise exception 'reserve_draft_identity: draft % produced an empty handle from title %', p_draft_id, v_title
        using errcode = '22023';
    end if;
  end if;

  update public.product_drafts
     set reserved_sku    = v_sku,
         reserved_handle = v_handle,
         status          = 'publishing',
         error           = null
   where id = p_draft_id;

  insert into public.events (entity_type, entity_id, event, detail, actor)
  values (
    'product_draft', p_draft_id, 'publish.reserved',
    jsonb_build_object(
      'sku', v_sku, 'sku_number', v_number, 'handle', v_handle, 'title', v_title,
      'category', c.name, 'sku_prefix', c.sku_prefix, 'shopify_tag', c.shopify_tag,
      'reused', v_reused, 'from_pool', v_from_pool
    ),
    p_actor
  );

  return query select p_draft_id, v_sku, v_number, v_handle, v_title, c.shopify_tag, v_reused;
end;
$$;
