PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  category_id INTEGER NOT NULL,
  short_description TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  product_type TEXT NOT NULL DEFAULT 'physical',
  research_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (research_status IN ('pending', 'researching', 'verified', 'rejected')),
  publication_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (publication_status IN ('draft', 'published', 'archived')),
  is_featured INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE IF NOT EXISTS product_marketplace_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  marketplace_code TEXT NOT NULL,
  product_url TEXT NOT NULL DEFAULT '',
  affiliate_url TEXT NOT NULL DEFAULT '',
  currency_code TEXT NOT NULL DEFAULT '',
  displayed_price TEXT NOT NULL DEFAULT '',
  price_checked_at TEXT,
  is_available INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (product_id, marketplace_code),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_products_publication
  ON products(publication_status, is_featured);
CREATE INDEX IF NOT EXISTS idx_products_category
  ON products(category_id, publication_status);
CREATE INDEX IF NOT EXISTS idx_marketplace_product
  ON product_marketplace_links(product_id, marketplace_code);

INSERT OR IGNORE INTO categories (name, slug, description, sort_order) VALUES
  ('Technology', 'technology', 'Gadgets, computer accessories and useful electronics.', 1),
  ('Home & Kitchen', 'home-kitchen', 'Everyday essentials and practical home tools.', 2),
  ('Automotive', 'automotive', 'Car accessories, maintenance and DIY equipment.', 3),
  ('Everyday Finds', 'everyday-finds', 'Useful products that solve everyday problems.', 4);
