-- Optional QuoteDesk backend. Run only in a dedicated, approved Supabase project.
-- The application uses one server-only RPC. No table, function or object here is
-- intended for an anon key, a browser client or a shared customer database.
begin;
create schema if not exists qd_private;
revoke all on schema qd_private from public, anon, authenticated;
grant usage on schema qd_private to service_role;
create table if not exists qd_private.workspace (
  scope text primary key,
  records text not null default '',
  card text not null default '',
  revision bigint not null default 0,
  lease uuid,
  lease_until timestamptz
);
create table if not exists qd_private.expiring (
  scope text not null,
  label text not null,
  payload jsonb not null,
  until_at timestamptz not null,
  primary key (scope, label)
);
create index if not exists qd_expiration on qd_private.expiring(scope, until_at);
create table if not exists qd_private.archives (
  scope text not null,
  id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  ciphertext text not null check (length(ciphertext) between 72 and 2800000),
  primary key (scope, id)
);
alter table qd_private.workspace enable row level security;
alter table qd_private.expiring enable row level security;
alter table qd_private.archives enable row level security;
revoke all on qd_private.workspace, qd_private.expiring, qd_private.archives from public, anon, authenticated;
grant select, insert, update on qd_private.workspace to service_role;
grant select, insert, update, delete on qd_private.expiring to service_role;
grant select, insert, delete on qd_private.archives to service_role;

