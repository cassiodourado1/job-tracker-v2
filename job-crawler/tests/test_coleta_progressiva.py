"""Paginacao progressiva das centrais (#75 corrigido): cursor persistente,
rodada parcial que nao fecha, revalidacao so por prova da API do GitHub,
data fixa so no GeekHunter. Fixtures sinteticas; PG real nos casos de banco
(CRAWLER_TEST_DATABASE_URL)."""
import json
from datetime import datetime, timezone

import psycopg
import pytest

from job_crawler import cli, db
from job_crawler.adapters_centrais import (
    _rodada, coletar_geekhunter, coletar_github_vagas, coletar_programathor,
    parse_github_vagas)
from job_crawler.models import JobRecord, ResultadoColeta

AGORA = datetime(2026, 12, 19, 12, tzinfo=timezone.utc)


def _issue(numero, titulo="[Remoto] Dev Back-end na Empresa Exemplo",
           labels=()):
    return {"number": numero, "state": "open", "title": titulo,
            "html_url": f"https://github.com/backend-br/vagas/issues/{numero}",
            "created_at": "2026-12-18T10:00:00Z", "body": "x",
            "labels": [{"name": n} for n in labels]}


# ------------------------------------------------ regra de fixas (GitHub)
def test_filtro_remove_so_as_fixas_de_regras_reais():
    payload = [
        _issue(11028, "[EN-US] - Rules for advertising job openings."),
        _issue(11027, "[PT-BR] - Regras para divulgação de vagas."),
        _issue(7263, "ATENÇÃO: Leia nossas regras", labels=["⚠️ Avisos"]),
        _issue(8571, "[Remoto] It Jobs (Strider/ Micro 1)",
               labels=["Stale"]),
        _issue(8580, "[Nova Lima, Brasil] Full Cycle Developer (Júnior)"),
    ]
    vagas = parse_github_vagas(payload, "GitHub", "backend-br/vagas")
    assert [v.external_id for v in vagas] == [
        "backend-br/vagas#8571", "backend-br/vagas#8580"]


def test_velrino_sem_travessao_nao_usa_empresa_como_local():
    payload = [{"number": 5, "state": "open",
                "title": "[Empresa Exemplo] Dev Python",
                "html_url": "https://github.com/velrino/jobs/issues/5",
                "created_at": "2026-12-15T10:00:00Z", "body": "",
                "labels": []}]
    (vaga,) = parse_github_vagas(payload, "GitHub Velrino", "velrino/jobs")
    assert vaga.company == "Empresa Exemplo"
    assert vaga.location is None  # sem regiao explicita
    assert vaga.title == "Dev Python"


def test_velrino_internacional_preservada_com_regiao():
    payload = [{"number": 6, "state": "open",
                "title": "[Acme] Staff Engineer \u2014 USA / Remote",
                "html_url": "https://github.com/velrino/jobs/issues/6",
                "created_at": "2026-12-15T10:00:00Z", "body": "",
                "labels": []}]
    (vaga,) = parse_github_vagas(payload, "GitHub Velrino", "velrino/jobs")
    assert vaga.location == "USA / Remote"
    assert vaga.work_model == "remoto"


# ------------------------------------------------ paginacao
def test_rodada_sempre_le_pagina_1_e_segue_do_cursor():
    assert _rodada(2, 3) == [1, 2, 3]
    assert _rodada(1, 3) == [1, 2, 3]
    assert _rodada(7, 3) == [1, 7, 8]


def test_github_pagina_curta_da_api_e_fim_e_cursor_volta_ao_inicio():
    class Cli:
        def get(self, url):
            return 200, url, json.dumps([_issue(1)])  # menos de 100

    r = coletar_github_vagas(Cli(), "https://github.com/backend-br/vagas")
    assert r.completa is True and r.proxima_pagina == 2


def test_github_cursor_avanca_quando_rodada_nao_acaba():
    paginas = []

    class Cli:
        def get(self, url):
            paginas.append(url)
            itens = [_issue(int(url.rsplit("page=", 1)[1]) * 1000 + i)
                     for i in range(100)]
            return 200, url, json.dumps(itens)

    r = coletar_github_vagas(Cli(), "https://github.com/velrino/jobs",
                             pagina_inicial=9, orcamento=2)
    assert [u.rsplit("page=", 1)[1] for u in paginas] == ["1", "9"]
    assert r.completa is False and r.proxima_pagina == 10
    assert len(r.vagas) == 200


