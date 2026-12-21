"""Aviso de limite de consultas do APinfo com HTTP 200 e sem vagas: vira
restricao temporaria (reagendamento pela politica), sem gravar, sem fechar
e sem mexer no cursor. HTML sintetico; nenhum portal e consultado."""
from datetime import timedelta

import pytest

from job_crawler import cli, db, politica
from job_crawler.adapters_centrais import aviso_cota_apinfo, coletar_apinfo
from job_crawler.http_client import FalhaTemporaria
from job_crawler.models import JobRecord

URL = "https://www.apinfo.com/apinfo/inc/list4.cfm"
AVISO = ("<html><body><p>Erro : 178.076-J - Seu limite de consultas esta "
         "temporariamente esgotado Por favor, tente mais tarde. Estamos "
         "restringindo o acesso a pesquisa de vagas</p></body></html>")
AVISO_ACENTUADO = ("<html><body>Erro : 178.076-J - Seu limite de consultas "
                   "est\u00e1 temporariamente esgotado. Estamos restringindo "
                   "o acesso \u00e0 pesquisa de vagas</body></html>")
CARD = ('<div class="box-vagas linha pd"><div class="info-data">Home Office '
        '- HO - 19/12/26</div><div class="cargo m-tb"><span>Dev</span></div>'
        '<div class="texto"><p><strong>Empresa .....:</strong> Exemplo<BR>'
        '<strong>Codigo</strong><a href="https://www.apinfo.com/apinfo/inc/'
        'enviecv.cfm?codvaga=111&amp;pkey=T">Envie</a></p></div></div>')
PAGINA_1 = (CARD + '<form METHOD="POST" ACTION="list4.cfm">'
            '<input type="hidden" name="pkey" value="abc"></form>'
            '<p>Pagina 1 de 108</p>')


class Cliente:
    def __init__(self, get_html, post_html=None):
        self.get_html = get_html
        self.post_html = post_html
        self.gets, self.posts = [], []

    def get(self, url):
        self.gets.append(url)
        return 200, url, self.get_html

    def post_form(self, url, dados):
        self.posts.append(dados)
        return 200, url, self.post_html


# ------------------------------------------------ deteccao do aviso
@pytest.mark.parametrize("html", [AVISO, AVISO_ACENTUADO])
def test_aviso_com_e_sem_acento_e_detectado(html):
    assert aviso_cota_apinfo(html) is True


def test_falso_positivo_vaga_normal_com_a_frase_no_texto():
    # Vaga real (tem card) que cita a frase na descricao: nao e aviso.
    html = CARD.replace("Exemplo<BR>", "Exemplo<BR>limite de consultas esgotado ")
    assert aviso_cota_apinfo(html) is False


def test_pagina_normal_sem_frase_nao_e_aviso():
    assert aviso_cota_apinfo("<html><p>Nenhuma vaga hoje</p></html>") is False


# ------------------------------------------------ coleta
def test_aviso_na_pagina_1_levanta_restricao_temporaria_sem_paginar():
    cliente = Cliente(AVISO)
    with pytest.raises(FalhaTemporaria) as erro:
        coletar_apinfo(cliente, URL)
    assert erro.value.motivo == "cota_temporaria"
    assert cliente.posts == []


def test_aviso_em_pagina_posterior_preserva_vagas_e_marca_adiamento():
    cliente = Cliente(PAGINA_1, post_html=AVISO_ACENTUADO)
    r = coletar_apinfo(cliente, URL, pagina_inicial=7)
    assert [v.external_id for v in r.vagas] == ["111"]   # pagina 1 valida
    assert r.completa is False
    assert r.proxima_pagina == 7                        # pagina interrompida
    assert r.adiamento == "cota_temporaria"
    assert [p["pag"] for p in cliente.posts] == ["7"]


# ------------------------------------------------ politica
def test_cota_e_temporaria_com_prazo_dobrando_ate_um_dia():
    assert politica.explicito("cota_temporaria") is False
    assert politica.prazo("cota_temporaria", 1) == timedelta(hours=12)
    assert politica.prazo("cota_temporaria", 2) == timedelta(hours=24)
    assert politica.prazo("cota_temporaria", 3) == timedelta(hours=24)


# ------------------------------------------------ rodada completa (PG real)
def _fonte_com_vagas(pg):
    with pg.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url, pagina_cursor) "
                    "VALUES ('apinfo', %s, 7) RETURNING id", (URL,))
        sid = cur.fetchone()["id"]
    antigas = [JobRecord(source="crawler:apinfo", company="E", title=f"V{i}",
                         url=f"https://ex.test/{i}", external_id=str(i))
               for i in range(3)]
    db.gravar_vagas(pg, antigas, source_id=sid)
    return sid


