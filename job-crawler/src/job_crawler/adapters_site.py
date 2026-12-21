"""Coleta de site proprio (pagina de carreiras da propria empresa).

Ordem, tudo no mesmo dominio e com PoliteClient (robots/delay/bloqueio):
1. JSON-LD JobPosting na pagina;
2. links de vaga na listagem (+ paginacao rel=next, teto 3 paginas);
3. listagem em pagina unica (titulos de cargo, sem link individual);
4. WordPress REST publico (/wp-json/wp/v2/types -> tipo vaga/jobs/...),
   so se a pagina e WordPress e nada acima rendeu;
5. sitemap.xml filtrado para URL de vaga (segmento vaga/job/
   oportunidade, nunca carreira/blog), so se nada acima rendeu.

Sem login, sem contornar 403/captcha: BlockedError/FalhaTemporaria do
PoliteClient propagam em TODOS os caminhos (inclusive wp-json) e a
politica da fonte decide (suspender/reagendar); apos bloqueio nao se
continua sondando endpoints. Ausencia legitima de fallback (404/410 de
wp-json /types ou de sitemap) nao derruba a coleta: vira lista vazia
completa, como uma pagina de carreiras sem vaga no momento. Falha
tecnica (5xx, timeout generico, JSON quebrado) em qualquer caminho —
inclusive /types e a primeira pagina do wp-json — contamina o
resultado final como parcial (completa=False), mesmo que um fallback
posterior encontre vagas: as vagas do fallback sao preservadas, mas
ausencia nao fecha vaga.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .adapters_extra import coletar_sitemap, extrair_jsonld_v2
from .extractors import (dominio_registravel, extrair_data_publicacao,
                         extrair_html, extrair_jsonld,
                         extrair_listagem_titulos, titulo_parece_cargo)
from .http_client import BlockedError, FalhaTemporaria, PoliteClient
from .models import JobRecord, ResultadoColeta

MAX_PAGINAS_LISTAGEM = 3
MAX_PAGINAS_WP = 10          # teto wp-json: 10 paginas x 100 = 1000 vagas
_PER_PAGINA_WP = 100
_TIPOS_WP = ("vagas", "vaga", "jobs", "job", "oportunidades",
             "oportunidade", "carreiras", "positions", "openings")
_RE_SITEMAP_VAGA = re.compile(
    r"/(vaga|vagas|job|jobs|oportunidade|oportunidades)/[^/]{3,}", re.I)


def _proxima_pagina(html: str, url_base: str) -> str | None:
    arvore = HTMLParser(html)
    base_reg = dominio_registravel(urlparse(url_base).netloc)
    for el in arvore.css("a[rel~=next], link[rel~=next]"):
        href = el.attributes.get("href") or ""
        if not href:
            continue
        url = urljoin(url_base, href)
        if dominio_registravel(urlparse(url).netloc) == base_reg \
                and url.rstrip("/") != url_base.rstrip("/"):
            return url
    return None


def _vaga_wp(item: dict, empresa: str) -> JobRecord | None:
    titulo = ((item.get("title") or {}).get("rendered") or "")
    titulo = re.sub(r"<[^>]+>", " ", titulo)
    titulo = re.sub(r"\s+", " ", titulo).strip()
    link = item.get("link") or ""
    if not titulo or not link or "banco de talentos" in titulo.lower():
        return None
    publicada = None
    bruto = item.get("date_gmt") or item.get("date")
    if isinstance(bruto, str) and bruto:
        try:
            publicada = datetime.fromisoformat(bruto.replace("Z", "+00:00"))
            if publicada.tzinfo is None:
                publicada = publicada.replace(tzinfo=timezone.utc)
        except ValueError:
            publicada = None
    return JobRecord(
        source="crawler:site-proprio", company=empresa,
        title=titulo, url=link,
        external_id=str(item["id"]) if item.get("id") else None,
        published_at=publicada)


def _motivo_parcial_wp(detalhe: str) -> str:
    return (f"coleta parcial: wp-json {detalhe}; "
            "fechamento por ausencia suspenso")


def _coletar_wp_rest(client: PoliteClient, url_base: str,
                     empresa: str) -> ResultadoColeta:
    """wp-json paginado. BlockedError/FalhaTemporaria PROPAGAM (politica
    centralizada de suspensao/reagendamento) e nenhum endpoint e sondado
    depois de um bloqueio. completa=False quando o teto de paginas e
    atingido com pagina cheia (sem confirmacao de termino) ou quando uma
    pagina posterior falha: truncamento nunca e silencioso.

    Falha tecnica em /types ou na primeira pagina de um tipo declarado
    tambem e parcial (nunca lista vazia completa): quem chama ainda pode
    recorrer ao fallback e preservar as vagas dele, mas o resultado
    final continua parcial. So 404/410 em /types e ausencia legitima
    (wp-json nao exposto) e nao contamina o fallback."""
    p = urlparse(url_base)
    raiz = f"{p.scheme}://{p.netloc}"
    try:
        status, _fin, texto = client.get(f"{raiz}/wp-json/wp/v2/types")
    except (BlockedError, FalhaTemporaria):
        raise
    except Exception as e:
        return ResultadoColeta(
            [], completa=False,
            motivo=_motivo_parcial_wp(f"/types falhou ({e})"))
    if status in (404, 410):
        return ResultadoColeta([], completa=True)
    if status != 200:
        return ResultadoColeta(
            [], completa=False,
            motivo=_motivo_parcial_wp(f"/types HTTP {status}"))
    try:
        tipos = json.loads(texto)
    except json.JSONDecodeError:
        return ResultadoColeta(
            [], completa=False,
            motivo=_motivo_parcial_wp("/types JSON invalido"))
    if not isinstance(tipos, dict):
        return ResultadoColeta(
            [], completa=False,
            motivo=_motivo_parcial_wp("/types resposta inesperada"))
    falhas: list[str] = []  # contaminacao: falha tecnica em algum tipo
    for slug in _TIPOS_WP:
        tipo = tipos.get(slug)
        if not isinstance(tipo, dict):
            continue
        rest_base = tipo.get("rest_base") or slug
        vagas: list[JobRecord] = []
        for pagina in range(1, MAX_PAGINAS_WP + 1):
            url = (f"{raiz}/wp-json/wp/v2/{rest_base}"
                   f"?per_page={_PER_PAGINA_WP}&page={pagina}")
            detalhe = None
            try:
                status, _fin, texto = client.get(url)
            except (BlockedError, FalhaTemporaria):
                raise
            except Exception as e:
                detalhe = f"pagina {pagina} falhou ({e})"
            if detalhe is None and status != 200:
                detalhe = f"pagina {pagina} HTTP {status}"
            itens = None
            if detalhe is None:
                try:
                    itens = json.loads(texto)
                except json.JSONDecodeError:
                    detalhe = f"pagina {pagina} JSON invalido"
                else:
                    if not isinstance(itens, list):
                        detalhe = f"pagina {pagina} resposta inesperada"
            if detalhe is not None:
                if pagina == 1 and not vagas:
                    # Tipo declarado que nao responde: nao e ausencia
                    # legitima. Registra a contaminacao e sonda o
                    # proximo slug; o resultado final fica parcial
                    # mesmo que outro caminho encontre vagas.
                    falhas.append(detalhe)
                    break
                return ResultadoColeta(
                    vagas, completa=False,
                    motivo=_motivo_parcial_wp(
                        "; ".join(falhas + [detalhe])))
            for item in itens:
                if isinstance(item, dict):
                    vaga = _vaga_wp(item, empresa)
                    if vaga:
                        vagas.append(vaga)
            if len(itens) < _PER_PAGINA_WP:
                break  # pagina nao cheia: termino confirmado
            if pagina == MAX_PAGINAS_WP:
                return ResultadoColeta(
                    vagas, completa=False,
                    motivo=_motivo_parcial_wp("; ".join(falhas + [
                        f"alem do teto de {MAX_PAGINAS_WP} paginas sem "
                        "confirmacao de termino"])))
        if vagas:
            return ResultadoColeta(
                vagas, completa=not falhas,
                motivo=_motivo_parcial_wp("; ".join(falhas))
                if falhas else None)
    return ResultadoColeta(
        [], completa=not falhas,
        motivo=_motivo_parcial_wp("; ".join(falhas)) if falhas else None)


def _coletar_sitemap_filtrado(client: PoliteClient, url_base: str,
                              empresa: str) -> ResultadoColeta:
    p = urlparse(url_base)
    try:
        resultado = coletar_sitemap(
            client, f"{p.scheme}://{p.netloc}/sitemap.xml", empresa)
    except (BlockedError, FalhaTemporaria) as e:
        # Sitemap vedado (robots/captcha) com a pagina de carreiras
        # acessivel: coleta parcial vazia, sem fechar vaga por ausencia
        # e sem suspender a fonte pelo caminho auxiliar.
        return ResultadoColeta(
            [], completa=False,
            motivo=f"coleta parcial: sitemap inacessivel ({e}); "
                   "fechamento por ausencia suspenso")
    except RuntimeError as e:
        # coletar_sitemap levanta RuntimeError("HTTP <status> em <url>")
        # quando o sitemap raiz nao responde 200. 404/410 = ausencia
        # legitima (site sem sitemap): coleta vazia completa. Qualquer
        # outro status e falha tecnica: parcial, ausencia nao fecha vaga.
        m = re.match(r"HTTP (\d+) ", str(e))
        if m and int(m.group(1)) in (404, 410):
            return ResultadoColeta([], completa=True)
        return ResultadoColeta(
            [], completa=False,
            motivo=f"coleta parcial: sitemap falhou ({e}); "
                   "fechamento por ausencia suspenso")
    except Exception as e:
        # Falha tecnica generica (timeout, parse, rede) NUNCA vira coleta
        # completa vazia: isso fecharia vagas por ausencia indevidamente.
        return ResultadoColeta(
            [], completa=False,
            motivo=f"coleta parcial: sitemap falhou ({e}); "
                   "fechamento por ausencia suspenso")
    vagas = [v for v in resultado.vagas
             if _RE_SITEMAP_VAGA.search(urlparse(v.url).path)
             and titulo_parece_cargo(v.title)]
    for v in vagas:
        v.source = "crawler:site-proprio"
    return ResultadoColeta(vagas, completa=resultado.completa,
                           motivo=resultado.motivo)


def _enriquecer_datas(client: PoliteClient,
                      vagas: list[JobRecord]) -> None:
    """Busca a data de publicacao no detalhe de cada vaga sem data.

    A listagem raramente mostra a data; o detalhe costuma declará-la nos
    metadados estruturados (JSON-LD/meta). Sem isso a vaga entra sem
    `published_at` e não pode ser tratada como recente. Bloqueio propaga
    (politica da fonte); falha pontual de um detalhe deixa aquela vaga
    sem data, sem derrubar a coleta da listagem.
    """
    for vaga in vagas:
        if vaga.published_at is not None or not vaga.url:
            continue
        try:
            status, _fin, texto = client.get(vaga.url)
        except (BlockedError, FalhaTemporaria):
            raise
        except Exception:
            continue
        if status == 200:
            vaga.published_at = extrair_data_publicacao(texto)


def coletar_site_proprio(client: PoliteClient, url: str,
                         empresa: str) -> ResultadoColeta:
    status, final, texto = client.get(url)
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    vagas = extrair_jsonld_v2(texto, final, empresa) \
        or extrair_jsonld(texto, final, empresa)
    if vagas:
        return ResultadoColeta(vagas, completa=True)

    vagas = extrair_html(texto, final, empresa)
    if vagas:
        completa = True
        vistos = {v.url for v in vagas}
        proxima = _proxima_pagina(texto, final)
        paginas = 1
        while proxima and paginas < MAX_PAGINAS_LISTAGEM:
            paginas += 1
            try:
                st, fin, h = client.get(proxima)
            except (BlockedError, FalhaTemporaria):
                raise
            except Exception:
                completa = False
                break
            if st != 200:
                completa = False
                break
            for v in extrair_html(h, fin, empresa):
                if v.url not in vistos:
                    vistos.add(v.url)
                    vagas.append(v)
            proxima = _proxima_pagina(h, fin)
        if proxima and paginas >= MAX_PAGINAS_LISTAGEM:
            completa = False
        _enriquecer_datas(client, vagas)
        return ResultadoColeta(
            vagas, completa=completa,
            motivo=None if completa else
            "coleta parcial: paginacao da listagem alem do teto "
            f"({MAX_PAGINAS_LISTAGEM} paginas) ou pagina nao lida; "
            "fechamento por ausencia suspenso")

    vagas = extrair_listagem_titulos(texto, final, empresa)
    if vagas:
        return ResultadoColeta(vagas, completa=True)

    if "wp-content" in texto or "wp-json" in texto:
        resultado = _coletar_wp_rest(client, final, empresa)
        if resultado.vagas and resultado.completa:
            return resultado
        if not resultado.completa:
            # Falha tecnica no caminho primario contamina o resultado:
            # o fallback ainda roda e as vagas dele sao preservadas
            # (dedupe por URL), mas a coleta final fica parcial mesmo
            # que o sitemap responda completo com um subconjunto.
            fallback = _coletar_sitemap_filtrado(client, final, empresa)
            vistos = {v.url for v in resultado.vagas}
            vagas = resultado.vagas + [
                v for v in fallback.vagas if v.url not in vistos]
            motivos = [m for m in (resultado.motivo, fallback.motivo) if m]
            return ResultadoColeta(
                vagas, completa=False,
                motivo="; ".join(motivos) or _motivo_parcial_wp(
                    "falha tecnica"))

    return _coletar_sitemap_filtrado(client, final, empresa)
