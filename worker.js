const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: "This API currently supports read-only requests." }, 405);
      }

      if (url.pathname === "/api/health") {
        try {
          await env.DB.prepare("SELECT 1 AS ok").first();
          return json({ ok: true, service: "smartpick-api", database: "connected" });
        } catch (error) {
          return json({
            ok: false,
            service: "smartpick-api",
            database: "not_ready",
            message: "The database may need its initial schema applied."
          }, 503);
        }
      }

      if (url.pathname === "/api/categories") {
        try {
          const result = await env.DB.prepare(
            "SELECT id, name, slug, description FROM categories WHERE is_active = 1 ORDER BY sort_order, name"
          ).all();
          return json({ categories: result.results || [] });
        } catch (error) {
          return json({ error: "Catalogue database is not initialized yet." }, 503);
        }
      }

      if (url.pathname === "/api/products") {
        try {
          const category = url.searchParams.get("category");
          const search = (url.searchParams.get("q") || "").trim().slice(0, 100);
          const featured = url.searchParams.get("featured") === "1";
          const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 48, 1), 100);

          let sql = `
            SELECT p.id, p.title, p.slug, p.short_description, p.description,
                   p.image_url, p.is_featured, p.tags, p.updated_at,
                   c.name AS category, c.slug AS category_slug
            FROM products p
            JOIN categories c ON c.id = p.category_id
            WHERE p.publication_status = 'published' AND c.is_active = 1
          `;
          const params = [];

          if (category) {
            sql += " AND c.slug = ?";
            params.push(category);
          }
          if (search) {
            sql += " AND (p.title LIKE ? OR p.short_description LIKE ? OR p.tags LIKE ?)";
            const term = `%${search}%`;
            params.push(term, term, term);
          }
          if (featured) sql += " AND p.is_featured = 1";
          sql += " ORDER BY p.is_featured DESC, p.updated_at DESC LIMIT ?";
          params.push(limit);

          const result = await env.DB.prepare(sql).bind(...params).all();
          const products = result.results || [];

          if (products.length) {
            const ids = products.map(product => product.id);
            const placeholders = ids.map(() => "?").join(",");
            const linksResult = await env.DB.prepare(
              `SELECT product_id, marketplace_code, product_url, affiliate_url,
                      currency_code, displayed_price, price_checked_at, is_available
               FROM product_marketplace_links
               WHERE product_id IN (${placeholders}) AND is_available = 1`
            ).bind(...ids).all();

            const linksByProduct = {};
            for (const link of linksResult.results || []) {
              (linksByProduct[link.product_id] ||= []).push(link);
            }
            for (const product of products) {
              try { product.tags = JSON.parse(product.tags || "[]"); }
              catch { product.tags = []; }
              product.marketplaces = linksByProduct[product.id] || [];
            }
          }

          return json({ products });
        } catch (error) {
          return json({ error: "Unable to load products. Check that the initial database schema has been applied." }, 503);
        }
      }

      return json({ error: "API route not found." }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
