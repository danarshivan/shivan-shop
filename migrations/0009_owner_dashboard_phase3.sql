-- Phase 3 adds isolated finance, purchasing, branch fulfillment, and audit
-- records. Existing catalog, account, order, QR, and inventory rows are kept.

ALTER TABLE owner_branch_sales ADD COLUMN payment_method TEXT CHECK (payment_method IS NULL OR payment_method IN ('cash','visa','fib','bank_transfer','not_recorded'));
ALTER TABLE owner_branch_sales ADD COLUMN sales_channel TEXT CHECK (sales_channel IS NULL OR sales_channel IN ('qr','online'));
ALTER TABLE owner_branch_sales ADD COLUMN cost_iqd INTEGER CHECK (cost_iqd IS NULL OR cost_iqd BETWEEN 0 AND 1000000000000);
ALTER TABLE owner_branch_sales ADD COLUMN cost_unknown_quantity INTEGER CHECK (cost_unknown_quantity IS NULL OR cost_unknown_quantity BETWEEN 0 AND 1000000);
ALTER TABLE owner_branch_sales ADD COLUMN cost_allocation_json TEXT CHECK (cost_allocation_json IS NULL OR json_valid(cost_allocation_json));
ALTER TABLE owner_branch_sales ADD COLUMN invoice_number TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS owner_branch_sales_invoice_idx ON owner_branch_sales(invoice_number) WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS staff_phase3_permissions (
  staff_id TEXT NOT NULL REFERENCES staff_accounts(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('orders','sales','reports','expenses','cash_register','suppliers','purchases','invoices','performance')),
  granted_by TEXT NOT NULL REFERENCES accounts(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, permission)
);
CREATE INDEX IF NOT EXISTS staff_phase3_permissions_permission_idx ON staff_phase3_permissions(permission, staff_id);

CREATE TABLE IF NOT EXISTS owner_inventory_cost_states (
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  unpriced_quantity INTEGER NOT NULL CHECK (unpriced_quantity BETWEEN 0 AND 1000000),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (branch_id, product_id, variant_qr_id)
);

-- Confirmed on-hand stock is known in quantity, but its purchase cost is not.
-- Preserve it as unpriced; never derive a cost from the catalog price.
INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
SELECT branch_id, product_id, variant_qr_id, quantity, updated_at
FROM product_branch_inventory
WHERE inventory_status='confirmed' AND quantity IS NOT NULL;

