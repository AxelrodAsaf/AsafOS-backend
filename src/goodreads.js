import { parse } from "acorn";
import { load } from "cheerio";

const origin = "https://www.goodreads.com";

async function request(path, params) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`Goodreads returned HTTP ${response.status}.`);
  return response.text();
}

async function shelfWidget(user, type, shelf, count) {
  const script = await request(`/review/${type}_widget/${user}`, {
    shelf, num_books: count, sort: "date_updated", order: "d"
  });
  // Read the widget's HTML literal without running third-party JavaScript.
  const declarations = parse(script, { ecmaVersion: "latest" }).body
    .flatMap(statement => statement.declarations ?? []);
  const html = declarations.find(entry => entry.id.name === "widget_code")?.init;
  if (html?.type !== "Literal" || typeof html.value !== "string") {
    throw new Error("Goodreads widget markup is missing.");
  }
  const $ = load(html.value);
  const header = $("h2 a").attr("href");
  const shelfUrl = new URL(header || "/", origin);
  if (!new RegExp(`^/review/list/${user}(?:-|$)`).test(shelfUrl.pathname) ||
      shelfUrl.searchParams.get("shelf") !== shelf) {
    throw new Error("Goodreads returned an unexpected shelf.");
  }
  return $;
}

function httpsUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value, origin);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function currentBookFromWidgets($, updates) {
  const cover = $(".gr_grid_book_container img").first();
  const title = cover.attr("alt")?.trim();
  const link = httpsUrl(cover.parent().attr("href"));
  const imageUrl = httpsUrl(cover.attr("src"));
  if (!title || !link || !imageUrl) return null;

  // The grid has no byline. Only associate activity with the same book.
  const fullTitle = cover.parent().attr("title");
  const update = updates(".update").filter((_, element) =>
    updates(element).find(".bookTitle").text().trim() === fullTitle &&
    httpsUrl(updates(element).find(".updateImage img").attr("src")) === imageUrl
  ).first();
  const author = update.find(".authorName").text().trim();
  return author ? { title, link, imageUrl, author } : null;
}

async function ratingsShelf(user, limit) {
  const $ = await shelfWidget(user, "custom", "read", Math.min(limit, 100));
  return $(".gr_custom_each_container_").toArray().map(element => {
    const row = $(element);
    const titleLink = row.find(".gr_custom_title_ a");
    return {
      title: titleLink.text().trim(),
      author: row.find(".gr_custom_author_ a").text().trim(),
      link: httpsUrl(titleLink.attr("href")),
      imageUrl: httpsUrl(row.find(".gr_custom_book_container_ img").attr("src")),
      rating: row.find('.gr_custom_rating_ img[src$="/gr_flat_red_star_active.png"]').length
    };
  }).filter(book => book.title && book.author && book.link && book.imageUrl &&
    book.rating >= 1 && book.rating <= 5).slice(0, limit);
}

export async function fetchGoodreadsData(user, limit = 25, shelf) {
  if (!/^\d+$/.test(user)) throw new Error("A numeric GOODREADS_USER_ID is required.");
  const widgets = {};
  async function check(name, loadWidget) {
    try {
      const result = await loadWidget();
      widgets[name] = "success";
      return result;
    } catch {
      widgets[name] = "fail";
      return null;
    }
  }

  async function activity() {
    const $ = load(await request("/widgets/user_update_widget", {
      user, num_updates: 20, width: 250, height: 400
    }));
    if (!$("#gr_reviews_widget").length) throw new Error("Activity widget is missing.");
    return $;
  }

  const [grid, updates, ratings] = await Promise.all([
    shelf === "read" ? null : check("grid", () => shelfWidget(user, "grid", "currently-reading", 5)),
    shelf === "read" ? null : check("activity", activity),
    shelf === "currently-reading" ? null : check("ratings", () => ratingsShelf(user, limit))
  ]);
  return {
    currentBook: grid && updates ? currentBookFromWidgets(grid, updates) : null,
    ratedBooks: ratings ?? [],
    widgets
  };
}
