"""Recover missed Philippine Star fuel stories from the last 14 Manila dates."""
import logging
import re
import urllib.request
from datetime import datetime, timedelta
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

from . import fuel_news as news

ROOT = "https://www.philstar.com"
INDEXES = (ROOT + "/tags/fuel-prices", ROOT + "/tags/oil-prices")
# One missed permalink, automatically ignored once outside the recovery window.
SEED = ROOT + "/headlines/2026/12/08/2575385/fuel-prices-going-today"
PATH = re.compile(r"/(headlines|business)/(\d{4}/\d{2}/\d{2})/(\d+)/[a-z0-9-]+/?", re.I)


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.links = []
        self.meta = {}
        self.title = ""
        self.in_title = False
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag == "a" and attr.get("href"):
            self.links.append(attr["href"])
        if tag == "title":
            self.in_title = True
        if tag == "meta" and attr.get("content"):
            key = attr.get("property") or attr.get("name") or attr.get("itemprop") or ""
            self.meta[key.lower()] = attr["content"].strip()

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": news.USER_AGENT})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as response:
        data = response.read(2_000_001)
        if len(data) > 2_000_000:
            raise ValueError("Philstar page exceeded size limit")
        return data.decode("utf-8", "replace")


def candidate(link, today):
    try:
        parts = urlsplit(urljoin(ROOT, link))
        if parts.scheme != "https" or parts.netloc not in ("www.philstar.com", "philstar.com"):
            return None
        match = PATH.fullmatch(parts.path)
        if not match:
            return None
        section, stamp, ident = match.groups()
        day = datetime.strptime(stamp, "%Y/%m/%d").date()
        if 0 <= (today - day).days < 14:
            return ident, (ROOT + parts.path.rstrip("/"), section.lower(), day)
    except ValueError:
        return None


def recover(repo, now, fetch=download):
    today = now.astimezone(news.MANILA_TZ).date()
    first = today - timedelta(days=13)
    links = [SEED]
    indexes = 0
    for url in INDEXES:
        try:
            page = Page(fetch(url))
            if not any(PATH.fullmatch(urlsplit(x).path) for x in page.links):
                raise ValueError("No article links")
            links.extend(page.links)
            indexes += 1
        except Exception as exc:
            logging.warning("Archive unavailable %s (%s)", url, type(exc).__name__)
    candidates = {}
    for link in links:
        entry = candidate(link, today)
        if entry:
            candidates.setdefault(*entry)
    rows = repo._request("GET", "fuel_news_articles", query=(
        ("select", "canonical_url"), ("published_at", "gte." + first.isoformat() + "T00:00:00+08:00"),
        ("limit", "1000"),
    ))
    known = {entry[0] for row in rows if (entry := candidate(row["canonical_url"], today))}
    pending = [(k, v) for k, v in candidates.items() if k not in known]
    # Prefer fuel-related slugs over unrelated navigation links.
    pending.sort(key=lambda pair: (bool(re.search(r"fuel|oil-|gasoline|diesel|pump-|rollback",
                                                   pair[1][0])), pair[1][2]), reverse=True)
    written = errors = 0
    for ident, (url, section, day) in pending[:20]:
        try:
            page = Page(fetch(url))
            title = (page.meta.get("og:title") or page.title).split(" | ")[0].strip()
            if not title or "just a moment" in title.lower():
                raise ValueError("Missing publisher title")
            published = news._parse_feed_datetime(page.meta.get("article:published_time")
                                                  or page.meta.get("datepublished"))
            if published is None:
                published = datetime.combine(day, datetime.min.time(), news.MANILA_TZ)
            if published > now or published.astimezone(news.MANILA_TZ).date() < first:
                continue
            source = news.SOURCE_BY_KEY["philstar_" + section]
            item = news.FeedItem(None, url, title[:300], "", published)
            if not news.is_fuel_news_candidate(item):
                continue
            repo.write_article(news.parse_article(source, item, fetched_at=now))
            written += 1
            print("Recovered", url, published.isoformat())
        except Exception as exc:
            errors += 1
            logging.warning("Recovery failed for %s (%s)", url, type(exc).__name__)
    print(f"Philstar archives={indexes} recent_links={len(candidates)} written={written} errors={errors}")
    if not indexes or errors:
        print("::warning::Philstar archive coverage incomplete. Review recovery logs.")
    return written


if __name__ == "__main__":
    recover(news.SupabaseNewsRepository(), datetime.now(news.MANILA_TZ))