CREATE TABLE IF NOT EXISTS owner_inventory_cost_lots (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  received_quantity INTEGER NOT NULL CHECK (received_quantity BETWEEN 1 AND 1000000),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity BETWEEN 0 AND received_quantity),
  unit_cost_iqd INTEGER NOT NULL CHECK (unit_cost_iqd BETWEEN 0 AND 1000000000000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_inventory_cost_lots_fifo_idx ON owner_inventory_cost_lots(branch_id, product_id, variant_qr_id, created_at, id);

CREATE TABLE IF NOT EXISTS owner_order_fulfillments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_index INTEGER NOT NULL CHECK (line_index BETWEEN 0 AND 999),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  unit_price_iqd INTEGER NOT NULL CHECK (unit_price_iqd BETWEEN 0 AND 1000000000000),
  original_unit_price_iqd INTEGER NOT NULL CHECK (original_unit_price_iqd BETWEEN 0 AND 1000000000000),
  discount_percent INTEGER NOT NULL CHECK (discount_percent BETWEEN 0 AND 99),
  total_iqd INTEGER NOT NULL CHECK (total_iqd = quantity * unit_price_iqd),
  payment_method TEXT NOT NULL DEFAULT 'not_recorded' CHECK (payment_method IN ('cash','visa','fib','bank_transfer','not_recorded')),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','processing','shipped','delivered','cancelled')),
  inventory_before INTEGER NOT NULL CHECK (inventory_before BETWEEN 0 AND 1000000),
  cost_iqd INTEGER CHECK (cost_iqd IS NULL OR cost_iqd BETWEEN 0 AND 1000000000000),
  cost_unknown_quantity INTEGER NOT NULL CHECK (cost_unknown_quantity BETWEEN 0 AND quantity),
  cost_allocation_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cost_allocation_json)),
  invoice_number TEXT,
  request_id TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  completed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT,
  UNIQUE (invoice_number)
);
CREATE INDEX IF NOT EXISTS owner_order_fulfillments_branch_status_idx ON owner_order_fulfillments(branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS owner_order_fulfillments_order_idx ON owner_order_fulfillments(order_id, line_index);

CREATE TABLE IF NOT EXISTS owner_order_fulfillment_events (
  id TEXT PRIMARY KEY,
  fulfillment_id TEXT NOT NULL REFERENCES owner_order_fulfillments(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner','employee')),
  from_status TEXT,
  to_status TEXT NOT NULL CHECK (to_status IN ('reserved','processing','shipped','delivered','cancelled')),
  request_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_order_fulfillment_events_order_idx ON owner_order_fulfillment_events(order_id, created_at);

CREATE TABLE IF NOT EXISTS owner_order_fulfillment_requests (
  request_id TEXT PRIMARY KEY,
  fulfillment_id TEXT NOT NULL REFERENCES owner_order_fulfillments(id),
  target_status TEXT NOT NULL CHECK (target_status IN ('processing','shipped','delivered','cancelled')),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_expenses (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  category TEXT NOT NULL CHECK (category IN ('rent','salary','electricity','transportation','custom')),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 240),
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd BETWEEN 1 AND 1000000000000),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','visa','fib','bank_transfer')),
  request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_expenses_branch_created_idx ON owner_expenses(branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS owner_cash_registers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  opening_balance_iqd INTEGER NOT NULL CHECK (opening_balance_iqd BETWEEN 0 AND 1000000000000),
  opened_by TEXT NOT NULL,
  open_request_id TEXT NOT NULL UNIQUE,
  opened_at TEXT NOT NULL,
  closing_count_iqd INTEGER CHECK (closing_count_iqd IS NULL OR closing_count_iqd BETWEEN 0 AND 1000000000000),
  expected_balance_iqd INTEGER CHECK (expected_balance_iqd IS NULL OR expected_balance_iqd BETWEEN -1000000000000 AND 2000000000000),
  discrepancy_iqd INTEGER,
  closed_by TEXT,
  close_request_id TEXT UNIQUE,
  closed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS owner_cash_registers_one_open_idx ON owner_cash_registers(branch_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS owner_cash_registers_branch_opened_idx ON owner_cash_registers(branch_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS owner_cash_movements (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES owner_cash_registers(id),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('sale','withdrawal','expense','supplier_payment','deposit')),
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd BETWEEN 1 AND 1000000000000),
  reference_type TEXT,
  reference_id TEXT,
  request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_cash_movements_register_idx ON owner_cash_movements(register_id, created_at);
CREATE INDEX IF NOT EXISTS owner_cash_movements_branch_idx ON owner_cash_movements(branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS owner_suppliers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  contact_name TEXT NOT NULL DEFAULT '' CHECK (length(contact_name) <= 120),
  phone TEXT NOT NULL DEFAULT '' CHECK (length(phone) <= 60),
  email TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 160),
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (branch_id, name)
);
CREATE INDEX IF NOT EXISTS owner_suppliers_branch_active_idx ON owner_suppliers(branch_id, active, name);

CREATE TABLE IF NOT EXISTS owner_purchase_invoices (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  supplier_id TEXT NOT NULL REFERENCES owner_suppliers(id),
  supplier_invoice_number TEXT NOT NULL CHECK (length(supplier_invoice_number) BETWEEN 1 AND 80),
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','partial','received','cancelled')),
  request_id TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (branch_id, supplier_id, supplier_invoice_number)
);
CREATE INDEX IF NOT EXISTS owner_purchase_invoices_branch_idx ON owner_purchase_invoices(branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS owner_purchase_invoice_items (
  id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL REFERENCES owner_purchase_invoices(id),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  ordered_quantity INTEGER NOT NULL CHECK (ordered_quantity BETWEEN 1 AND 1000000),
  received_quantity INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity BETWEEN 0 AND ordered_quantity),
  unit_cost_iqd INTEGER NOT NULL CHECK (unit_cost_iqd BETWEEN 0 AND 1000000000000),
  UNIQUE (purchase_id, variant_qr_id)
);
CREATE INDEX IF NOT EXISTS owner_purchase_items_purchase_idx ON owner_purchase_invoice_items(purchase_id);

CREATE TABLE IF NOT EXISTS owner_purchase_payments (
  id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL REFERENCES owner_purchase_invoices(id),
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd BETWEEN 1 AND 1000000000000),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','visa','fib','bank_transfer')),
  request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_purchase_payments_purchase_idx ON owner_purchase_payments(purchase_id, created_at);

CREATE TABLE IF NOT EXISTS owner_purchase_receipts (
  id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL REFERENCES owner_purchase_invoices(id),
  item_id TEXT NOT NULL REFERENCES owner_purchase_invoice_items(id),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  product_id TEXT NOT NULL,
  variant_qr_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  inventory_before INTEGER NOT NULL CHECK (inventory_before BETWEEN 0 AND 1000000),
  request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_invoice_records (
  id TEXT PRIMARY KEY,
  invoice_number TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('qr_sale','online_fulfillment')),
  source_id TEXT NOT NULL,
  order_id TEXT,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  actor_id TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','visa','fib','bank_transfer','not_recorded')),
  items_json TEXT NOT NULL CHECK (json_valid(items_json)),
  subtotal_iqd INTEGER NOT NULL CHECK (subtotal_iqd BETWEEN 0 AND 1000000000000),
  issued_at TEXT NOT NULL,
  UNIQUE (source_type, source_id)
);
CREATE INDEX IF NOT EXISTS owner_invoice_records_branch_issued_idx ON owner_invoice_records(branch_id, issued_at DESC);

-- New inventory counts discovered by an explicit review are known quantities
-- with unknown cost until a real supplier invoice provides that cost.
CREATE TRIGGER IF NOT EXISTS owner_phase3_inventory_review_cost_state
AFTER UPDATE OF quantity, inventory_status ON product_branch_inventory
WHEN NEW.inventory_status='confirmed' AND NEW.quantity IS NOT NULL
 AND (OLD.inventory_status<>'confirmed' OR OLD.quantity IS NULL)
BEGIN
  INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
  VALUES (NEW.branch_id, NEW.product_id, NEW.variant_qr_id, NEW.quantity, NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_fulfillment_reservation_validate
BEFORE INSERT ON owner_order_fulfillments
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM product_branch_inventory
    WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id
      AND inventory_status='confirmed' AND quantity IS NOT NULL
      AND quantity=NEW.inventory_before AND quantity>=NEW.quantity
  ) THEN RAISE(ABORT, 'Fulfillment requires confirmed sufficient branch stock') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM orders o WHERE o.id=NEW.order_id
      AND NEW.quantity + COALESCE((SELECT SUM(f.quantity) FROM owner_order_fulfillments f WHERE f.order_id=NEW.order_id AND f.line_index=NEW.line_index AND f.status<>'cancelled'),0)
        <= COALESCE(CAST(json_extract(o.payload,'$.items['||NEW.line_index||'].qty') AS INTEGER),CAST(json_extract(o.payload,'$.items['||NEW.line_index||'].quantity') AS INTEGER),0)
  ) THEN RAISE(ABORT, 'Fulfillment exceeds the saved order line quantity') END;
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_fulfillment_reservation_apply
AFTER INSERT ON owner_order_fulfillments
BEGIN
  UPDATE product_branch_inventory
    SET quantity=quantity-NEW.quantity, updated_by=NEW.created_by, updated_at=NEW.created_at
    WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id
      AND inventory_status='confirmed' AND quantity=NEW.inventory_before;
  INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
    SELECT NEW.branch_id, NEW.product_id, NEW.variant_qr_id, quantity, NEW.created_at
    FROM product_branch_inventory WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id;
  UPDATE owner_inventory_cost_states SET unpriced_quantity=(
    SELECT quantity FROM product_branch_inventory WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id
  ), updated_at=NEW.created_at
  WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_lots SET remaining_quantity=0
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_states SET unpriced_quantity=MAX(0, unpriced_quantity-NEW.cost_unknown_quantity), updated_at=NEW.created_at
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NOT NULL;
  UPDATE owner_inventory_cost_lots
    SET remaining_quantity=remaining_quantity-COALESCE((
      SELECT CAST(json_extract(value,'$.quantity') AS INTEGER) FROM json_each(NEW.cost_allocation_json)
      WHERE json_extract(value,'$.lotId')=owner_inventory_cost_lots.id LIMIT 1
    ),0)
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND id IN (SELECT json_extract(value,'$.lotId') FROM json_each(NEW.cost_allocation_json));
  INSERT INTO owner_order_fulfillment_events (id, fulfillment_id, order_id, branch_id, actor_id, actor_role, from_status, to_status, request_id, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.id, NEW.order_id, NEW.branch_id, NEW.created_by,
      CASE WHEN NEW.created_by IN (SELECT id FROM accounts WHERE role='owner') THEN 'owner' ELSE 'employee' END,
      NULL, 'reserved', NEW.request_id, NEW.created_at);
  INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.request_id, NEW.created_by,
      CASE WHEN NEW.created_by IN (SELECT id FROM accounts WHERE role='owner') THEN 'owner' ELSE 'employee' END,
      'online_order.item_reserved', NEW.branch_id, NEW.product_id, NEW.variant_qr_id, -NEW.quantity,
      json_object('orderId',NEW.order_id,'lineIndex',NEW.line_index), NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_fulfillment_status_validate
BEFORE UPDATE ON owner_order_fulfillments
WHEN NEW.status<>OLD.status
BEGIN
  SELECT CASE WHEN NOT (
    (OLD.status='reserved' AND NEW.status IN ('processing','cancelled')) OR
    (OLD.status='processing' AND NEW.status IN ('shipped','cancelled')) OR
    (OLD.status='shipped' AND NEW.status='delivered')
  ) THEN RAISE(ABORT, 'Invalid fulfillment status transition') END;
  SELECT CASE WHEN NEW.status='delivered' AND (NEW.invoice_number IS NULL OR length(NEW.invoice_number)<8)
    THEN RAISE(ABORT, 'Delivered fulfillment requires an invoice number') END;
  SELECT CASE WHEN NEW.status='delivered' AND NEW.payment_method='cash' AND NOT EXISTS (
    SELECT 1 FROM owner_cash_registers WHERE branch_id=NEW.branch_id AND closed_at IS NULL
  ) THEN RAISE(ABORT, 'Cash delivery requires an open branch register') END;
  SELECT CASE WHEN NEW.status='cancelled' AND NOT EXISTS (
    SELECT 1 FROM product_branch_inventory WHERE product_id=OLD.product_id AND branch_id=OLD.branch_id
      AND variant_qr_id=OLD.variant_qr_id AND inventory_status='confirmed' AND quantity IS NOT NULL
      AND quantity+OLD.quantity<=1000000
  ) THEN RAISE(ABORT, 'Cancelled fulfillment stock cannot be safely restored') END;
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.order_id<>OLD.order_id OR NEW.line_index<>OLD.line_index OR NEW.branch_id<>OLD.branch_id
    OR NEW.product_id<>OLD.product_id OR NEW.variant_qr_id<>OLD.variant_qr_id OR NEW.quantity<>OLD.quantity
    THEN RAISE(ABORT, 'Fulfillment identity and quantity are immutable') END;
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_fulfillment_status_apply
AFTER UPDATE OF status ON owner_order_fulfillments
WHEN NEW.status<>OLD.status
BEGIN
  UPDATE product_branch_inventory SET quantity=quantity+OLD.quantity, updated_by=NEW.completed_by, updated_at=NEW.updated_at
    WHERE NEW.status='cancelled' AND product_id=OLD.product_id AND branch_id=OLD.branch_id AND variant_qr_id=OLD.variant_qr_id
      AND inventory_status='confirmed' AND quantity IS NOT NULL;
  INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
    SELECT OLD.branch_id, OLD.product_id, OLD.variant_qr_id, quantity, NEW.updated_at
    FROM product_branch_inventory WHERE product_id=OLD.product_id AND branch_id=OLD.branch_id AND variant_qr_id=OLD.variant_qr_id AND NEW.status='cancelled';
  UPDATE owner_inventory_cost_states SET unpriced_quantity=(
    SELECT quantity FROM product_branch_inventory WHERE product_id=OLD.product_id AND branch_id=OLD.branch_id AND variant_qr_id=OLD.variant_qr_id
  ), updated_at=NEW.updated_at
    WHERE branch_id=OLD.branch_id AND product_id=OLD.product_id AND variant_qr_id=OLD.variant_qr_id AND NEW.status='cancelled' AND OLD.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_lots SET remaining_quantity=0
    WHERE branch_id=OLD.branch_id AND product_id=OLD.product_id AND variant_qr_id=OLD.variant_qr_id AND NEW.status='cancelled' AND OLD.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_states SET unpriced_quantity=unpriced_quantity+OLD.cost_unknown_quantity, updated_at=NEW.updated_at
    WHERE branch_id=OLD.branch_id AND product_id=OLD.product_id AND variant_qr_id=OLD.variant_qr_id AND NEW.status='cancelled' AND OLD.cost_iqd IS NOT NULL;
  UPDATE owner_inventory_cost_lots
    SET remaining_quantity=remaining_quantity+COALESCE((
      SELECT CAST(json_extract(value,'$.quantity') AS INTEGER) FROM json_each(OLD.cost_allocation_json)
      WHERE json_extract(value,'$.lotId')=owner_inventory_cost_lots.id LIMIT 1
    ),0)
    WHERE branch_id=OLD.branch_id AND product_id=OLD.product_id AND variant_qr_id=OLD.variant_qr_id
      AND NEW.status='cancelled' AND OLD.cost_iqd IS NOT NULL
      AND id IN (SELECT json_extract(value,'$.lotId') FROM json_each(OLD.cost_allocation_json));
  INSERT INTO owner_order_fulfillment_events (id, fulfillment_id, order_id, branch_id, actor_id, actor_role, from_status, to_status, request_id, created_at)
    SELECT lower(hex(randomblob(16))), NEW.id, NEW.order_id, NEW.branch_id, NEW.completed_by,
      CASE WHEN NEW.completed_by IN (SELECT id FROM accounts WHERE role='owner') THEN 'owner' ELSE 'employee' END,
      OLD.status, NEW.status,
      COALESCE((SELECT request_id FROM owner_order_fulfillment_requests WHERE fulfillment_id=NEW.id AND target_status=NEW.status AND actor_id=NEW.completed_by ORDER BY created_at DESC LIMIT 1),'status:'||NEW.id||':'||NEW.updated_at), NEW.updated_at;
  INSERT INTO owner_invoice_records (id, invoice_number, source_type, source_id, order_id, branch_id, actor_id, payment_method, items_json, subtotal_iqd, issued_at)
    SELECT lower(hex(randomblob(16))), NEW.invoice_number, 'online_fulfillment', NEW.id, NEW.order_id, NEW.branch_id, NEW.completed_by,
      CASE WHEN json_extract(o.payload,'$.paymentMethod') IN ('cash','visa','fib','bank_transfer','not_recorded') THEN json_extract(o.payload,'$.paymentMethod') ELSE 'not_recorded' END,
      json_object('items',json_array(json_object('productId',NEW.product_id,'name',NEW.product_name,'image',NEW.image_url,'size',NEW.size,'color',NEW.color,'quantity',NEW.quantity,'unitPriceIqd',NEW.unit_price_iqd,'originalUnitPriceIqd',NEW.original_unit_price_iqd,'discountPercent',NEW.discount_percent,'totalIqd',NEW.total_iqd))),
      NEW.total_iqd, NEW.updated_at
    FROM orders o WHERE o.id=NEW.order_id AND NEW.status='delivered';
  INSERT INTO owner_cash_movements (id, register_id, branch_id, direction, movement_type, amount_iqd, reference_type, reference_id, request_id, actor_id, created_at)
    SELECT lower(hex(randomblob(16))), r.id, NEW.branch_id, 'in', 'sale', NEW.total_iqd, 'online_fulfillment', NEW.id, 'fulfillment:'||NEW.id, NEW.completed_by, NEW.updated_at
    FROM owner_cash_registers r WHERE r.branch_id=NEW.branch_id AND r.closed_at IS NULL AND NEW.status='delivered' AND NEW.payment_method='cash';
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_order_fulfillment_no_delete
BEFORE DELETE ON owner_order_fulfillments
BEGIN SELECT RAISE(ABORT, 'Order fulfillment records are retained'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_order_events_no_update
BEFORE UPDATE ON owner_order_fulfillment_events
BEGIN SELECT RAISE(ABORT, 'Order fulfillment events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_order_events_no_delete
BEFORE DELETE ON owner_order_fulfillment_events
BEGIN SELECT RAISE(ABORT, 'Order fulfillment events are append-only'); END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_sales_cash_validate
BEFORE INSERT ON owner_branch_sales
WHEN NEW.payment_method='cash'
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owner_cash_registers WHERE branch_id=NEW.branch_id AND closed_at IS NULL)
    THEN RAISE(ABORT, 'Cash sale requires an open branch register') END;
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_sales_accounting
AFTER INSERT ON owner_branch_sales
BEGIN
  INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
    SELECT NEW.branch_id, NEW.product_id, NEW.variant_qr_id, quantity, NEW.created_at
    FROM product_branch_inventory WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id;
  UPDATE owner_inventory_cost_states SET unpriced_quantity=(
    SELECT quantity FROM product_branch_inventory WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id
  ), updated_at=NEW.created_at
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_lots SET remaining_quantity=0
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NULL;
  UPDATE owner_inventory_cost_states SET unpriced_quantity=MAX(0,unpriced_quantity-COALESCE(NEW.cost_unknown_quantity,0)), updated_at=NEW.created_at
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NOT NULL;
  UPDATE owner_inventory_cost_lots
    SET remaining_quantity=remaining_quantity-COALESCE((
      SELECT CAST(json_extract(value,'$.quantity') AS INTEGER) FROM json_each(NEW.cost_allocation_json)
      WHERE json_extract(value,'$.lotId')=owner_inventory_cost_lots.id LIMIT 1
    ),0)
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND NEW.cost_iqd IS NOT NULL
      AND id IN (SELECT json_extract(value,'$.lotId') FROM json_each(COALESCE(NEW.cost_allocation_json,'[]')));
  INSERT INTO owner_invoice_records (id, invoice_number, source_type, source_id, branch_id, actor_id, payment_method, items_json, subtotal_iqd, issued_at)
    SELECT lower(hex(randomblob(16))), NEW.invoice_number, 'qr_sale', NEW.id, NEW.branch_id, NEW.actor_id,
      COALESCE(NEW.payment_method,'not_recorded'),
      json_object('items',json_array(json_object('productId',NEW.product_id,'name',NEW.product_name,'image',NEW.image_url,'size',NEW.size,'color',NEW.color,'quantity',NEW.quantity,'unitPriceIqd',NEW.unit_price_iqd,'originalUnitPriceIqd',NEW.original_unit_price_iqd,'discountPercent',NEW.discount_percent,'totalIqd',NEW.total_iqd))),
      NEW.total_iqd, NEW.created_at WHERE NEW.invoice_number IS NOT NULL;
  INSERT INTO owner_cash_movements (id, register_id, branch_id, direction, movement_type, amount_iqd, reference_type, reference_id, request_id, actor_id, created_at)
    SELECT lower(hex(randomblob(16))), r.id, NEW.branch_id, 'in', 'sale', NEW.total_iqd, 'qr_sale', NEW.id, 'sale:'||NEW.operation_id, NEW.actor_id, NEW.created_at
    FROM owner_cash_registers r WHERE r.branch_id=NEW.branch_id AND r.closed_at IS NULL AND NEW.payment_method='cash';
END;

CREATE TABLE IF NOT EXISTS owner_cash_register_open_audit (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES owner_cash_registers(id),
  actor_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK (action IN ('opened','closed')),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_register_validate_update
BEFORE UPDATE ON owner_cash_registers
BEGIN
  SELECT CASE WHEN OLD.closed_at IS NOT NULL
    OR NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.opening_balance_iqd<>OLD.opening_balance_iqd
    OR NEW.opened_by<>OLD.opened_by OR NEW.open_request_id<>OLD.open_request_id OR NEW.opened_at<>OLD.opened_at
    OR NEW.closed_at IS NULL OR NEW.closed_by IS NULL OR NEW.close_request_id IS NULL
    OR NEW.closing_count_iqd IS NULL OR NEW.expected_balance_iqd IS NULL OR NEW.discrepancy_iqd IS NULL
    THEN RAISE(ABORT, 'Cash registers may only be closed once with a verified count') END;
END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_register_no_delete
BEFORE DELETE ON owner_cash_registers
BEGIN SELECT RAISE(ABORT, 'Cash register records are retained'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_register_audit_no_update
BEFORE UPDATE ON owner_cash_register_open_audit
BEGIN SELECT RAISE(ABORT, 'Cash register audit records are append-only'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_register_audit_no_delete
BEFORE DELETE ON owner_cash_register_open_audit
BEGIN SELECT RAISE(ABORT, 'Cash register audit records are append-only'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_register_closed_audit
AFTER UPDATE ON owner_cash_registers
WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL
BEGIN
  INSERT INTO owner_cash_register_open_audit (id,register_id,actor_id,request_id,action,details_json,created_at)
    VALUES (lower(hex(randomblob(16))),NEW.id,NEW.closed_by,NEW.close_request_id,'closed',json_object('expectedBalanceIqd',NEW.expected_balance_iqd,'closingCountIqd',NEW.closing_count_iqd,'discrepancyIqd',NEW.discrepancy_iqd),NEW.closed_at);
  INSERT INTO owner_activity_log (id,request_id,actor_id,actor_role,action,branch_id,quantity_delta,details_json,created_at)
    VALUES (lower(hex(randomblob(16))),NEW.close_request_id,NEW.closed_by,
      CASE WHEN NEW.closed_by IN (SELECT id FROM accounts WHERE role='owner') THEN 'owner' ELSE 'employee' END,
      'cash_register.closed',NEW.branch_id,NULL,
      json_object('registerId',NEW.id,'expectedBalanceIqd',NEW.expected_balance_iqd,'closingCountIqd',NEW.closing_count_iqd,'discrepancyIqd',NEW.discrepancy_iqd),NEW.closed_at);
END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_movements_open_only
BEFORE INSERT ON owner_cash_movements
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owner_cash_registers WHERE id=NEW.register_id AND branch_id=NEW.branch_id AND closed_at IS NULL)
    THEN RAISE(ABORT, 'Cash movement requires an open branch register') END;
END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_movements_no_update
BEFORE UPDATE ON owner_cash_movements
BEGIN SELECT RAISE(ABORT, 'Cash movements are append-only'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_cash_movements_no_delete
BEFORE DELETE ON owner_cash_movements
BEGIN SELECT RAISE(ABORT, 'Cash movements are append-only'); END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_expenses_no_update
BEFORE UPDATE ON owner_expenses
BEGIN SELECT RAISE(ABORT, 'Expense records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_expenses_no_delete
BEFORE DELETE ON owner_expenses
BEGIN SELECT RAISE(ABORT, 'Expense records are retained'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_payments_no_update
BEFORE UPDATE ON owner_purchase_payments
BEGIN SELECT RAISE(ABORT, 'Supplier payment records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_payments_no_delete
BEFORE DELETE ON owner_purchase_payments
BEGIN SELECT RAISE(ABORT, 'Supplier payment records are retained'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_purchase_payment_validate
BEFORE INSERT ON owner_purchase_payments
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM owner_purchase_invoices p
    WHERE p.id=NEW.purchase_id AND p.status<>'cancelled'
      AND NEW.amount_iqd + COALESCE((SELECT SUM(amount_iqd) FROM owner_purchase_payments WHERE purchase_id=NEW.purchase_id),0)
        <= COALESCE((SELECT SUM(ordered_quantity*unit_cost_iqd) FROM owner_purchase_invoice_items WHERE purchase_id=NEW.purchase_id),0)
  ) THEN RAISE(ABORT, 'Supplier payment exceeds the outstanding invoice balance') END;
END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_receipts_no_update
BEFORE UPDATE ON owner_purchase_receipts
BEGIN SELECT RAISE(ABORT, 'Purchase receipt records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_receipts_no_delete
BEFORE DELETE ON owner_purchase_receipts
BEGIN SELECT RAISE(ABORT, 'Purchase receipt records are retained'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_invoices_no_update
BEFORE UPDATE ON owner_invoice_records
BEGIN SELECT RAISE(ABORT, 'Invoice records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_phase3_invoices_no_delete
BEFORE DELETE ON owner_invoice_records
BEGIN SELECT RAISE(ABORT, 'Invoice records are retained'); END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_purchase_receipt_validate
BEFORE INSERT ON owner_purchase_receipts
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM owner_purchase_invoice_items i JOIN owner_purchase_invoices p ON p.id=i.purchase_id
    WHERE i.id=NEW.item_id AND p.id=NEW.purchase_id AND p.branch_id=NEW.branch_id
      AND i.product_id=NEW.product_id AND i.variant_qr_id=NEW.variant_qr_id
      AND i.received_quantity+NEW.quantity<=i.ordered_quantity AND p.status IN ('ordered','partial')
  ) THEN RAISE(ABORT, 'Purchase receipt exceeds the unreceived invoice quantity') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM product_branch_inventory WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id
      AND variant_qr_id=NEW.variant_qr_id AND inventory_status='confirmed' AND quantity IS NOT NULL
      AND quantity=NEW.inventory_before AND quantity+NEW.quantity<=1000000
  ) THEN RAISE(ABORT, 'Purchase receipt requires confirmed branch stock and capacity') END;
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_purchase_receipt_apply
AFTER INSERT ON owner_purchase_receipts
BEGIN
  INSERT OR IGNORE INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
    VALUES (NEW.branch_id, NEW.product_id, NEW.variant_qr_id, NEW.inventory_before, NEW.created_at);
  UPDATE product_branch_inventory SET quantity=quantity+NEW.quantity, updated_by=NEW.actor_id, updated_at=NEW.created_at
    WHERE product_id=NEW.product_id AND branch_id=NEW.branch_id AND variant_qr_id=NEW.variant_qr_id
      AND inventory_status='confirmed' AND quantity=NEW.inventory_before;
  UPDATE owner_purchase_invoice_items SET received_quantity=received_quantity+NEW.quantity
    WHERE id=NEW.item_id AND received_quantity+NEW.quantity<=ordered_quantity;
  INSERT INTO owner_inventory_cost_lots (id, receipt_id, branch_id, product_id, variant_qr_id, received_quantity, remaining_quantity, unit_cost_iqd, created_at)
    SELECT lower(hex(randomblob(16))), NEW.id, NEW.branch_id, NEW.product_id, NEW.variant_qr_id, NEW.quantity, NEW.quantity, i.unit_cost_iqd, NEW.created_at
    FROM owner_purchase_invoice_items i WHERE i.id=NEW.item_id;
  UPDATE owner_purchase_invoices SET status=CASE WHEN EXISTS (SELECT 1 FROM owner_purchase_invoice_items WHERE purchase_id=NEW.purchase_id AND received_quantity<ordered_quantity) THEN 'partial' ELSE 'received' END, updated_at=NEW.created_at
    WHERE id=NEW.purchase_id;
  INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.request_id, NEW.actor_id,
      CASE WHEN NEW.actor_id IN (SELECT id FROM accounts WHERE role='owner') THEN 'owner' ELSE 'employee' END,
      'purchase.goods_received', NEW.branch_id, NEW.product_id, NEW.variant_qr_id, NEW.quantity,
      json_object('purchaseId',NEW.purchase_id,'itemId',NEW.item_id), NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_purchase_payments_no_delete
BEFORE DELETE ON owner_purchase_payments
BEGIN SELECT RAISE(ABORT, 'Supplier payment records are retained'); END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_fulfillment_event_audit
AFTER INSERT ON owner_order_fulfillment_events
WHEN NEW.from_status IS NOT NULL
BEGIN
  INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at)
    SELECT lower(hex(randomblob(16))), NEW.request_id, NEW.actor_id, NEW.actor_role, 'online_order.status_changed', NEW.branch_id,
      f.product_id, f.variant_qr_id,
      CASE WHEN NEW.to_status='cancelled' THEN f.quantity WHEN NEW.to_status='delivered' THEN 0 ELSE NULL END,
      json_object('orderId',NEW.order_id,'fulfillmentId',NEW.fulfillment_id,'fromStatus',NEW.from_status,'toStatus',NEW.to_status), NEW.created_at
    FROM owner_order_fulfillments f WHERE f.id=NEW.fulfillment_id;
END;

CREATE TRIGGER IF NOT EXISTS owner_phase3_expense_cash_requires_register
BEFORE INSERT ON owner_expenses
WHEN NEW.payment_method='cash'
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owner_cash_registers WHERE branch_id=NEW.branch_id AND closed_at IS NULL)
    THEN RAISE(ABORT, 'Cash expense requires an open branch register') END;
END;

-- Legacy transfers carry no audited cost-lot allocation. Keep their stock
-- unchanged and conservatively mark the resulting on-hand cost as unknown.
CREATE TRIGGER IF NOT EXISTS owner_phase3_transfer_cost_review
AFTER INSERT ON owner_branch_transfers
BEGIN
  INSERT INTO owner_inventory_cost_states (branch_id, product_id, variant_qr_id, unpriced_quantity, updated_at)
    SELECT branch_id, product_id, variant_qr_id, quantity, NEW.created_at
    FROM product_branch_inventory WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id
      AND branch_id IN (NEW.from_branch_id,NEW.to_branch_id)
  ON CONFLICT(branch_id, product_id, variant_qr_id) DO UPDATE SET unpriced_quantity=excluded.unpriced_quantity, updated_at=excluded.updated_at;
  UPDATE owner_inventory_cost_lots SET remaining_quantity=0
    WHERE product_id=NEW.product_id AND variant_qr_id=NEW.variant_qr_id AND branch_id IN (NEW.from_branch_id,NEW.to_branch_id);
END;
