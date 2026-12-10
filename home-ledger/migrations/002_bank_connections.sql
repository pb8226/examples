create table if not exists bank_connections (
  id bigserial primary key,
  owner text not null,
  stage text not null,
  institution_id text not null,
  institution_name text not null,
  item_id text not null,
  access_token text not null,
  cursor text not null default '',
  unique (owner, stage, institution_id)
);

create table if not exists bank_transactions (
  id bigserial primary key,
  owner text not null,
  stage text not null,
  institution_id text not null,
  transaction_id text not null,
  account_mask text not null default '',
  amount_cents integer not null,
  name text not null,
  spent_on date not null,
  unique (owner, stage, transaction_id)
);

create index if not exists bank_transactions_owner_spent_idx
  on bank_transactions (owner, stage, spent_on desc, id desc);
