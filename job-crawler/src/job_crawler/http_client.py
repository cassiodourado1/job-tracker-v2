"""HTTP educado: rate limit por dominio, robots.txt, para em 403/429/captcha.

Uso pessoal, volume baixo. Nao contorna login/captcha/paywall.
Protecao SSRF: bloqueia loopback/privado/metadados de nuvem.
"""
from __future__ import annotations

import ipaddress
import os
import time
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

import httpx

UA = os.environ.get("CRAWLER_USER_AGENT",
                    "job-crawler-pessoal/0.1 (+contato via site da empresa)")
DELAY = float(os.environ.get("CRAWLER_DELAY_SECONDS", "2"))


class BlockedError(Exception):
    """403/429/captcha/bloqueio explicito: suspender a fonte, sem retry agressivo."""


def _host_publico(host: str) -> bool:
    if host in ("localhost",) or host.endswith(".local"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local
                    or ip.is_reserved or ip.is_multicast)
    except ValueError:
        return True  # hostname comum; resolucao fica com o httpx


def _sanitizar_no_proxy() -> None:
    # httpx quebra com IPv6 entre colchetes em NO_PROXY (ex.: [::1]).
    for chave in ("NO_PROXY", "no_proxy"):
        valor = os.environ.get(chave)
        if valor and "[" in valor:
            os.environ[chave] = ",".join(
                p for p in valor.split(",") if "[" not in p)


class PoliteClient:
    def __init__(self, delay: float = DELAY, timeout: float = 20.0):
        _sanitizar_no_proxy()
        self.delay = delay
        self._ultima: dict[str, float] = {}
        self._robots: dict[str, RobotFileParser | None] = {}
        self._client = httpx.Client(
            headers={"User-Agent": UA}, timeout=timeout, follow_redirects=True)

    def _esperar(self, host: str) -> None:
        resto = self.delay - (time.monotonic() - self._ultima.get(host, 0))
        if resto > 0:
            time.sleep(resto)
        self._ultima[host] = time.monotonic()

    def _robots_ok(self, url: str) -> bool:
        p = urlparse(url)
        base = f"{p.scheme}://{p.netloc}"
        if base not in self._robots:
            rp = RobotFileParser()
            try:
                r = self._client.get(base + "/robots.txt")
                rp.parse(r.text.splitlines() if r.status_code == 200 else [])
            except httpx.HTTPError:
                rp.parse([])
            self._robots[base] = rp
        return self._robots[base].can_fetch(UA, url)

    def get(self, url: str) -> tuple[int, str, str]:
        """Retorna (status, url_final, texto). Levanta BlockedError em bloqueio."""
        host = urlparse(url).hostname or ""
        if not _host_publico(host):
            raise BlockedError(f"host nao publico recusado: {host}")
        if not self._robots_ok(url):
            raise BlockedError(f"robots.txt proibe: {url}")
        self._esperar(host)
        r = self._client.get(url)
        if r.status_code in (403, 429):
            raise BlockedError(f"HTTP {r.status_code} em {url} (Retry-After={r.headers.get('Retry-After')})")
        texto = r.text[:800_000]
        baixo = texto.lower()
        if "captcha" in baixo and ("verifique" in baixo or "verify" in baixo):
            raise BlockedError(f"captcha detectado em {url}")
        return r.status_code, str(r.url), texto

    def close(self) -> None:
        self._client.close()
