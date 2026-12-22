"""Testes fontes Telegram (previa publica t.me/s). Fixtures sinteticas:
nenhum nome, empresa, e-mail ou URL real de vaga."""
from datetime import datetime, timedelta, timezone

import pytest

from job_crawler.adapters_telegram import (
    CANAIS_TELEGRAM, coletar_telegram, parse_telegram)
from job_crawler.discovery import detectar_plataforma


def _msg(msg_id, texto, quando="2026-12-22T10:00:00+00:00",
         handle="javascriptbrvagas"):
    tempo = (f'<a class="tgme_widget_message_date" '
             f'href="https://t.me/{handle}/{msg_id}">'
             f'<time datetime="{quando}">10:00</time></a>') if quando else ""
    corpo = texto.replace("\n", "<br>")
    return (f'<div class="tgme_widget_message" '
            f'data-post="{handle}/{msg_id}">'
            f'<div class="tgme_widget_message_text">{corpo}</div>'
            f"{tempo}</div>")


HTML = (
    _msg(101, "Vaga: Desenvolvedor Front-End Senior React/TypeScript\n"
              "Empresa: Exemplo Tecnologia\n"
              "Contrato PJ, trabalho 100% remoto.\n"
              "Envie o curriculo para vagas@exemplo.invalid")
    + _msg(102, "Desenvolvedor PHP Pleno Laravel e Vue\n"
                "Modelo remoto, CLT. Ingles e diferencial.")
    + _msg(103, "Desenvolvedor Front-End Junior React\n"
                "Remoto, para quem esta comecando.")
    + _msg(104, "Full Stack Senior Node.js e Angular\n"
                "Presencial em Sao Paulo, ingles avancado obrigatorio.")
    + _msg(105, "Curso de React e TypeScript\n"
                "Turma aberta, inscreva-se no curso.")
    + _msg(106, "Desenvolvedor WordPress Pleno\n"
                "Hibrido em Salvador, Bahia.")
    + _msg(101, "Desenvolvedor Front-End Senior React/TypeScript\n"
                "Remoto.")
    + _msg(107, "Vaga: Desenvolvedor Front-End Senior React/TypeScript\n"
                "Empresa: Exemplo Tecnologia\n"
                "Contrato PJ, trabalho 100% remoto.")
    + _msg(108, "Desenvolvedor Drupal Senior\n"
                "Remoto.", quando=None)
    + _msg(109, "Analista de Dados Senior\n"
                "Remoto, SQL e BI.")
)


def test_parse_telegram_filtro_e_campos():
    vagas = parse_telegram(HTML, "javascriptbrvagas",
                           "JavaScript Brasil Vagas")
    # 103 junior, 104 presencial+ingles, 105 curso, 109 sem stack fora;
    # 101 duplicado por id, 107 republicacao empresa+titulo fora.
    assert [v.external_id for v in vagas] == [
        "javascriptbrvagas:101", "javascriptbrvagas:102",
        "javascriptbrvagas:106", "javascriptbrvagas:108"]
    v = vagas[0]
    assert v.source == "crawler:telegram"
    assert v.company == "Exemplo Tecnologia"
    assert v.title == "Desenvolvedor Front-End Senior React/TypeScript"
    assert v.url == "https://t.me/javascriptbrvagas/101"
    assert v.work_model == "remoto"
    assert v.contract_type == "PJ"
    assert v.seniority == "Senior"
    assert v.published_at == datetime(2026, 12, 22, 10,
                                      tzinfo=timezone.utc)
    assert "vagas@exemplo.invalid" in v.description
    assert vagas[1].seniority == "Pleno"
    assert vagas[1].contract_type == "CLT"
    assert vagas[2].location == "Bahia"
    # Sem datetime na fonte: data desconhecida, nunca inferida.
    assert vagas[3].published_at is None


