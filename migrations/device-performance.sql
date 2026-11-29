CREATE TABLE IF NOT EXISTS device_performance (
  visitor_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('strong', 'medium', 'weak')),
  cpu_index INTEGER NOT NULL,
  fps INTEGER NOT NULL,
  jank_ms INTEGER NOT NULL,
  cores INTEGER NOT NULL,
  memory_gb INTEGER NOT NULL,
  mobile INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_performance_tier ON device_performance(tier);
CREATE INDEX IF NOT EXISTS idx_device_performance_updated ON device_performance(updated_at);
