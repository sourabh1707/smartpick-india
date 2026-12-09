const COOKIE_NAME = "sp_admin";
const SESSION_SECONDS = 8 * 60 * 60;
const MARKETPLACES = new Set(["IN", "US", "UK", "CA", "AU"]);
const RESEARCH = new Set(["pending", "researching", "verified", "rejected"]);
const PUBLICATION = new Set(["draft", "published", "archived"]);

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }
});
function b64(bytes) {
  let s = ""; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function unb64(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(s + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
async function newSession(secret) {
  const payload = b64(new TextEncoder().encode(JSON.stringify({exp: Math.floor(Date.now()/1000)+SESSION_SECONDS})));
  return payload + "." + b64(await hmac(payload, secret));
}
async function hasSession(request, secret) {
  if (!secret || secret.length < 32) return false;
  const part = (request.headers.get("Cookie") || "").split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE_NAME+"="));
  if (!part) return false;
  const bits = part.slice(COOKIE_NAME.length+1).split(".");
  if (bits.length !== 2) return false;
  try {
    const expected = await hmac(bits[0], secret), actual = unb64(bits[1]);
    if (expected.length !== actual.length) return false;
    let diff = 0; for (let i=0;i<expected.length;i++) diff |= expected[i]^actual[i];
    if (diff) return false;
    return JSON.parse(new TextDecoder().decode(unb64(bits[0]))).exp > Math.floor(Date.now()/1000);
  } catch { return false; }
}
const sessionCookie = (value, age) => COOKIE_NAME+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+age;
const sameOrigin = (req, url) => req.headers.get("Origin") === url.origin;
const text = (v, max) => String(v ?? "").trim().slice(0,max);
const slugify = v => text(v,160).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,90);
const httpsUrl = v => !v || /^https:\/\//i.test(v);
function validate(body) {
  const title=text(body.title,160), category_id=Number(body.category_id);
  if (!title) return {error:"Product title is required."};
  if (!Number.isInteger(category_id) || category_id<1) return {error:"Choose a valid category."};
  const image_url=text(body.image_url,1000);
  if (!httpsUrl(image_url) && !/^\/media\/generated\/\d+\.png$/.test(image_url)) return {error:"Image URL must use HTTPS or be a saved SmartPick-generated image."};
  const links=[], seen=new Set();
  for (const item of (Array.isArray(body.marketplaces)?body.marketplaces:[]).slice(0,5)) {
    const code=text(item.marketplace_code,2).toUpperCase();
    if (!MARKETPLACES.has(code) || seen.has(code)) continue;
    const product_url=text(item.product_url,1500), affiliate_url=text(item.affiliate_url,1500);
    if (!httpsUrl(product_url)||!httpsUrl(affiliate_url)) return {error:"Marketplace links must use HTTPS."};
    if (!product_url && !affiliate_url) continue;
    seen.add(code); links.push({marketplace_code:code,product_url,affiliate_url,currency_code:text(item.currency_code,3).toUpperCase(),displayed_price:text(item.displayed_price,40)});
  }
  const tags=Array.isArray(body.tags)?body.tags.map(x=>text(x,40)).filter(Boolean).slice(0,20):text(body.tags,1000).split(",").map(x=>x.trim()).filter(Boolean).slice(0,20);
  return {value:{title,slug:slugify(body.slug||title),category_id,short_description:text(body.short_description,300),description:text(body.description,8000),image_url,product_type:"physical",research_status:RESEARCH.has(body.research_status)?body.research_status:"pending",publication_status:PUBLICATION.has(body.publication_status)?body.publication_status:"draft",is_featured:body.is_featured?1:0,tags:JSON.stringify(tags),marketplaces:links}};
}
async function getAdminProducts(DB) {
  const rows=await DB.prepare("SELECT p.*, c.name AS category_name FROM products p JOIN categories c ON c.id=p.category_id ORDER BY p.updated_at DESC,p.id DESC").all();
  const products=rows.results||[]; if(!products.length)return [];
  const ids=products.map(p=>p.id), marks=ids.map(()=>"?").join(",");
  const linkRows=await DB.prepare("SELECT product_id,marketplace_code,product_url,affiliate_url,currency_code,displayed_price FROM product_marketplace_links WHERE product_id IN ("+marks+")").bind(...ids).all();
  const grouped={}; for(const link of linkRows.results||[])(grouped[link.product_id]||=[]).push(link);
  return products.map(p=>({...p,tags:(()=>{try{return JSON.parse(p.tags||"[]")}catch{return []}})(),marketplaces:grouped[p.id]||[]}));
}
async function replaceLinks(DB,id,links) {
  await DB.prepare("DELETE FROM product_marketplace_links WHERE product_id=?").bind(id).run();
  for(const x of links) await DB.prepare("INSERT INTO product_marketplace_links (product_id,marketplace_code,product_url,affiliate_url,currency_code,displayed_price,price_checked_at,is_available,updated_at) VALUES (?,?,?,?,?,?,NULL,1,CURRENT_TIMESTAMP)").bind(id,x.marketplace_code,x.product_url,x.affiliate_url,x.currency_code,x.displayed_price).run();
}
export default {
  async fetch(request, env) {
    const url=new URL(request.url), path=url.pathname;
    const generatedMatch=path.match(/^\/media\/generated\/(\d+)\.png$/);
    if(generatedMatch && request.method==="GET") {
      if(!env.GENERATED_IMAGES)return new Response("Image storage is not configured.",{status:503});
      const object=await env.GENERATED_IMAGES.get("products/"+generatedMatch[1]+".png");
      if(!object)return new Response("Generated image not found.",{status:404});
      return new Response(object.body,{headers:{"content-type":"image/png","cache-control":"public, max-age=31536000, immutable","x-content-type-options":"nosniff"}});
    }
    if(path==="/sitemap.xml" && (request.method==="GET"||request.method==="HEAD")) {
      // Until individual product URLs exist, expose only the real, indexable homepage.
      const xml='<?xml version="1.0" encoding="UTF-8"?>'
        +'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        +'<url><loc>https://smartpick-india.sourabhholikar.workers.dev/</loc></url>'
        +'</urlset>';
      return new Response(request.method==="HEAD"?null:xml,{headers:{
        "content-type":"application/xml; charset=utf-8",
        "cache-control":"public, max-age=3600",
        "x-content-type-options":"nosniff"
      }});
    }
    if(path.startsWith("/api/")) {
      if(path==="/api/health" && request.method==="GET") {
        try { await env.DB.prepare("SELECT 1 AS ok").first(); return json({ok:true,service:"smartpick-api",database:"connected",adminConfigured:Boolean(env.ADMIN_PASSWORD&&env.SESSION_SECRET)}); }
        catch { return json({ok:false,service:"smartpick-api",database:"not_ready"},503); }
      }
      if(path==="/api/admin/login" && request.method==="POST") {
        if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
        if(!env.ADMIN_PASSWORD||!env.SESSION_SECRET||env.SESSION_SECRET.length<32)return json({error:"Admin secrets are not configured in Worker settings."},503);
        let body;try{body=await request.json()}catch{return json({error:"Invalid JSON."},400)}
        if(typeof body.password!=="string"||body.password!==env.ADMIN_PASSWORD)return json({error:"Incorrect password."},401);
        return json({ok:true},200,{"set-cookie":sessionCookie(await newSession(env.SESSION_SECRET),SESSION_SECONDS)});
      }
      if(path==="/api/admin/logout" && request.method==="POST") {
        if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
        return json({ok:true},200,{"set-cookie":sessionCookie("",0)});
      }
      if(path.startsWith("/api/admin/")) {
        if(!await hasSession(request,env.SESSION_SECRET))return json({error:"Authentication required."},401);
        if(path==="/api/admin/me"&&request.method==="GET")return json({ok:true,authenticated:true});
        if(path==="/api/admin/categories"&&request.method==="GET") {
          const r=await env.DB.prepare("SELECT id,name,slug FROM categories WHERE is_active=1 ORDER BY sort_order,name").all();
          return json({categories:r.results||[]});
        }
        if(path==="/api/admin/products"&&request.method==="GET")return json({products:await getAdminProducts(env.DB)});
        if(path==="/api/admin/products/import"&&request.method==="POST") {
          if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
          let body;try{body=await request.json()}catch{return json({error:"Invalid JSON."},400)}
          const items=Array.isArray(body)?body:body.products;
          if(!Array.isArray(items)||!items.length)return json({error:"Provide a JSON object with a non-empty products array."},400);
          if(items.length>20)return json({error:"Import up to 20 products per file."},400);
          const categoryRows=await env.DB.prepare("SELECT id,slug FROM categories WHERE is_active=1").all();
          const categoryMap=new Map((categoryRows.results||[]).map(x=>[x.slug,x.id]));
          const results=[];
          for(let index=0;index<items.length;index++){
            const item=items[index]||{};
            const categoryId=Number(item.category_id)||categoryMap.get(text(item.category_slug,100));
            if(!categoryId){results.push({index:index+1,title:text(item.title,160),status:"error",message:"Unknown category_slug."});continue;}
            const checked=validate({...item,category_id:categoryId,publication_status:PUBLICATION.has(item.publication_status)?item.publication_status:"draft"});
            if(checked.error){results.push({index:index+1,title:text(item.title,160),status:"error",message:checked.error});continue;}
            const p=checked.value;
            const duplicate=await env.DB.prepare("SELECT id FROM products WHERE slug=?").bind(p.slug).first();
            if(duplicate){results.push({index:index+1,title:p.title,status:"skipped",message:"Slug already exists."});continue;}
            const cat=await env.DB.prepare("SELECT id FROM categories WHERE id=? AND is_active=1").bind(p.category_id).first();
            if(!cat){results.push({index:index+1,title:p.title,status:"error",message:"Category not found."});continue;}
            try{
              const inserted=await env.DB.prepare("INSERT INTO products (title,slug,category_id,short_description,description,image_url,product_type,research_status,publication_status,is_featured,tags,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)").bind(p.title,p.slug,p.category_id,p.short_description,p.description,p.image_url,p.product_type,p.research_status,p.publication_status,p.is_featured,p.tags).run();
              const id=inserted.meta.last_row_id;
              await replaceLinks(env.DB,id,p.marketplaces);
              results.push({index:index+1,id,title:p.title,status:"imported"});
            }catch(error){results.push({index:index+1,title:p.title,status:"error",message:"Could not save product; check slug uniqueness and marketplace data."});}
          }
          return json({ok:true,results,imported:results.filter(x=>x.status==="imported").length,skipped:results.filter(x=>x.status==="skipped").length,errors:results.filter(x=>x.status==="error").length});
        }
        const generateMatch=path.match(/^\/api\/admin\/products\/(\d+)\/generate-image$/);
        if(generateMatch&&request.method==="POST") {
          if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
          if(!env.AI||!env.GENERATED_IMAGES)return json({error:"AI image generation is not configured yet. Enable the AI and R2 bindings in Cloudflare, then retry."},503);
          const id=Number(generateMatch[1]);
          const product=await env.DB.prepare("SELECT p.id,p.title,p.short_description,c.name AS category_name FROM products p JOIN categories c ON c.id=p.category_id WHERE p.id=?").bind(id).first();
          if(!product)return json({error:"Product not found."},404);
          const title=String(product.title||"product").slice(0,140);
          const category=String(product.category_name||"everyday product");
          const description=String(product.short_description||"").slice(0,220);
          const lampLike=/lamp|light|lighting|desk light/i.test(title+" "+description);
          const productSpecific=lampLike
            ? "The main subject must unmistakably be a single modern LED desk lamp: a slim adjustable lamp arm or stem with a clearly visible horizontal LED light bar/head, a stable weighted desk base, realistic joints and a power control. Show the complete lamp, not a ceiling light, floor lamp, table ornament or abstract sculpture."
            : "The main subject must unmistakably be the product type named in the title. Show one complete, plausible product, with its key form and components clearly visible. Do not substitute a different product from the same broad category.";
          const prompt="Create a clean, high-quality photorealistic concept illustration for a product-discovery website. Product name: "+title+". Category: "+category+". Product description: "+description+". "+productSpecific+" Use a front three-quarter product view, centered composition, soft studio lighting, simple pale neutral background, realistic proportions and materials. Keep the product large and clearly recognizable. No text, no logos, no brand marks, no watermark, no packaging claims, no unrelated props. This is AI-generated illustrative artwork inspired by the product description, not an exact manufacturer photograph.";
          try {
            const result=await env.AI.run("@cf/black-forest-labs/flux-1-schnell",{prompt});
            if(!result||!result.image)throw new Error("The image model returned no image.");
            const binary=atob(result.image),bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
            await env.GENERATED_IMAGES.put("products/"+id+".png",bytes,{httpMetadata:{contentType:"image/png",cacheControl:"public, max-age=31536000, immutable"}});
            const imageUrl="/media/generated/"+id+".png";
            await env.DB.prepare("UPDATE products SET image_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(imageUrl,id).run();
            return json({ok:true,id,image_url:imageUrl});
          } catch(error) { return json({error:"Image generation failed: "+text(error&&error.message,240)},502); }
        }
        if(path==="/api/admin/products"&&request.method==="POST") {
          if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
          let body;try{body=await request.json()}catch{return json({error:"Invalid JSON."},400)}
          const checked=validate(body);if(checked.error)return json({error:checked.error},400);
          const p=checked.value, cat=await env.DB.prepare("SELECT id FROM categories WHERE id=? AND is_active=1").bind(p.category_id).first();
          if(!cat)return json({error:"Selected category does not exist."},400);
          try {
            const r=await env.DB.prepare("INSERT INTO products (title,slug,category_id,short_description,description,image_url,product_type,research_status,publication_status,is_featured,tags,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)").bind(p.title,p.slug||("product-"+Date.now()),p.category_id,p.short_description,p.description,p.image_url,p.product_type,p.research_status,p.publication_status,p.is_featured,p.tags).run();
            const id=r.meta.last_row_id;await replaceLinks(env.DB,id,p.marketplaces);return json({ok:true,id},201);
          } catch {return json({error:"Could not save product. Check that its slug is unique."},409)}
        }
        const match=path.match(/^\/api\/admin\/products\/(\d+)$/);
        if(match&&request.method==="PUT") {
          if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
          let body;try{body=await request.json()}catch{return json({error:"Invalid JSON."},400)}
          const checked=validate(body);if(checked.error)return json({error:checked.error},400);
          const p=checked.value,id=Number(match[1]),cat=await env.DB.prepare("SELECT id FROM categories WHERE id=? AND is_active=1").bind(p.category_id).first();
          if(!cat)return json({error:"Selected category does not exist."},400);
          try {
            const r=await env.DB.prepare("UPDATE products SET title=?,slug=?,category_id=?,short_description=?,description=?,image_url=?,research_status=?,publication_status=?,is_featured=?,tags=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(p.title,p.slug||("product-"+id),p.category_id,p.short_description,p.description,p.image_url,p.research_status,p.publication_status,p.is_featured,p.tags,id).run();
            if(!r.meta.changes)return json({error:"Product not found."},404);
            await replaceLinks(env.DB,id,p.marketplaces);return json({ok:true,id});
          } catch {return json({error:"Could not update product. Check that its slug is unique."},409)}
        }
        if(match&&request.method==="DELETE") {
          if(!sameOrigin(request,url))return json({error:"Invalid request origin."},403);
          const r=await env.DB.prepare("DELETE FROM products WHERE id=?").bind(Number(match[1])).run();
          if(!r.meta.changes)return json({error:"Product not found."},404);return json({ok:true});
        }
        return json({error:"Admin API route not found."},404);
      }
      if(request.method!=="GET"&&request.method!=="HEAD")return json({error:"Method not allowed."},405);
      if(path==="/api/categories") {
        const r=await env.DB.prepare("SELECT id,name,slug,description FROM categories WHERE is_active=1 ORDER BY sort_order,name").all();
        return json({categories:r.results||[]});
      }
      if(path==="/api/products") {
        const category=url.searchParams.get("category"), search=(url.searchParams.get("q")||"").trim().slice(0,100), featured=url.searchParams.get("featured")==="1";
        const limit=Math.min(Math.max(Number(url.searchParams.get("limit"))||48,1),100);
        let sql="SELECT p.id,p.title,p.slug,p.short_description,p.description,p.image_url,p.is_featured,p.tags,p.updated_at,c.name AS category,c.slug AS category_slug FROM products p JOIN categories c ON c.id=p.category_id WHERE p.publication_status='published' AND c.is_active=1";
        const params=[];if(category){sql+=" AND c.slug=?";params.push(category)}
        if(search){sql+=" AND (p.title LIKE ? OR p.short_description LIKE ? OR p.tags LIKE ?)";const term="%"+search+"%";params.push(term,term,term)}
        if(featured)sql+=" AND p.is_featured=1";sql+=" ORDER BY p.is_featured DESC,p.updated_at DESC LIMIT ?";params.push(limit);
        const r=await env.DB.prepare(sql).bind(...params).all(),products=r.results||[];
        if(products.length){const ids=products.map(p=>p.id),marks=ids.map(()=>"?").join(",");
          const lr=await env.DB.prepare("SELECT product_id,marketplace_code,product_url,affiliate_url,currency_code,displayed_price,price_checked_at,is_available FROM product_marketplace_links WHERE product_id IN ("+marks+") AND is_available=1").bind(...ids).all();
          const grouped={};for(const x of lr.results||[])(grouped[x.product_id]||=[]).push(x);
          for(const p of products){try{p.tags=JSON.parse(p.tags||"[]")}catch{p.tags=[]}p.marketplaces=grouped[p.id]||[]}
        }
        return json({products});
      }
      return json({error:"API route not found."},404);
    }
    return env.ASSETS.fetch(request);
  }
};