def test_parse_telegram_outro_canal_ignorado():
    html = _msg(201, "Desenvolvedor React Senior\nRemoto.",
                handle="phpbrasilvagas")
    assert parse_telegram(html, "javascriptbrvagas") == []
    vagas = parse_telegram(html, "phpbrasilvagas", "PHP Brasil Vagas")
    assert vagas[0].external_id == "phpbrasilvagas:201"
    assert vagas[0].company == "PHP Brasil Vagas"


class _ClienteTelegram:
    """Pagina 1 recente; ?before= devolve pagina antiga e para."""
    def __init__(self, agora):
        self.urls = []
        recente = (agora - timedelta(days=1)).isoformat()
        antiga = (agora - timedelta(days=30)).isoformat()
        self.paginas = {
            "https://t.me/s/phpbrasilvagas": (
                _msg(301, "Desenvolvedor PHP Senior\nRemoto.",
                     quando=recente, handle="phpbrasilvagas")
                + _msg(300, "Desenvolvedor WordPress Pleno\nRemoto.",
                       quando=recente, handle="phpbrasilvagas")),
            "https://t.me/s/phpbrasilvagas?before=300": (
                _msg(299, "Desenvolvedor PHP Pleno\nRemoto.",
                     quando=antiga, handle="phpbrasilvagas")),
        }

    def get(self, url):
        self.urls.append(url)
        return 200, url, self.paginas[url]


def test_coletar_telegram_pagina_ate_janela_e_parcial():
    agora = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)
    cliente = _ClienteTelegram(agora)
    resultado = coletar_telegram(
        cliente, "https://t.me/s/phpbrasilvagas", "PHP Brasil Vagas",
        agora=agora)
    assert cliente.urls == [
        "https://t.me/s/phpbrasilvagas",
        "https://t.me/s/phpbrasilvagas?before=300"]
    assert [v.external_id for v in resultado.vagas] == [
        "phpbrasilvagas:301", "phpbrasilvagas:300",
        "phpbrasilvagas:299"]
    # Fluxo nao prova encerramento: parcial declarada sempre.
    assert resultado.completa is False
    assert "ausencia suspenso" in resultado.motivo


def test_coletar_telegram_canal_fora_do_piloto_recusado():
    with pytest.raises(ValueError):
        coletar_telegram(object(), "https://t.me/s/canalexemplo")
    with pytest.raises(ValueError):
        coletar_telegram(object(), "https://exemplo.invalid/s/x")


def test_discovery_detecta_canais_telegram():
    assert len(CANAIS_TELEGRAM) == 25
    for handle in CANAIS_TELEGRAM:
        plataforma, suportada = detectar_plataforma(
            f"https://t.me/s/{handle}")
        assert plataforma == "telegram"
        assert suportada is False
    for url in ("https://t.me/s/javascriptbrvagas",
                "https://t.me/phpbrasilvagas"):
        plataforma, suportada = detectar_plataforma(url)
        assert plataforma == "telegram"
        assert suportada is False
    # Link generico de Telegram em pagina de empresa nao vira fonte.
    assert detectar_plataforma("https://t.me/empresaexemplo") == (None, False)


def test_modalidade_remoto_brasil_e_hibrido_sc():
    # Remoto de qualquer lugar do Brasil passa, sem limitar a Bahia.
    html = (
        _msg(401, "Desenvolvedor React Senior\n"
                  "Empresa em Sao Paulo, trabalho 100% remoto.")
        + _msg(402, "Desenvolvedor Vue Pleno\n"
                    "Hibrido em Florianopolis, Santa Catarina.")
        + _msg(403, "Desenvolvedor Node Pleno\n"
                    "Hibrido em Sao Paulo.")
        + _msg(404, "Desenvolvedor PHP Senior\n"
                    "Presencial em Joinville, Santa Catarina.")
        + _msg(405, "Desenvolvedor Angular Pleno\n"
                    "Presencial em Salvador, Bahia.")
        + _msg(406, "Desenvolvedor TypeScript Senior\n"
                    "Contratacao PJ, inicio imediato."))
    vagas = parse_telegram(html, "javascriptbrvagas")
    # 403 hibrido fora de BA/SC e 404 presencial fora da Bahia fora;
    # 406 sem modalidade declarada passa para o tracker decidir.
    assert [v.external_id for v in vagas] == [
        "javascriptbrvagas:401", "javascriptbrvagas:402",
        "javascriptbrvagas:405", "javascriptbrvagas:406"]


