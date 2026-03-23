ALTER TABLE watch_channels
ADD COLUMN state TEXT NOT NULL DEFAULT 'inactive',
ADD COLUMN enabling_at TIMESTAMPTZ;

UPDATE watch_channels
SET state = CASE
    WHEN active THEN 'enabled'
    ELSE 'inactive'
END;
