-- Phase 4 adds customer rewards, promotions, courier assignment, notification
-- preferences, and an exchange ledger. Existing commerce tables and records are
-- left intact. Reward and exchange rules are deliberately unconfigured/off.

CREATE TABLE IF NOT EXISTS owner_phase4_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  rewards_enabled INTEGER NOT NULL DEFAULT 0 CHECK (rewards_enabled IN (0,1)),
  earning_points INTEGER CHECK (earning_points IS NULL OR earning_points BETWEEN 1 AND 1000000),
  earning_spend_iqd INTEGER CHECK (earning_spend_iqd IS NULL OR earning_spend_iqd BETWEEN 1 AND 1000000000000),
  point_value_iqd INTEGER CHECK (point_value_iqd IS NULL OR point_value_iqd BETWEEN 1 AND 1000000000),
  minimum_redeem_points INTEGER CHECK (minimum_redeem_points IS NULL OR minimum_redeem_points BETWEEN 1 AND 1000000000),
  points_expire_days INTEGER CHECK (points_expire_days IS NULL OR points_expire_days BETWEEN 1 AND 3650),
  combine_product_discounts INTEGER NOT NULL DEFAULT 0 CHECK (combine_product_discounts IN (0,1)),
  combine_promotions INTEGER NOT NULL DEFAULT 0 CHECK (combine_promotions IN (0,1)),
  combine_points INTEGER NOT NULL DEFAULT 0 CHECK (combine_points IN (0,1)),
  exchange_enabled INTEGER NOT NULL DEFAULT 0 CHECK (exchange_enabled IN (0,1)),
  exchange_period_days INTEGER CHECK (exchange_period_days IS NULL OR exchange_period_days BETWEEN 1 AND 365),
  updated_by TEXT REFERENCES accounts(id),
  updated_at TEXT,
  CHECK (rewards_enabled = 0 OR (earning_points IS NOT NULL AND earning_spend_iqd IS NOT NULL AND point_value_iqd IS NOT NULL AND minimum_redeem_points IS NOT NULL AND points_expire_days IS NOT NULL)),
  CHECK (exchange_enabled = 0 OR exchange_period_days IS NOT NULL)
);
INSERT OR IGNORE INTO owner_phase4_settings (singleton) VALUES (1);

CREATE TABLE IF NOT EXISTS owner_promo_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(code) BETWEEN 3 AND 40),
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent','fixed')),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 1000000000),
  minimum_order_iqd INTEGER NOT NULL DEFAULT 0 CHECK (minimum_order_iqd BETWEEN 0 AND 1000000000000),
  target_type TEXT NOT NULL DEFAULT 'all' CHECK (target_type IN ('all','product','category','customer')),
  target_id TEXT,
  branch_scope TEXT NOT NULL DEFAULT 'both' CHECK (branch_scope IN ('shop1','shop2','both')),
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  max_uses INTEGER CHECK (max_uses IS NULL OR max_uses BETWEEN 1 AND 100000000),
  max_uses_per_customer INTEGER CHECK (max_uses_per_customer IS NULL OR max_uses_per_customer BETWEEN 1 AND 1000000),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  combine_product_discounts INTEGER NOT NULL DEFAULT 0 CHECK (combine_product_discounts IN (0,1)),
  combine_points INTEGER NOT NULL DEFAULT 0 CHECK (combine_points IN (0,1)),
  created_by TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (expires_at > starts_at),
  CHECK (discount_type <> 'percent' OR amount <= 100)
);
CREATE INDEX IF NOT EXISTS owner_promo_codes_active_dates_idx ON owner_promo_codes(active, starts_at, expires_at);

