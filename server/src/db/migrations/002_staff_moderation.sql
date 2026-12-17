-- Milestone 3: staff accounts with roles and authenticator codes, moderation, premium content.

CREATE TABLE staff (
  id                 bigserial PRIMARY KEY,
  username           text NOT NULL UNIQUE,
  display_name       text NOT NULL DEFAULT '',
  password_hash      text NOT NULL,
  -- admin, production, support, moderator, content
  roles              text[] NOT NULL DEFAULT '{}',
  totp_secret        text,                       -- base32; set during setup
  totp_enabled       boolean NOT NULL DEFAULT false,
  totp_last_counter  bigint,                     -- stops reuse of the same code
  active             boolean NOT NULL DEFAULT true,
  failed_logins      integer NOT NULL DEFAULT 0,
  locked_until       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz
);

CREATE TABLE staff_session (
  id          bigserial PRIMARY KEY,
  staff_id    bigint NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
CREATE INDEX staff_session_staff_idx ON staff_session(staff_id);

-- Content hidden by a moderator is not shown to viewers.
ALTER TABLE memory_item ADD COLUMN hidden boolean NOT NULL DEFAULT false;

CREATE TABLE report (
  id            bigserial PRIMARY KEY,
  memory_id     bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  item_id       bigint REFERENCES memory_item(id) ON DELETE SET NULL,
  reporter_id   bigint NOT NULL REFERENCES account(id),
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  action        text,                          -- hide_item, suspend_owner, dismiss
  note          text,
  resolved_by   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX report_status_idx ON report(status, created_at);

CREATE TABLE premium_item (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL CHECK (type IN ('theme', 'font', 'effect', 'music', 'storage')),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  price        integer NOT NULL DEFAULT 0 CHECK (price >= 0),   -- in the smallest currency unit; [OPEN] pricing
  asset_key    text,                                           -- file in media storage (milestone 4)
  active       boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX gift_flagged_idx ON gift(flagged_at) WHERE flagged_at IS NOT NULL;
