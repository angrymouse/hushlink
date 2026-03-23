CREATE TABLE watch_channels (
    token TEXT PRIMARY KEY,
    owner_secret TEXT,
    active BOOLEAN NOT NULL DEFAULT FALSE,
    activated_at TIMESTAMPTZ,
    last_latitude DOUBLE PRECISION,
    last_longitude DOUBLE PRECISION,
    last_accuracy DOUBLE PRECISION,
    last_altitude DOUBLE PRECISION,
    last_heading DOUBLE PRECISION,
    last_speed DOUBLE PRECISION,
    last_location_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE watch_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    channel_token TEXT NOT NULL REFERENCES watch_channels(token) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_token, endpoint)
);

CREATE INDEX watch_subscriptions_channel_idx ON watch_subscriptions (channel_token);