def test_programathor_pagina_sem_cards_nao_e_fim():
    class Cli:
        def get(self, url):
            return 200, url, "<html>quebrada</html>"

    r = coletar_programathor(Cli(), "https://programathor.com.br/jobs-city/remoto")
    assert r.completa is False and r.proxima_pagina == 2


# ------------------------------------------------ revalidacao: so GitHub
def test_so_github_revalida_e_so_em_rodada_parcial():
    parcial = ResultadoColeta([], completa=False)
    completa = ResultadoColeta([], completa=True)
    assert cli._deve_revalidar("github-vagas", parcial) is True
    assert cli._deve_revalidar("github-vagas", completa) is False
    for kind in ("apinfo", "geekhunter", "programathor", "solides"):
        assert cli._deve_revalidar(kind, parcial) is False


class _Fila:
    """Conexao falsa: so o necessario para _revalidar."""
    def __init__(self):
        self.commits = 0
        self.rollbacks = 0

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1


def _revalidar_com(monkeypatch, respostas):
    vaga = {"identity_key": "id:1", "url": "x",
            "external_id": "backend-br/vagas#42"}
    monkeypatch.setattr(db, "vagas_para_revalidar",
                        lambda *a, **k: [vaga])
    urls = []

    class Cli:
        def get(self, url):
            urls.append(url)
            return respostas(url)

    fonte = {"id": 1, "kind": "github-vagas"}
    base = ResultadoColeta([], completa=False)
    r = cli._revalidar(_Fila(), Cli(), fonte, base)
    return r.verificacoes, urls


API = "https://api.github.com/repos/backend-br/vagas/issues/42"


def test_api_open_com_numero_confere_confirma(monkeypatch):
    ver, urls = _revalidar_com(monkeypatch, lambda u: (
        200, u, json.dumps({"number": 42, "state": "open"})))
    assert ver == (("id:1", "aberta"),) and urls == [API]


def test_api_closed_fecha_por_prova_explicita(monkeypatch):
    ver, _ = _revalidar_com(monkeypatch, lambda u: (
        200, u, json.dumps({"number": 42, "state": "closed"})))
    assert ver == (("id:1", "fechada"),)


def test_api_404_conta_ausencia(monkeypatch):
    ver, _ = _revalidar_com(monkeypatch, lambda u: (404, u, ""))
    assert ver == (("id:1", "ausente"),)


@pytest.mark.parametrize("resp", [
    lambda u: (200, u, "<html>Pagina generica 200</html>"),
    lambda u: (200, "https://github.com/", json.dumps(
        {"number": 42, "state": "open"})),           # redirecionou
    lambda u: (200, u, json.dumps({"number": 7, "state": "open"})),
    lambda u: (200, u, json.dumps({"number": 42, "state": "weird"})),
    lambda u: (503, u, ""),
    lambda u: (404, "https://github.com/", ""),          # 404 redirecionado
])
def test_sem_prova_especifica_nada_muda(monkeypatch, resp):
    ver, _ = _revalidar_com(monkeypatch, resp)
    assert ver == ()


def test_erro_de_banco_na_revalidacao_isola_e_desfaz(monkeypatch):
    def quebra(*a, **k):
        raise psycopg.OperationalError("banco caiu")

    monkeypatch.setattr(db, "vagas_para_revalidar", quebra)
    fila = _Fila()
    base = ResultadoColeta([], completa=False)
    r = cli._revalidar(fila, None, {"id": 1, "kind": "github-vagas"}, base)
    assert r is base and r.verificacoes == ()
    assert fila.rollbacks == 1


def test_bloqueio_na_revalidacao_propaga(monkeypatch):
    from job_crawler.http_client import BlockedError

    def bloqueia(u):
        raise BlockedError("http_403", "bloqueado")

    with pytest.raises(BlockedError):
        _revalidar_com(monkeypatch, bloqueia)


