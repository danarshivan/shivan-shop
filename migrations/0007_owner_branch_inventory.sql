-- Phase 1 adds branch-aware records without changing shared products, stock,
-- QR identifiers, orders, accounts, or customer-facing state.
CREATE TABLE IF NOT EXISTS store_branches (
  id TEXT PRIMARY KEY CHECK (id IN ('shop1', 'shop2')),
  display_name TEXT NOT NULL UNIQUE
);

INSERT OR IGNORE INTO store_branches (id, display_name) VALUES
  ('shop1', 'Shivan Shop 1'),
  ('shop2', 'Shivan Shop 2');

CREATE TABLE IF NOT EXISTS staff_store_assignments (
  staff_id TEXT PRIMARY KEY REFERENCES staff_accounts(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  assigned_by TEXT NOT NULL REFERENCES accounts(id),
  assigned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_store_assignments_branch_idx ON staff_store_assignments(branch_id, staff_id);

CREATE TABLE IF NOT EXISTS product_branch_inventory (
  product_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  variant_qr_id TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  quantity INTEGER CHECK (quantity IS NULL OR quantity BETWEEN 0 AND 1000000),
  inventory_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (inventory_status IN ('needs_review', 'confirmed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Actor IDs belong to accounts or staff_accounts, so this is intentionally
  -- not a foreign key to either table.
  updated_by TEXT,
  PRIMARY KEY (product_id, variant_qr_id, branch_id)
);
CREATE INDEX IF NOT EXISTS product_branch_inventory_branch_idx ON product_branch_inventory(branch_id, product_id, variant_qr_id);

CREATE TABLE IF NOT EXISTS owner_dashboard_flags (
  flag TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  updated_by TEXT REFERENCES accounts(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO owner_dashboard_flags (flag, enabled) VALUES ('phase1', 0);

CREATE TABLE IF NOT EXISTS owner_activity_log (
  id TEXT PRIMARY KEY,
  request_id TEXT UNIQUE,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner', 'employee')),
  action TEXT NOT NULL,
  branch_id TEXT REFERENCES store_branches(id),
  product_id TEXT,
  variant_qr_id TEXT,
  quantity_delta INTEGER,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS owner_activity_log_created_idx ON owner_activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS owner_activity_log_actor_idx ON owner_activity_log(actor_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS owner_activity_log_no_update
BEFORE UPDATE ON owner_activity_log
BEGIN
  SELECT RAISE(ABORT, 'Owner activity log is append-only');
END;
CREATE TRIGGER IF NOT EXISTS owner_activity_log_no_delete
BEFORE DELETE ON owner_activity_log
BEGIN
  SELECT RAISE(ABORT, 'Owner activity log is append-only');
END;

-- A legacy aggregate quantity is deliberately not assigned to either branch.
-- These rows let the Main Owner review each exact QR/color/size variant.
INSERT OR IGNORE INTO product_branch_inventory (
  product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status
)
SELECT
  CAST(json_extract(product.value, '$.id') AS TEXT),
  branch.id,
  lower(CAST(json_extract(variant.value, '$.qrId') AS TEXT)),
  coalesce(CAST(json_extract(variant.value, '$.color') AS TEXT), ''),
  coalesce(CAST(json_extract(variant.value, '$.size') AS TEXT), ''),
  NULL,
  'needs_review'
FROM shop_state AS saved
CROSS JOIN json_each(saved.value) AS product
CROSS JOIN json_each(product.value, '$.variants') AS variant
CROSS JOIN store_branches AS branch
WHERE saved.key = 'shivan_shop_products'
  AND json_extract(product.value, '$.id') IS NOT NULL
  AND json_extract(variant.value, '$.qrId') IS NOT NULL
  AND length(CAST(json_extract(variant.value, '$.qrId') AS TEXT)) > 0;