CREATE TABLE IF NOT EXISTS owner_promo_redemptions (
  id TEXT PRIMARY KEY,
  promo_id TEXT NOT NULL REFERENCES owner_promo_codes(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  order_id TEXT NOT NULL UNIQUE,
  discount_iqd INTEGER NOT NULL CHECK (discount_iqd BETWEEN 1 AND 1000000000000),
  request_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_promo_redemptions_account_idx ON owner_promo_redemptions(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS owner_promo_redemptions_promo_idx ON owner_promo_redemptions(promo_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS owner_promo_redemption_guard
BEFORE INSERT ON owner_promo_redemptions
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM owner_promo_codes p WHERE p.id=NEW.promo_id AND p.active=1
      AND p.starts_at<=NEW.created_at AND p.expires_at>NEW.created_at
      AND (p.max_uses IS NULL OR p.uses<p.max_uses)
      AND (p.max_uses_per_customer IS NULL OR (SELECT COUNT(*) FROM owner_promo_redemptions r WHERE r.promo_id=p.id AND r.account_id=NEW.account_id)<p.max_uses_per_customer)
  ) THEN RAISE(ABORT, 'Promotion is inactive, expired, or at its usage limit') END;
END;
CREATE TRIGGER IF NOT EXISTS owner_promo_redemption_count
AFTER INSERT ON owner_promo_redemptions
BEGIN
  UPDATE owner_promo_codes SET uses=uses+1,updated_at=NEW.created_at WHERE id=NEW.promo_id;
END;
CREATE TRIGGER IF NOT EXISTS owner_promo_redemptions_no_update BEFORE UPDATE ON owner_promo_redemptions BEGIN SELECT RAISE(ABORT, 'Promotion redemption records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_promo_redemptions_no_delete BEFORE DELETE ON owner_promo_redemptions BEGIN SELECT RAISE(ABORT, 'Promotion redemption records are immutable'); END;

CREATE TABLE IF NOT EXISTS customer_loyalty_ledger (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('pending','earned','redeemed','reversed','expired')),
  points_delta INTEGER NOT NULL CHECK (points_delta BETWEEN -1000000000 AND 1000000000 AND points_delta <> 0),
  source_type TEXT NOT NULL CHECK (source_type IN ('online_order','redemption','order_reversal','expiration','owner_adjustment')),
  source_order_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  expiration_days INTEGER CHECK (expiration_days IS NULL OR expiration_days BETWEEN 1 AND 3650),
  actor_id TEXT REFERENCES accounts(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_loyalty_account_created_idx ON customer_loyalty_ledger(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_loyalty_order_idx ON customer_loyalty_ledger(source_order_id, event_type);
CREATE TABLE IF NOT EXISTS customer_loyalty_allocations (
  redemption_ledger_id TEXT NOT NULL REFERENCES customer_loyalty_ledger(id),
  earned_ledger_id TEXT NOT NULL REFERENCES customer_loyalty_ledger(id),
  points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 1000000000),
  created_at TEXT NOT NULL,
  PRIMARY KEY (redemption_ledger_id,earned_ledger_id)
);

CREATE TRIGGER IF NOT EXISTS customer_loyalty_redeem_guard
BEFORE INSERT ON customer_loyalty_ledger
WHEN NEW.event_type='redeemed'
BEGIN
  SELECT CASE WHEN NEW.points_delta >= 0 OR NOT EXISTS (
    SELECT 1 FROM owner_phase4_settings s WHERE s.singleton=1 AND s.rewards_enabled=1
      AND s.minimum_redeem_points IS NOT NULL AND -NEW.points_delta >= s.minimum_redeem_points
      AND s.point_value_iqd IS NOT NULL
  ) THEN RAISE(ABORT, 'Rewards are disabled or redemption is below the configured minimum') END;
  SELECT CASE WHEN COALESCE((
    SELECT SUM(CASE WHEN event_type IN ('earned','redeemed','reversed','expired')
      AND (event_type<>'earned' OR expires_at IS NULL OR expires_at>NEW.created_at)
      THEN points_delta ELSE 0 END)
    FROM customer_loyalty_ledger WHERE account_id=NEW.account_id
  ),0) < -NEW.points_delta THEN RAISE(ABORT, 'Insufficient loyalty points') END;
END;

CREATE TRIGGER IF NOT EXISTS customer_loyalty_no_update
BEFORE UPDATE ON customer_loyalty_ledger
BEGIN SELECT RAISE(ABORT, 'Loyalty ledger entries are immutable'); END;
CREATE TRIGGER IF NOT EXISTS customer_loyalty_no_delete
BEFORE DELETE ON customer_loyalty_ledger
BEGIN SELECT RAISE(ABORT, 'Loyalty ledger entries are immutable'); END;

CREATE TRIGGER IF NOT EXISTS customer_order_promo_guard
BEFORE INSERT ON orders
WHEN COALESCE(json_extract(NEW.payload, '$.promoCodeId'), '') <> ''
  OR COALESCE(CAST(json_extract(NEW.payload, '$.promoDiscountIqd') AS INTEGER),0) <> 0
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM owner_promo_redemptions r WHERE r.order_id=NEW.id
      AND r.account_id=NEW.account_id
      AND r.promo_id=json_extract(NEW.payload, '$.promoCodeId')
      AND r.discount_iqd=json_extract(NEW.payload, '$.promoDiscountIqd')
      AND r.discount_iqd BETWEEN 1 AND CAST(COALESCE(json_extract(NEW.payload, '$.subtotal'),0) AS INTEGER)
  ) THEN RAISE(ABORT, 'Promotion redemption was not recorded') END;
END;

CREATE TRIGGER IF NOT EXISTS customer_order_points_guard
BEFORE INSERT ON orders
WHEN COALESCE(CAST(json_extract(NEW.payload, '$.loyaltyRedemptionPoints') AS INTEGER), 0) > 0
  OR COALESCE(CAST(json_extract(NEW.payload, '$.loyaltyDiscountIqd') AS INTEGER),0) <> 0
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM customer_loyalty_ledger l WHERE l.account_id=NEW.account_id
      AND l.source_order_id=NEW.id AND l.event_type='redeemed'
      AND -l.points_delta=json_extract(NEW.payload, '$.loyaltyRedemptionPoints')
      AND EXISTS (SELECT 1 FROM owner_phase4_settings s WHERE s.singleton=1 AND s.rewards_enabled=1
        AND s.point_value_iqd IS NOT NULL
        AND CAST(json_extract(NEW.payload, '$.loyaltyDiscountIqd') AS INTEGER)=(-l.points_delta*s.point_value_iqd))
      AND COALESCE((SELECT SUM(a.points) FROM customer_loyalty_allocations a WHERE a.redemption_ledger_id=l.id),0)=-l.points_delta
  ) THEN RAISE(ABORT, 'Loyalty redemption was not recorded or does not match the saved order') END;
END;

CREATE TRIGGER IF NOT EXISTS customer_loyalty_allocation_guard
BEFORE INSERT ON customer_loyalty_allocations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM customer_loyalty_ledger r JOIN customer_loyalty_ledger e
      ON e.id=NEW.earned_ledger_id AND e.account_id=r.account_id
    WHERE r.id=NEW.redemption_ledger_id AND r.event_type='redeemed' AND e.event_type='earned'
      AND (e.expires_at IS NULL OR e.expires_at>NEW.created_at)
      AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='reversed:'||e.source_order_id)
      AND COALESCE((SELECT SUM(a.points) FROM customer_loyalty_allocations a WHERE a.earned_ledger_id=e.id),0)+NEW.points<=e.points_delta
  ) THEN RAISE(ABORT, 'Loyalty allocation exceeds an active earned points lot') END;
END;

CREATE TRIGGER IF NOT EXISTS customer_order_points_pending
AFTER INSERT ON orders
WHEN EXISTS (SELECT 1 FROM owner_phase4_settings s WHERE s.singleton=1 AND s.rewards_enabled=1)
BEGIN
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,expires_at,expiration_days,created_at)
  SELECT lower(hex(randomblob(16))),NEW.account_id,'pending',
    CAST((CAST(COALESCE(json_extract(NEW.payload,'$.rewardsEligibleSubtotal'),json_extract(NEW.payload,'$.subtotal')) AS INTEGER) * earning_points) / earning_spend_iqd AS INTEGER),
    'online_order',NEW.id,'pending:'||NEW.id,
    datetime(NEW.created_at,'+'||points_expire_days||' days'),points_expire_days,NEW.created_at
  FROM owner_phase4_settings WHERE singleton=1 AND rewards_enabled=1
    AND earning_points IS NOT NULL AND earning_spend_iqd IS NOT NULL
    AND CAST(COALESCE(json_extract(NEW.payload,'$.rewardsEligibleSubtotal'),json_extract(NEW.payload,'$.subtotal')) AS INTEGER) >= earning_spend_iqd
    AND CAST((CAST(COALESCE(json_extract(NEW.payload,'$.rewardsEligibleSubtotal'),json_extract(NEW.payload,'$.subtotal')) AS INTEGER) * earning_points) / earning_spend_iqd AS INTEGER) > 0;