def _geek_pagina(n):
    return (f'<li id="job-dev-{n}"><h3><a href="https://www.geekhunter.com/pt/'
            f'emp/jobs/dev-{n}">Dev {n}</a></h3><p>Publicada há 2 dias</p>'
            "</li>")


def _cliente_geek(respostas):
    class Cli:
        def __init__(self):
            self.urls = []

        def get(self, url):
            self.urls.append(url)
            n = int(url.rsplit("page=", 1)[1]) if "page=" in url else 1
            corpo = respostas(n)
            if corpo is None:
                return 404, url, ""
            return 200, url, corpo
    return Cli()


def test_geekhunter_pagina_21_e_lida_sem_teto_total():
    cli_ = _cliente_geek(lambda n: _geek_pagina(n))
    r = coletar_geekhunter(cli_, "https://www.geekhunter.com/pt/vagas",
                           pagina_inicial=21)
    # Rodada: pagina 1 (novidades) e 21, 22, 23; sem corte em 20
    assert cli_.urls == ["https://www.geekhunter.com/pt/vagas",
                         "https://www.geekhunter.com/pt/vagas?page=21",
                         "https://www.geekhunter.com/pt/vagas?page=22",
                         "https://www.geekhunter.com/pt/vagas?page=23"]
    assert r.completa is False and r.proxima_pagina == 24
    assert len(r.vagas) == 4


@pytest.mark.parametrize("respostas,motivo_pagina", [
    (lambda n: None if n == 22 else _geek_pagina(n), 22),        # 404
    (lambda n: "<html>sem cards</html>" if n == 22 else _geek_pagina(n), 22),
    (lambda n: _geek_pagina(1) if n == 22 else _geek_pagina(n), 22),  # repetida
])
def test_geekhunter_reinicia_em_404_vazia_ou_repetida_sempre_parcial(
        respostas, motivo_pagina):
    cli_ = _cliente_geek(respostas)
    r = coletar_geekhunter(cli_, "https://www.geekhunter.com/pt/vagas",
                           pagina_inicial=21)
    assert r.completa is False
    assert r.proxima_pagina == 2  # recomeca do inicio, nao fecha nada
    assert r.motivo and "nao e fim" in r.motivo


# ------------------------------------------------ discover: rodizio
def test_discover_rodizio_pega_as_menos_checadas_primeiro():
    seeds = [{"name": "A"}, {"name": "B"}, {"name": "C"}]
    checagens = {"b": datetime(2026, 12, 18, tzinfo=timezone.utc),
                 "c": datetime(2026, 12, 10, tzinfo=timezone.utc)}
    ordem = [s["name"] for s in cli.ordenar_por_checagem(seeds, checagens)]
    assert ordem == ["A", "C", "B"]  # nunca checada, mais antiga, recente
    # nenhuma semente some: rodizio so reordena
    assert sorted(ordem) == ["A", "B", "C"]


# ------------------------------------------------ banco (PG real)
def _fonte(pg, kind, url):
    with pg.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES (%s,%s) "
                    "RETURNING id", (kind, url))
        return cur.fetchone()["id"]


def _vaga(source, ident, published=None, title="Dev"):
    return JobRecord(source=source, company="Empresa", title=title,
                     url=f"https://ex.test/{ident}", external_id=ident,
                     published_at=published)


def test_fonte_carrega_pagina_cursor_e_cursor_minimo_2(pg):
    sid = _fonte(pg, "apinfo", "https://www.apinfo.com/apinfo/inc/list4.cfm")
    db.salvar_cursor(pg, sid, 7)
    with pg.cursor() as cur:  # mesma consulta do _processar_job
        cur.execute("SELECT s.* FROM crawler.sources s WHERE s.id = %s", (sid,))
        fonte = cur.fetchone()
    assert fonte["pagina_cursor"] == 7
    db.salvar_cursor(pg, sid, 0)
    with pg.cursor() as cur:
        cur.execute("SELECT pagina_cursor FROM crawler.sources WHERE id=%s", (sid,))
        assert cur.fetchone()["pagina_cursor"] == 2


