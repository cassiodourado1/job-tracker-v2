"""Testes fontes Telegram (previa publica t.me/s). Fixtures sinteticas:
nenhum nome, empresa, e-mail ou URL real de vaga."""
from datetime import datetime, timedelta, timezone

import pytest

from job_crawler.adapters_telegram import (
    coletar_telegram, parse_telegram)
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
    for url in ("https://t.me/s/javascriptbrvagas",
                "https://t.me/phpbrasilvagas"):
        plataforma, suportada = detectar_plataforma(url)
        assert plataforma == "telegram"
        assert suportada is False
    # Link generico de Telegram em pagina de empresa nao vira fonte.
    assert detectar_plataforma("https://t.me/empresaexemplo") == (None, False)