END;

CREATE TRIGGER IF NOT EXISTS customer_order_points_earned
AFTER UPDATE OF payload ON orders
WHEN upper(COALESCE(json_extract(NEW.payload,'$.paymentStatus'),''))='PAID'
  AND lower(COALESCE(json_extract(NEW.payload,'$.status'),'')) IN ('delivered','completed','complete','تم التسليم','مكتمل','گەهاندن','تەواوبوو')
BEGIN
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,expires_at,created_at)
  SELECT lower(hex(randomblob(16))),p.account_id,'earned',p.points_delta,'online_order',p.source_order_id,
    'earned:'||p.source_order_id,
    CASE WHEN p.expiration_days IS NULL THEN NULL ELSE datetime(NEW.updated_at,'+'||p.expiration_days||' days') END,NEW.updated_at
  FROM customer_loyalty_ledger p
  WHERE p.source_order_id=NEW.id AND p.event_type='pending';
END;

CREATE TRIGGER IF NOT EXISTS owner_fulfillment_points_earned
AFTER UPDATE OF status ON owner_order_fulfillments
WHEN NEW.status='delivered'
  AND EXISTS (SELECT 1 FROM owner_order_fulfillments f WHERE f.order_id=NEW.order_id)
  AND NOT EXISTS (SELECT 1 FROM owner_order_fulfillments f WHERE f.order_id=NEW.order_id AND f.status<>'delivered')
