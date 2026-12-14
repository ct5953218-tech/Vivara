-- Vivara initial schema (milestone 1).
-- Accounts are found by CID but linked everywhere by a hidden internal id,
-- so a corrected CID never breaks links.

CREATE TABLE account (
  id            bigserial PRIMARY KEY,
  cid           text NOT NULL UNIQUE,
  display_name  text NOT NULL DEFAULT '',
  phone         text,                               -- [OPEN] filled by the real identity source
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleting', 'deleted', 'suspended')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);

CREATE TABLE device (
  id            bigserial PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  name          text NOT NULL DEFAULT '',
  push_token    text,
  app_version   text,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_account_idx ON device(account_id);

CREATE TABLE product (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  theme         text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, theme)
);

CREATE TABLE batch (
  id                bigserial PRIMARY KEY,
  product_id        bigint NOT NULL REFERENCES product(id),
  quantity          integer NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  status            text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'printed', 'cancelled')),
  -- Encrypted CSV holding the plain activation codes; deleted once the batch is printed.
  export_encrypted  bytea,
  created_by        text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  printed_at        timestamptz,
  cancelled_at      timestamptz
);

CREATE TABLE gift (
  code          text PRIMARY KEY,                    -- 16-character signed gift code
  batch_id      bigint NOT NULL REFERENCES batch(id),
  product_id    bigint NOT NULL REFERENCES product(id),
  status        text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'in_stock', 'activated', 'cancelled')),
  owner_id      bigint REFERENCES account(id),
  activated_at  timestamptz,
  scan_count    integer NOT NULL DEFAULT 0,
  flagged_at    timestamptz,                         -- set when scans look like a copied code
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gift_owner_idx ON gift(owner_id);
CREATE INDEX gift_batch_idx ON gift(batch_id);

CREATE TABLE activation_code (
  id               bigserial PRIMARY KEY,
  gift_code        text NOT NULL REFERENCES gift(code),
  code_hash        text NOT NULL,
  used_at          timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
-- Only one live activation code per gift.
CREATE UNIQUE INDEX activation_code_live_idx ON activation_code(gift_code)
  WHERE used_at IS NULL AND cancelled_at IS NULL;

-- Wrong-code counter and lock, per gift.
CREATE TABLE activation_guard (
  gift_code        text PRIMARY KEY REFERENCES gift(code),
  failed_attempts  integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  lockouts         integer NOT NULL DEFAULT 0
);

CREATE TABLE memory (
  id            bigserial PRIMARY KEY,
  gift_code     text NOT NULL UNIQUE REFERENCES gift(code),   -- one gift = one memory
  owner_id      bigint NOT NULL REFERENCES account(id),
  title         text NOT NULL DEFAULT '',
  state         text NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing', 'revealed', 'deleting')),
  reveal_at     timestamptz,
  revealed_at   timestamptz,
  theme_id      bigint,
  delete_after  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX memory_owner_idx ON memory(owner_id);

CREATE TABLE memory_item (
  id                bigserial PRIMARY KEY,
  memory_id         bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  type              text NOT NULL CHECK (type IN ('text', 'photo', 'video', 'voice')),
  text              text,
  media_key         text,
  size_bytes        bigint NOT NULL DEFAULT 0,
  processing_state  text NOT NULL DEFAULT 'ready' CHECK (processing_state IN ('uploading', 'processing', 'ready', 'failed')),
  unlock_on         date,                             -- calendar date in the configured time zone
  sealed            boolean NOT NULL DEFAULT false,   -- set on reveal for time-locked items
  position          integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX memory_item_memory_idx ON memory_item(memory_id);

CREATE TABLE share (
  memory_id   bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  viewer_id   bigint NOT NULL REFERENCES account(id),
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (memory_id, viewer_id)
);
CREATE INDEX share_viewer_idx ON share(viewer_id);

CREATE TABLE access_request (
  id            bigserial PRIMARY KEY,
  memory_id     bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  requester_id  bigint NOT NULL REFERENCES account(id),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'blocked')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);
-- One open request per person per gift; a block also stops new requests.
CREATE UNIQUE INDEX access_request_open_idx ON access_request(memory_id, requester_id)
  WHERE status IN ('pending', 'blocked');

CREATE TABLE event (
  id            bigserial PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  delivered_at  timestamptz
);
CREATE INDEX event_account_idx ON event(account_id, id);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  actor      text NOT NULL,
  action     text NOT NULL,
  target     text,
  details    jsonb NOT NULL DEFAULT '{}'::jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE setting (
  key    text PRIMARY KEY,
  value  jsonb NOT NULL
);

INSERT INTO setting (key, value) VALUES
  ('cid_lengths', '[12]'),
  ('unlock_time_zone', '"UTC"'),
  ('storage_limit_bytes', 'null'),           -- [OPEN] decided by the company
  ('activation_max_attempts', '5'),
  ('activation_lock_minutes', '60'),
  ('text_max_length', '5000'),               -- [OPEN] placeholder until decided
  ('deletion_notice_days', '30'),
  ('copy_flag_scan_threshold', '200');
