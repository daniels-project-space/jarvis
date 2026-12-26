import "server-only";

// Shopping concierge: Google Shopping (UK) -> product cards with cutout-style
// images on frames, three at a time.
// Cheapest live price for a product query (UK) — shared by shop_search and the
// price-watch cron. Returns the best match or null.
export async function cheapestPrice(query: string): Promise<{ priceNum: number; title: string; url: string } | null> {
  const { searchShopping } = await import("../search");
  const rows = (await searchShopping(query)).filter((r) => r.priceNum > 0);
  if (!rows.length) return null;
  rows.sort((a, b) => a.priceNum - b.priceNum);
  const r = rows[0];
  return { priceNum: r.priceNum, title: r.title, url: r.link };
}

