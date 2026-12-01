-- Phase 2 adds branch-aware owner records without changing shared catalog,
-- existing inventory, customer orders, accounts, QR codes, or Phase 1 reviews.
CREATE TABLE IF NOT EXISTS owner_branch_sales (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES accounts(id),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner','employee')),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  unit_price_iqd INTEGER NOT NULL CHECK (unit_price_iqd >= 0),
  original_unit_price_iqd INTEGER NOT NULL CHECK (original_unit_price_iqd >= 0),
  discount_percent INTEGER NOT NULL CHECK (discount_percent BETWEEN 0 AND 99),
  total_iqd INTEGER NOT NULL CHECK (total_iqd = quantity * unit_price_iqd),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_branch_sales_branch_created_idx ON owner_branch_sales(branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS owner_branch_sales_actor_created_idx ON owner_branch_sales(actor_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS owner_branch_sales_no_update
BEFORE UPDATE ON owner_branch_sales
BEGIN SELECT RAISE(ABORT, 'Branch sales are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_branch_sales_no_delete
BEFORE DELETE ON owner_branch_sales
BEGIN SELECT RAISE(ABORT, 'Branch sales are immutable'); END;

CREATE TABLE IF NOT EXISTS owner_branch_transfers (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner','employee')),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  from_branch_id TEXT NOT NULL REFERENCES store_branches(id),
  to_branch_id TEXT NOT NULL REFERENCES store_branches(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  source_before INTEGER NOT NULL CHECK (source_before BETWEEN 0 AND 1000000),
  destination_before INTEGER NOT NULL CHECK (destination_before BETWEEN 0 AND 1000000),
  created_at TEXT NOT NULL,
  CHECK (from_branch_id <> to_branch_id)
);
CREATE INDEX IF NOT EXISTS owner_branch_transfers_created_idx ON owner_branch_transfers(created_at DESC);

CREATE TRIGGER IF NOT EXISTS owner_branch_transfer_validate
BEFORE INSERT ON owner_branch_transfers
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM product_branch_inventory
    WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND branch_id=NEW.from_branch_id AND inventory_status='confirmed'
      AND quantity IS NOT NULL AND quantity=NEW.source_before AND quantity>=NEW.quantity
  ) THEN RAISE(ABORT, 'Transfer source is unconfirmed or insufficient') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM product_branch_inventory
    WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND branch_id=NEW.to_branch_id AND inventory_status='confirmed'
      AND quantity IS NOT NULL AND quantity=NEW.destination_before
      AND quantity+NEW.quantity<=1000000
  ) THEN RAISE(ABORT, 'Transfer destination is unconfirmed or exceeds the limit') END;
END;

CREATE TRIGGER IF NOT EXISTS owner_branch_transfer_apply
AFTER INSERT ON owner_branch_transfers
BEGIN
  UPDATE product_branch_inventory
    SET quantity=NEW.source_before-NEW.quantity, updated_by=NEW.actor_id, updated_at=NEW.created_at
    WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND branch_id=NEW.from_branch_id AND inventory_status='confirmed' AND quantity=NEW.source_before;
  UPDATE product_branch_inventory
    SET quantity=NEW.destination_before+NEW.quantity, updated_by=NEW.actor_id, updated_at=NEW.created_at
    WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND branch_id=NEW.to_branch_id AND inventory_status='confirmed' AND quantity=NEW.destination_before;
  INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.operation_id || ':out', NEW.actor_id, NEW.actor_role, 'branch_inventory.transfer_out', NEW.from_branch_id, NEW.product_id, NEW.variant_qr_id, -NEW.quantity, json_object('toBranchId', NEW.to_branch_id), NEW.created_at);
  INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.operation_id || ':in', NEW.actor_id, NEW.actor_role, 'branch_inventory.transfer_in', NEW.to_branch_id, NEW.product_id, NEW.variant_qr_id, NEW.quantity, json_object('fromBranchId', NEW.from_branch_id), NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS owner_branch_transfers_no_update
BEFORE UPDATE ON owner_branch_transfers
BEGIN SELECT RAISE(ABORT, 'Branch transfer records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_branch_transfers_no_delete
BEFORE DELETE ON owner_branch_transfers
BEGIN SELECT RAISE(ABORT, 'Branch transfer records are immutable'); END;

CREATE TABLE IF NOT EXISTS owner_branch_thresholds (
  branch_id TEXT PRIMARY KEY REFERENCES store_branches(id),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 1000000),
  updated_by TEXT REFERENCES accounts(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO owner_branch_thresholds (branch_id, low_stock_threshold)
VALUES ('shop1',5),('shop2',5);