def test_noticia_e_curso_com_vaga_fora():
    html = (
        _msg(501, "Ultimas vagas para o WordCamp Exemplo 2026!\n"
                  "Evento de WordPress, garanta seu ingresso.")
        + _msg(502, "Curso de React para desenvolvedor\n"
                    "Vagas limitadas, inscreva-se.")
        + _msg(503, "WordPress 9.0 e lancado\n"
                    "Novidades da plataforma."))
    assert parse_telegram(html, "javascriptbrvagas") == []


def test_meta_352_fontes_25_canais_telegram():
    # Meta do Cassio (22/12/2026): 327 fontes + 25 Telegram = 352.
    from job_crawler.adapters_telegram import CANAIS_TELEGRAM
    from job_crawler.discovery import detectar_plataforma
    assert len(CANAIS_TELEGRAM) == 25
    assert len(set(CANAIS_TELEGRAM)) == 25
    for handle in CANAIS_TELEGRAM:
        assert detectar_plataforma(
            f"https://t.me/s/{handle}") == ("telegram", False)


def test_digest_varias_vagas_por_mensagem_sem_duplicar():
    # Digest sintetico no formato do canal-digest: cabecalho, uma
    # entrada por vaga com link proprio, repeticao exata dentro do
    # digest, junior e hibrido fora de BA/SC fora por entrada.
    def entrada(titulo, meta, link):
        return (f"<b>{titulo}</b><br>{meta}<br>"
                f'🔗 <a href="{link}">exemplo.invalid/vaga</a><br><br>')
    corpo = (
        "<b>Novas vagas</b> · 22/12<br><br>"
        + entrada("Desenvolvedor PHP Senior",
                  "Empresa Exemplo · Brasil · Remoto · Senior · Laravel",
                  "https://exemplo.invalid/vaga/1")
        + entrada("Desenvolvedor PHP Senior",
                  "Empresa Exemplo · Brasil · Remoto · Senior · Laravel",
                  "https://exemplo.invalid/vaga/1")
        + entrada("Desenvolvedor WordPress Junior",
                  "Remoto · Junior · WordPress",
                  "https://exemplo.invalid/vaga/2")
        + entrada("Desenvolvedor Full Stack Pleno",
                  "Outra Exemplo · Sao Paulo, SP · Hibrido · Pleno · PHP",
                  "https://exemplo.invalid/vaga/3")
        + entrada("PHP Pleno",
                  "Terceira Exemplo · Remoto · Pleno · Symfony",
                  "https://exemplo.invalid/vaga/4")
        + "<i>Rodape do digest.</i>")
    html = (
        '<div class="tgme_widget_message" data-post="vagas_php/900">'
        f'<div class="tgme_widget_message_text">{corpo}</div>'
        '<a class="tgme_widget_message_date" '
        'href="https://t.me/vagas_php/900">'
        '<time datetime="2026-12-22T10:00:00+00:00">10:00</time></a>'
        "</div>")
    vagas = parse_telegram(html, "vagas_php", "Vagas PHP")
    assert [(v.title, v.company, v.url) for v in vagas] == [
        ("Desenvolvedor PHP Senior", "Empresa Exemplo",
         "https://exemplo.invalid/vaga/1"),
        ("PHP Pleno", "Terceira Exemplo",
         "https://exemplo.invalid/vaga/4")]
    assert vagas[0].external_id == "vagas_php:900:0"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].seniority == "Senior"
    assert vagas[1].seniority == "Pleno"
    assert vagas[0].published_at == datetime(2026, 12, 22, 10,
                                              tzinfo=timezone.utc)