BEGIN
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,expires_at,created_at)
  SELECT lower(hex(randomblob(16))),o.account_id,'earned',p.points_delta,'online_order',p.source_order_id,
    'earned:'||p.source_order_id,
    CASE WHEN p.expiration_days IS NULL THEN NULL ELSE datetime(NEW.updated_at,'+'||p.expiration_days||' days') END,NEW.updated_at
  FROM orders o JOIN customer_loyalty_ledger p ON p.source_order_id=o.id AND p.event_type='pending'
  WHERE o.id=NEW.order_id AND upper(COALESCE(json_extract(o.payload,'$.paymentStatus'),''))='PAID'
    ;
END;

CREATE TRIGGER IF NOT EXISTS customer_order_points_reversed
AFTER UPDATE OF payload ON orders
WHEN lower(COALESCE(json_extract(NEW.payload,'$.status'),'')) IN ('cancelled','canceled','rejected','ملغي','ملغى','هەڵوەشاوە')
BEGIN
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,created_at)
  SELECT lower(hex(randomblob(16))),account_id,'reversed',-points_delta,'order_reversal',source_order_id,
    'reversed:'||source_order_id,NEW.updated_at
  FROM customer_loyalty_ledger WHERE source_order_id=NEW.id AND event_type='earned';
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,created_at)
  SELECT lower(hex(randomblob(16))),account_id,'reversed',-points_delta,'order_reversal',source_order_id,
    'restore-redemption:'||source_order_id,NEW.updated_at
  FROM customer_loyalty_ledger WHERE source_order_id=NEW.id AND event_type='redeemed';
  INSERT OR IGNORE INTO customer_loyalty_ledger
    (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,created_at)
  SELECT lower(hex(randomblob(16))),e.account_id,'reversed',e.points_delta,'order_reversal',e.source_order_id,
    'reverse-expired:'||e.id,NEW.updated_at
  FROM customer_loyalty_ledger e JOIN customer_loyalty_ledger x ON x.idempotency_key='expired:'||e.id
  WHERE e.source_order_id=NEW.id AND e.event_type='earned';
