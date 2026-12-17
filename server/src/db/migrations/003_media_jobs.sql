-- Milestone 4: media uploads, background jobs, exports, premium purchases, live events.

ALTER TABLE memory_item
  ADD COLUMN mime_type text,
  ADD COLUMN thumb_key text,
  ADD COLUMN duration_seconds numeric(8, 2),
  ADD COLUMN failure_reason text,
  ADD COLUMN unlock_notified boolean NOT NULL DEFAULT false;

-- Items that are already open when created need no unlock notification.
UPDATE memory_item SET unlock_notified = true WHERE unlock_on IS NULL;

CREATE TABLE upload (
  id            text PRIMARY KEY,                          -- random id
  memory_id     bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  account_id    bigint NOT NULL REFERENCES account(id),
  type          text NOT NULL CHECK (type IN ('photo', 'video', 'voice')),
  mime_type     text NOT NULL,
  size_bytes    bigint NOT NULL,
  chunk_bytes   integer NOT NULL,
  chunk_count   integer NOT NULL,
  received      integer[] NOT NULL DEFAULT '{}',
  unlock_on     date,
  text          text,                                      -- optional caption
  status        text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'complete', 'cancelled')),
  item_id       bigint REFERENCES memory_item(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX upload_memory_idx ON upload(memory_id);

CREATE TABLE job (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL,                 -- process_media, build_export
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts    integer NOT NULL DEFAULT 0,
  run_after   timestamptz NOT NULL DEFAULT now(),
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_queue_idx ON job(status, run_after) WHERE status = 'queued';

CREATE TABLE export (
  id            text PRIMARY KEY,
  memory_id     bigint NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  account_id    bigint NOT NULL REFERENCES account(id),
  status        text NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'ready', 'failed', 'expired')),
  storage_key   text,
  size_bytes    bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz
);

CREATE TABLE purchase (
  id           bigserial PRIMARY KEY,
  account_id   bigint NOT NULL REFERENCES account(id),
  item_id      bigint NOT NULL REFERENCES premium_item(id),
  price        integer NOT NULL,
  payment_ref  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, item_id)
);

-- Tell the push server about every new event.
CREATE FUNCTION notify_event() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('vivara_event', NEW.account_id || ':' || NEW.id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER event_notify AFTER INSERT ON event FOR EACH ROW EXECUTE FUNCTION notify_event();

INSERT INTO setting (key, value) VALUES
  ('photo_max_bytes', '5242880'),
  ('video_max_bytes', '83886080'),
  ('voice_max_bytes', '10485760'),
  ('video_max_seconds', '180'),
  ('voice_max_seconds', '300'),
  ('app_latest_version', '"0.4.0"'),
  ('app_min_version', '"0.1.0"'),
  ('app_update_message', '"A new version of Vivara is available in the app store."');

ALTER TABLE premium_item ADD COLUMN asset_mime text;
