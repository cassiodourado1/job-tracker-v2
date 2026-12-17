import json
from pathlib import Path

from job_crawler.adapters_extra import (MAX_SITEMAPS, MAX_VAGAS_SITEMAP,
                                        coletar_sitemap, extrair_feed,
                                        extrair_jsonld_v2, parse_sitemap,
                                        parse_workable, slug_workable)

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
    vagas, subs, completa = parse_sitemap(
        (FIX / "sitemap.xml").read_text(), "Exemplo")
    assert [v.url for v in vagas] == [
        "https://exemplo.example/vagas/desenvolvedor-wordpress-pleno",
        "https://exemplo.example/vagas/123-desenvolvedor-drupal-senior"]
    assert "wordpress" in vagas[0].title.lower()
    assert subs == ["https://exemplo.example/sitemap-jobs.xml"]
    assert completa is True


def _sitemap_xml(urls):
    locs = "".join(f"<url><loc>{u}</loc></url>" for u in urls)
    return ('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            f"{locs}</urlset>")


def test_sitemap_caps_marcam_parcial():
    # Cap de vagas: 501 vagas no arquivo, so 500 entram -> parcial.
    urls = [f"https://exemplo.example/vagas/desenvolvedor-numero-{i}"
            for i in range(MAX_VAGAS_SITEMAP + 1)]
    vagas, subs, completa = parse_sitemap(_sitemap_xml(urls), "Exemplo")
    assert len(vagas) == MAX_VAGAS_SITEMAP and completa is False
    # Exatamente no cap, sem nada alem: completa.
    vagas, subs, completa = parse_sitemap(
        _sitemap_xml(urls[:MAX_VAGAS_SITEMAP]), "Exemplo")
    assert len(vagas) == MAX_VAGAS_SITEMAP and completa is True
    # Cap de sub-sitemaps: 6 subs, so 5 entram -> parcial.
    subs_urls = [f"https://exemplo.example/sitemap-{i}.xml"
                 for i in range(MAX_SITEMAPS + 1)]
    vagas, subs, completa = parse_sitemap(_sitemap_xml(subs_urls), "Exemplo")
    assert len(subs) == MAX_SITEMAPS and completa is False


def test_coletar_sitemap_completa_e_parcial():
    raiz = "https://exemplo.example/sitemap.xml"
    sub = "https://exemplo.example/sitemap-jobs.xml"
    respostas = {
        raiz: (200, _sitemap_xml([sub])),
        sub: (200, _sitemap_xml(
            ["https://exemplo.example/vagas/desenvolvedor-react-pleno"])),
    }

    class Cliente:
        def get(self, url):
            status, texto = respostas.get(url, (200, _sitemap_xml([])))
            return status, url, texto

    resultado = coletar_sitemap(Cliente(), raiz, "Exemplo")
    assert len(resultado.vagas) == 1 and resultado.completa is True

    # Sub-sitemap alem do cap nunca e visitado -> parcial.
    respostas[raiz] = (200, _sitemap_xml(
        [f"https://exemplo.example/sitemap-{i}.xml"
         for i in range(MAX_SITEMAPS + 1)]))
    resultado = coletar_sitemap(Cliente(), raiz, "Exemplo")
    assert resultado.completa is False and "parcial" in resultado.motivo


def test_jsonld_v2():
    vagas = extrair_jsonld_v2((FIX / "jsonld_v2.html").read_text(),
                              "https://exemplo.example/carreiras", "Fallback")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.external_id == "vaga-77" and v.salary_min == 8000
    assert v.salary_max == 11000 and v.salary_currency == "BRL"
    assert v.location == "Salvador, BA, BR" and not v.explicit_closed
    assert v.url == "https://exemplo.example/vagas/react-pleno"