def test_rodada_com_aviso_retem_vagas_cursor_fonte_e_reagenda(pg, monkeypatch):
    sid = _fonte_com_vagas(pg)
    db.enfileirar_coletas(pg)
    job = db.pegar_job(pg)
    cliente = Cliente(AVISO)
    cli._processar_job(pg, cliente, job)

    assert len(cliente.gets) == 1          # uma tentativa, nada de rajada
    with pg.cursor() as cur:
        cur.execute("""SELECT enabled, pagina_cursor, last_status,
                         suspension_reason,
                         suspended_until - now() AS faltam
                       FROM crawler.sources WHERE id=%s""", (sid,))
        fonte = cur.fetchone()
        cur.execute("SELECT state FROM crawler.staging_jobs "
                    "WHERE source_id=%s", (sid,))
        estados = [r["state"] for r in cur.fetchall()]
        cur.execute("SELECT status FROM crawler.crawl_jobs WHERE id=%s",
                    (job["id"],))
        status_job = cur.fetchone()["status"]
    assert fonte["enabled"] is True                 # nao desativada
    assert fonte["pagina_cursor"] == 7              # cursor preservado
    assert fonte["suspension_reason"] == "cota_temporaria"
    assert fonte["last_status"] == "deferred"
    assert estados == ["active", "active", "active"]  # vagas retidas
    assert status_job == "deferred"
    # intervalo efetivo: 12 h no primeiro aviso
    assert timedelta(hours=11, minutes=50) < fonte["faltam"] <= timedelta(hours=12)
    # enquanto suspensa, a fila nao cria job novo para ela
    assert db.enfileirar_coletas(pg) == 0


class ClientePorPagina:
    """Pagina 1 por GET; POST devolve a resposta indicada por numero da pagina."""
    def __init__(self, respostas):
        self.respostas = respostas
        self.gets, self.posts = [], []

    def get(self, url):
        self.gets.append(url)
        return 200, url, PAGINA_1

    def post_form(self, url, dados):
        self.posts.append(dados["pag"])
        return 200, url, self.respostas[dados["pag"]]


CARD_2 = CARD.replace("codvaga=111", "codvaga=222")


def test_paginas_validas_seguidas_de_cota_persistem_e_adiam_na_mesma_rodada(pg):
    with pg.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES "
                    "('apinfo', %s) RETURNING id", (URL,))
        sid = cur.fetchone()["id"]
    antigas = [JobRecord(source="crawler:apinfo", company="E", title=f"V{i}",
                         url=f"https://ex.test/{i}", external_id=str(i))
               for i in range(3)]
    db.gravar_vagas(pg, antigas, source_id=sid)
    db.enfileirar_coletas(pg)
    job = db.pegar_job(pg)
    cliente = ClientePorPagina({"2": CARD_2, "3": AVISO_ACENTUADO})
    cli._processar_job(pg, cliente, job)

    assert cliente.posts == ["2", "3"]              # para na cota
    with pg.cursor() as cur:
        cur.execute("""SELECT enabled, pagina_cursor, last_status,
                         suspension_reason, consecutive_failures,
                         suspended_until - now() AS faltam
                       FROM crawler.sources WHERE id=%s""", (sid,))
        fonte = cur.fetchone()
        cur.execute("SELECT identity_key, state FROM crawler.staging_jobs "
                    "WHERE source_id=%s ORDER BY identity_key", (sid,))
        vagas = {r["identity_key"]: r["state"] for r in cur.fetchall()}
        cur.execute("SELECT status FROM crawler.crawl_jobs WHERE id=%s",
                    (job["id"],))
        status_job = cur.fetchone()["status"]
        cur.execute("SELECT status, pagination_complete, jobs_found "
                    "FROM crawler.runs WHERE source_id=%s", (sid,))
        run = cur.fetchone()
    assert fonte["enabled"] is True
    assert fonte["pagina_cursor"] == 3              # pagina interrompida
    assert fonte["last_status"] == "deferred"
    assert fonte["suspension_reason"] == "cota_temporaria"
    assert fonte["consecutive_failures"] == 1
    assert timedelta(hours=11, minutes=50) < fonte["faltam"] <= timedelta(hours=12)
    assert vagas == {"id:0": "active", "id:1": "active", "id:2": "active",
                     "id:111": "active", "id:222": "active"}
    assert status_job == "deferred"
    assert run == {"status": "deferred", "pagination_complete": False,
                   "jobs_found": 2}
    assert db.enfileirar_coletas(pg) == 0           # suspensa: nada na fila


def test_reincidencia_de_cota_adia_24_horas(pg):
    with pg.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES "
                    "('apinfo', %s) RETURNING id", (URL,))
        sid = cur.fetchone()["id"]
    db.enfileirar_coletas(pg)
    cli._processar_job(pg, Cliente(AVISO), db.pegar_job(pg))   # 1a cota
    with pg.cursor() as cur:
        cur.execute("UPDATE crawler.sources SET suspended_until = now() - "
                    "interval '1 second' WHERE id=%s", (sid,))
    db.enfileirar_coletas(pg)
    cli._processar_job(pg, Cliente(AVISO), db.pegar_job(pg))   # reincidencia
    with pg.cursor() as cur:
        cur.execute("""SELECT consecutive_failures,
                         suspended_until - now() AS faltam
                       FROM crawler.sources WHERE id=%s""", (sid,))
        fonte = cur.fetchone()
    assert fonte["consecutive_failures"] == 2
    assert timedelta(hours=23, minutes=50) < fonte["faltam"] <= timedelta(hours=24)