def test_recoleta_nunca_rejuvenesce_a_vaga(pg):
    g = _fonte(pg, "geekhunter", "https://www.geekhunter.com/pt/vagas")
    a = _fonte(pg, "apinfo", "https://www.apinfo.com/apinfo/inc/list4.cfm")
    d1 = datetime(2026, 12, 17, tzinfo=timezone.utc)
    d2 = datetime(2026, 12, 18, tzinfo=timezone.utc)
    db.gravar_vagas(pg, [_vaga("crawler:geekhunter", "g1", d1)], source_id=g)
    db.gravar_vagas(pg, [_vaga("crawler:geekhunter", "g1", d2)], source_id=g)
    db.gravar_vagas(pg, [_vaga("crawler:apinfo", "a1", d1)], source_id=a)
    db.gravar_vagas(pg, [_vaga("crawler:apinfo", "a1", d2)], source_id=a)
    db.gravar_vagas(pg, [_vaga("crawler:apinfo", "a1", None)], source_id=a)
    with pg.cursor() as cur:
        cur.execute("SELECT source_id, published_at FROM crawler.staging_jobs")
        datas = {r["source_id"]: r["published_at"] for r in cur.fetchall()}
    assert datas[g] == d1                 # GeekHunter: primeira data fica
    assert datas[a] == d1                 # demais: data mais nova nao entra
    # Correcao para data MAIS ANTIGA entra (a vaga so envelhece).
    d0 = datetime(2025, 1, 26, tzinfo=timezone.utc)
    db.gravar_vagas(pg, [_vaga("crawler:apinfo", "a1", d0)], source_id=a)
    # NULL nao apaga a data conhecida em nenhuma fonte
    with pg.cursor() as cur:
        cur.execute("SELECT published_at, posted_at FROM crawler.staging_jobs "
                    "WHERE source_id=%s", (a,))
        linha = cur.fetchone()
        assert linha["published_at"] == d0
        assert linha["posted_at"] == d0


def test_ausencia_so_fecha_depois_de_tres_rodadas_com_404(pg):
    s = _fonte(pg, "github-vagas", "https://github.com/backend-br/vagas")
    db.gravar_vagas(pg, [_vaga("crawler:github-vagas", "x#1")], source_id=s)
    for rodada in (1, 2):
        db.aplicar_verificacoes(pg, s, (("id:x#1", "ausente"),))
        with pg.cursor() as cur:
            cur.execute("SELECT state, miss_count FROM crawler.staging_jobs")
            assert cur.fetchone() == {"state": "active", "miss_count": rodada}
    fechadas = db.aplicar_verificacoes(pg, s, (("id:x#1", "ausente"),))
    assert fechadas == 1
    with pg.cursor() as cur:
        cur.execute("SELECT state FROM crawler.staging_jobs")
        assert cur.fetchone()["state"] == "closed"


def test_renovacao_de_last_seen_so_com_aberta_confirmada(pg):
    s = _fonte(pg, "github-vagas", "https://github.com/backend-br/vagas")
    db.gravar_vagas(pg, [_vaga("crawler:github-vagas", "x#2")], source_id=s)
    with pg.cursor() as cur:
        cur.execute("UPDATE crawler.staging_jobs SET last_seen_at = "
                    "now() - interval '5 days', miss_count = 2")
    db.aplicar_verificacoes(pg, s, ())  # sem prova: nada muda
    with pg.cursor() as cur:
        cur.execute("SELECT miss_count, last_seen_at < now() - interval '4 days' "
                    "AS antigo FROM crawler.staging_jobs")
        linha = cur.fetchone()
    assert linha["miss_count"] == 2 and linha["antigo"] is True
    db.aplicar_verificacoes(pg, s, (("id:x#2", "aberta"),))
    with pg.cursor() as cur:
        cur.execute("SELECT miss_count, last_seen_at > now() - interval '1 minute' "
                    "AS novo FROM crawler.staging_jobs")
        linha = cur.fetchone()
    assert linha["miss_count"] == 0 and linha["novo"] is True


def test_fechada_por_api_fecha_imediatamente(pg):
    s = _fonte(pg, "github-vagas", "https://github.com/backend-br/vagas")
    db.gravar_vagas(pg, [_vaga("crawler:github-vagas", "x#3")], source_id=s)
    assert db.aplicar_verificacoes(pg, s, (("id:x#3", "fechada"),)) == 1