END;

CREATE TABLE IF NOT EXISTS owner_couriers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  phone TEXT NOT NULL DEFAULT '' CHECK (length(phone) <= 60),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_by TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (branch_id,name)
);
CREATE INDEX IF NOT EXISTS owner_couriers_branch_active_idx ON owner_couriers(branch_id,active,name);

CREATE TABLE IF NOT EXISTS owner_fulfillment_couriers (
  fulfillment_id TEXT PRIMARY KEY REFERENCES owner_order_fulfillments(id),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  courier_id TEXT NOT NULL REFERENCES owner_couriers(id),
  assigned_by TEXT NOT NULL REFERENCES accounts(id),
  request_id TEXT NOT NULL UNIQUE,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_fulfillment_courier_branch_idx ON owner_fulfillment_couriers(branch_id,updated_at DESC);

CREATE TABLE IF NOT EXISTS owner_phase4_notification_preferences (
  actor_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'all' CHECK (branch_id IN ('shop1','shop2','all')),
  event_type TEXT NOT NULL CHECK (event_type IN ('new_order','sales','low_stock','employee_activity','stock_transfer','discount_expiring','discount_expired','exchange')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(actor_id,branch_id,event_type)
);

CREATE TABLE IF NOT EXISTS owner_exchanges (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  fulfillment_id TEXT NOT NULL REFERENCES owner_order_fulfillments(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  branch_id TEXT NOT NULL REFERENCES store_branches(id),
  source_product_id TEXT NOT NULL,
  source_variant_qr_id TEXT NOT NULL,
  source_quantity INTEGER NOT NULL CHECK (source_quantity BETWEEN 1 AND 1000000),
  replacement_product_id TEXT NOT NULL,
  replacement_variant_qr_id TEXT NOT NULL,
  replacement_quantity INTEGER NOT NULL CHECK (replacement_quantity BETWEEN 1 AND 1000000),
  source_inventory_before INTEGER NOT NULL CHECK (source_inventory_before BETWEEN 0 AND 1000000),
  replacement_inventory_before INTEGER NOT NULL CHECK (replacement_inventory_before BETWEEN 1 AND 1000000),
  price_difference_iqd INTEGER NOT NULL CHECK (price_difference_iqd >= 0),
  price_difference_payment_method TEXT NOT NULL CHECK (price_difference_payment_method IN ('not_required','cash','visa','fib','bank_transfer')),
  request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL REFERENCES accounts(id),
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner','employee')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_exchanges_branch_created_idx ON owner_exchanges(branch_id,created_at DESC);
CREATE INDEX IF NOT EXISTS owner_exchanges_order_idx ON owner_exchanges(order_id,created_at DESC);
CREATE TRIGGER IF NOT EXISTS owner_exchanges_validate
BEFORE INSERT ON owner_exchanges
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owner_phase4_settings WHERE singleton=1 AND exchange_enabled=1 AND exchange_period_days IS NOT NULL)
    THEN RAISE(ABORT, 'Exchanges are disabled') END;
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM product_branch_inventory WHERE product_id=NEW.source_product_id AND variant_qr_id=NEW.source_variant_qr_id AND branch_id=NEW.branch_id AND inventory_status='confirmed' AND quantity=NEW.source_inventory_before AND quantity+NEW.source_quantity<=1000000)
    THEN RAISE(ABORT, 'Returned item stock is unconfirmed or changed') END;
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM product_branch_inventory WHERE product_id=NEW.replacement_product_id AND variant_qr_id=NEW.replacement_variant_qr_id AND branch_id=NEW.branch_id AND inventory_status='confirmed' AND quantity=NEW.replacement_inventory_before AND quantity>=NEW.replacement_quantity)
    THEN RAISE(ABORT, 'Replacement stock is unconfirmed, changed, or insufficient') END;
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owner_order_fulfillments f WHERE f.id=NEW.fulfillment_id AND f.order_id=NEW.order_id AND f.branch_id=NEW.branch_id AND f.status='delivered' AND f.product_id=NEW.source_product_id AND lower(f.variant_qr_id)=lower(NEW.source_variant_qr_id) AND NEW.source_quantity<=f.quantity)
    THEN RAISE(ABORT, 'Returned item does not match the delivered order line') END;
  SELECT CASE WHEN COALESCE((SELECT SUM(e.source_quantity) FROM owner_exchanges e WHERE e.fulfillment_id=NEW.fulfillment_id AND e.source_product_id=NEW.source_product_id AND e.source_variant_qr_id=NEW.source_variant_qr_id),0)+NEW.source_quantity>(SELECT f.quantity FROM owner_order_fulfillments f WHERE f.id=NEW.fulfillment_id)
    THEN RAISE(ABORT, 'Delivered quantity has already been exchanged') END;
  SELECT CASE WHEN NEW.source_product_id=NEW.replacement_product_id AND NEW.source_variant_qr_id=NEW.replacement_variant_qr_id
    THEN RAISE(ABORT, 'An exchange must change the product variant') END;
  SELECT CASE WHEN (NEW.price_difference_iqd=0 AND NEW.price_difference_payment_method<>'not_required') OR (NEW.price_difference_iqd>0 AND NEW.price_difference_payment_method='not_required')
    THEN RAISE(ABORT, 'Price difference payment method does not match the exchange total') END;
