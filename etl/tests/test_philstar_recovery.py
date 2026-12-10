from datetime import datetime, timedelta
from src import philstar_recovery as r

NOW = datetime(2026, 12, 11, 7, tzinfo=r.news.MANILA_TZ)


class Store:
    def __init__(self):
        self.rows = []

    def _request(self, method, table, query):
        assert method == "GET" and table == "fuel_news_articles"
        return [{"canonical_url": p.item.canonical_url} for p in self.rows]

    def write_article(self, parsed):
        self.rows.append(parsed)


def test_recover_and_repeat():
    repo = Store()
    def fetch(url):
        if url in r.INDEXES:
            return f'<a href="{r.SEED}?utm_medium=rss">story</a><a href="/business/2026/12/09/22/other">other</a>'
        if url == r.SEED:
            return '<meta property="og:title" content="Fuel prices going up today">'
        return '<title>Sports today</title>'
    assert r.recover(repo, NOW, fetch) == 1
    assert repo.rows[0].item.published_at.day == 8
    assert repo.rows[0].source.key == "philstar_headlines"
    assert r.recover(repo, NOW, fetch) == 0


def test_dates_and_hosts():
    assert not r.candidate(r.SEED.replace("www.philstar.com", "www.philstar.com.example"), NOW.date())
    assert not r.candidate(r.SEED, NOW.date() + timedelta(days=11))
    assert r.candidate(r.SEED, NOW.date() + timedelta(days=10))
    assert not r.candidate(r.SEED, NOW.date() - timedelta(days=4))


def test_recover_when_indexes_fail():
    def fetch(url):
        if url != r.SEED:
            raise TimeoutError()
        return "<title>Fuel prices going up today | Philstar.com</title>"
    assert r.recover(Store(), NOW, fetch) == 1