create or replace function public.quotedesk_store(p_scope text, p_action text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  w qd_private.workspace%rowtype;
  moment timestamptz := clock_timestamp();
  holder uuid := (p_data->>'lease')::uuid;
  result jsonb;
  label_a text;
  label_b text;
  state jsonb;
  key_name text;
  deadline timestamptz;
  counter integer;
  remaining integer;
  next_version bigint;
begin
  if p_scope is null or p_scope !~ '^[a-zA-Z0-9:_-]{1,80}$' or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Invalid workspace';
  end if;
  if p_action = 'catalog' then
    select to_jsonb(card) into result from qd_private.workspace where scope = p_scope;
    return coalesce(result, '""'::jsonb);
  elsif p_action in ('read', 'lock') then
    if p_action = 'lock' then
      if holder is null then raise exception 'Missing lease'; end if;
      insert into qd_private.workspace(scope) values(p_scope) on conflict do nothing;
      update qd_private.workspace set lease = holder, lease_until = clock_timestamp() + interval '40 seconds'
        where scope = p_scope and (lease is null or lease_until <= clock_timestamp()) returning * into w;
      if not found then return '0'::jsonb; end if;
    else
      select * into w from qd_private.workspace where scope = p_scope;
    end if;
    return jsonb_build_array(coalesce(w.records, ''), coalesce(w.card, ''), coalesce(w.revision, 0)::text);
  elsif p_action = 'save' then
    update qd_private.workspace set
      records = coalesce(nullif(p_data->>'records', ''), records),
      card = coalesce(nullif(p_data->>'card', ''), card),
      revision = revision + 1,
      lease = case when (p_data->>'release')::boolean then null else lease end,
      lease_until = case when (p_data->>'release')::boolean then null else lease_until end
    where scope = p_scope and revision = (p_data->>'revision')::bigint and
      ((holder is not null and holder = lease and lease_until > clock_timestamp()) or
       (holder is null and (lease is null or lease_until <= clock_timestamp())))
    returning revision into next_version;
    return to_jsonb(coalesce(next_version, 0));
  elsif p_action = 'release' then
    update qd_private.workspace set lease = null, lease_until = null where scope = p_scope and lease = holder;
    return to_jsonb(found);
  elsif p_action = 'archive-save' then
    -- The server only accepts a browser-encrypted business file. Keep the newest
    -- seven copies without ever pruning source invoices or financial history.
    perform pg_advisory_xact_lock(hashtextextended('archives:' || p_scope, 0));
    insert into qd_private.archives(scope, id, ciphertext)
      values(p_scope, (p_data->>'id')::uuid, p_data->>'ciphertext');
    delete from qd_private.archives where scope = p_scope and id in (
      select id from qd_private.archives where scope = p_scope order by created_at desc, id desc offset 7
    );
    return 'true'::jsonb;
  elsif p_action = 'archive-list' then
    select jsonb_agg(jsonb_build_object('id', id, 'at', created_at) order by created_at desc, id desc)
      into result from qd_private.archives where scope = p_scope;
    return coalesce(result, '[]'::jsonb);
  elsif p_action = 'archive-read' then
    select to_jsonb(ciphertext) into result from qd_private.archives
      where scope = p_scope and id = (p_data->>'id')::uuid;
    return coalesce(result, 'null'::jsonb);
  end if;

  -- One short transaction per transient operation. Expiry is enforced on read,
  -- not just by cleanup. No session may be renewed after logout.
  perform pg_advisory_xact_lock(hashtextextended('temporary:' || p_scope, 0));
  moment := clock_timestamp();
  delete from qd_private.expiring where scope = p_scope and until_at <= moment;
  if p_action = 'limit' then
    label_a := 'budget:' || (p_data->>'bucket');
    label_b := label_a || ':' || (p_data->>'source');
    if exists (select from qd_private.expiring where scope = p_scope and
        ((label = label_a and payload::integer >= (p_data->>'overall')::integer) or
         (label = label_b and payload::integer >= (p_data->>'perSource')::integer))) then return 'false'::jsonb; end if;
    deadline := moment + (p_data->>'seconds')::integer * interval '1 second';
    insert into qd_private.expiring as e values(p_scope, label_a, '1', deadline),(p_scope, label_b, '1', deadline)
      on conflict (scope, label) do update set payload = to_jsonb(e.payload::integer + 1);
    return 'true'::jsonb;
  elsif p_action in ('customer-new','customer-read','customer-touch','customer-drop') then
    key_name := 'customer:' || (p_data->>'key');
    if p_action = 'customer-read' then
      select payload into result from qd_private.expiring where scope = p_scope and label = key_name;
      return coalesce(result, 'null'::jsonb);
    elsif p_action = 'customer-drop' then
      delete from qd_private.expiring where scope = p_scope and label = key_name;
      return 'true'::jsonb;
    end if;
    deadline := moment + (p_data->>'ttl')::integer * interval '1 millisecond';
    if p_action = 'customer-touch' then
      update qd_private.expiring set payload = p_data->'record', until_at = deadline
        where scope = p_scope and label = key_name and payload = p_data->'previous';
      return to_jsonb(found);
    end if;
    insert into qd_private.expiring values(p_scope, key_name, p_data->'record', deadline);
    return 'true'::jsonb;
  elsif p_action in ('code-new','code-check','code-cancel') then
    key_name := 'verification:' || (p_data->>'purpose');
    label_a := key_name || ':cooldown';
    label_b := key_name || ':window';
    if p_action = 'code-new' then
      select payload::integer into counter from qd_private.expiring where scope = p_scope and label = label_b;
      if coalesce(counter, 0) >= 5 or exists (select from qd_private.expiring where scope = p_scope and label = label_a) then
        return 'false'::jsonb;
      end if;
      insert into qd_private.expiring as e values(p_scope, label_b, '1', moment + interval '15 minutes')
        on conflict (scope, label) do update set payload = to_jsonb(e.payload::integer + 1);
      insert into qd_private.expiring values(p_scope, label_a, 'true', moment + interval '1 minute');
      insert into qd_private.expiring values(p_scope, key_name, p_data || '{"remaining":5}'::jsonb, moment + interval '5 minutes')
        on conflict (scope, label) do update set payload = excluded.payload, until_at = excluded.until_at;
      return 'true'::jsonb;
    end if;
    select payload into state from qd_private.expiring where scope = p_scope and label = key_name;
    if state is null or state->>'id' is distinct from p_data->>'id' then return 'false'::jsonb; end if;
    if p_action = 'code-cancel' then
      delete from qd_private.expiring where scope = p_scope and label = key_name;
      return 'true'::jsonb;
    end if;
    if state->>'context' is distinct from p_data->>'context' then return 'false'::jsonb; end if;
    if state->>'proof' = p_data->>'proof' then
      delete from qd_private.expiring where scope = p_scope and label = key_name;
      return 'true'::jsonb;
    end if;
    remaining := (state->>'remaining')::integer - 1;
    if remaining <= 0 then
      delete from qd_private.expiring where scope = p_scope and label = key_name;
    else
      update qd_private.expiring set payload = jsonb_set(state, '{remaining}', to_jsonb(remaining))
        where scope = p_scope and label = key_name;
    end if;
    return 'false'::jsonb;
  end if;
  raise exception 'Unsupported operation';
end;
$$;
revoke all on function public.quotedesk_store(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.quotedesk_store(text, text, jsonb) to service_role;
commit;
