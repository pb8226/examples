create table if not exists expenses (
  id bigserial primary key,
  owner text not null,
  stage text not null,
  amount_cents integer not null,
  category text not null,
  note text not null default '',
  spent_on date not null,
  created_at timestamptz not null default now()
);

create index if not exists expenses_owner_stage_spent_idx
  on expenses (owner, stage, spent_on desc, id desc);
