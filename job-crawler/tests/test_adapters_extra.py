import json
from pathlib import Path

from job_crawler.adapters_extra import (extrair_feed, extrair_jsonld_v2,
                                        parse_sitemap, parse_workable,
                                        slug_workable)

FIX = Path(__file__).parent / "fixtures"


def test_workable_parse_e_slug():
    assert slug_workable("https://apply.workable.com/bxblue/") == "bxblue"
    assert slug_workable("https://apply.workable.com/j/ABC") is None
    assert slug_workable("https://exemplo.example/bxblue") is None
    payload = json.loads((FIX / "workable_widget.json").read_text())
    vagas = parse_workable(payload, "empresa-exemplo", "Fallback")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.source == "crawler:workable" and v.external_id == "ABC123"
    assert v.company == "Empresa Exemplo" and v.work_model == "remoto"
    assert v.identity_key == "id:ABC123"
    assert v.published_at.year == 2026


def test_feed_atom_dedupe():
    vagas = extrair_feed((FIX / "feed_atom.xml").read_text(), "Exemplo")
    assert len(vagas) == 1
    assert vagas[0].external_id == "urn:vaga:42"
    assert vagas[0].description == "Remoto PJ"


def test_feed_rss():
    vagas = extrair_feed((FIX / "feed.xml").read_text(), "Exemplo")
    assert len(vagas) == 1 and vagas[0].title == "Dev PHP Senior"


def test_sitemap():
    vagas, subs = parse_sitemap((FIX / "sitemap.xml").read_text(), "Exemplo")
    assert [v.url for v in vagas] == [
        "https://exemplo.example/vagas/desenvolvedor-wordpress-pleno",
        "https://exemplo.example/vagas/123-desenvolvedor-drupal-senior"]
    assert "wordpress" in vagas[0].title.lower()
    assert subs == ["https://exemplo.example/sitemap-jobs.xml"]


def test_jsonld_v2():
    vagas = extrair_jsonld_v2((FIX / "jsonld_v2.html").read_text(),
                              "https://exemplo.example/carreiras", "Fallback")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.external_id == "vaga-77" and v.salary_min == 8000
    assert v.salary_max == 11000 and v.salary_currency == "BRL"
    assert v.location == "Salvador, BA, BR" and not v.explicit_closed
    assert v.url == "https://exemplo.example/vagas/react-pleno"