END;
CREATE TRIGGER IF NOT EXISTS owner_exchanges_apply
AFTER INSERT ON owner_exchanges
BEGIN
  UPDATE product_branch_inventory SET quantity=NEW.source_inventory_before+NEW.source_quantity,updated_by=NEW.actor_id,updated_at=NEW.created_at WHERE product_id=NEW.source_product_id AND variant_qr_id=NEW.source_variant_qr_id AND branch_id=NEW.branch_id AND inventory_status='confirmed' AND quantity=NEW.source_inventory_before;
  UPDATE product_branch_inventory SET quantity=NEW.replacement_inventory_before-NEW.replacement_quantity,updated_by=NEW.actor_id,updated_at=NEW.created_at WHERE product_id=NEW.replacement_product_id AND variant_qr_id=NEW.replacement_variant_qr_id AND branch_id=NEW.branch_id AND inventory_status='confirmed' AND quantity=NEW.replacement_inventory_before;
  INSERT INTO owner_activity_log (id,request_id,actor_id,actor_role,action,branch_id,product_id,variant_qr_id,quantity_delta,details_json,created_at) VALUES (lower(hex(randomblob(16))),NEW.request_id,NEW.actor_id,NEW.actor_role,'exchange.completed',NEW.branch_id,NEW.replacement_product_id,NEW.replacement_variant_qr_id,-NEW.replacement_quantity,json_object('exchangeId',NEW.id,'orderId',NEW.order_id,'returnedProductId',NEW.source_product_id,'returnedQrId',NEW.source_variant_qr_id,'returnedQuantity',NEW.source_quantity,'priceDifferenceIqd',NEW.price_difference_iqd,'priceDifferencePaymentMethod',NEW.price_difference_payment_method),NEW.created_at);
END;
CREATE TRIGGER IF NOT EXISTS owner_exchanges_no_update BEFORE UPDATE ON owner_exchanges BEGIN SELECT RAISE(ABORT, 'Exchange records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS owner_exchanges_no_delete BEFORE DELETE ON owner_exchanges BEGIN SELECT RAISE(ABORT, 'Exchange records are immutable'); END;
