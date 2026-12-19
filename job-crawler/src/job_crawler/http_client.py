"""HTTP educado: rate limit por dominio, robots.txt, para em 403/429/captcha.

Uso pessoal, volume baixo. Nao contorna login/captcha/paywall.

Protecao SSRF (fail-closed, antes de CADA requisicao, robots incluido):
- so http/https, sem userinfo, host obrigatorio;
- redirects seguidos manualmente (follow_redirects=False), no maximo
  MAX_REDIRECTS saltos, e cada Location e revalidado do zero (scheme +
  host + DNS) antes de ser requisitado -- um 302 para
  169.254.169.254/10.x/127.0.0.1 nunca vira requisicao;
- o host e resolvido com socket.getaddrinfo antes da requisicao e a
  URL e recusada se QUALQUER endereco retornado nao for publico
  (privado, loopback, link-local, reservado, multicast, unspecified ou
  fora do espaco global, ex. CGNAT 100.64/10), desembrulhando
  IPv4-mapped (::ffff:10.0.0.1 conta como 10.0.0.1). Literal IP tambem
  e conferido direto, sem confiar so no DNS. DNS que falha ou nao
  retorna endereco = recusa, sem requisicao;
- proxy de ambiente ignorado (trust_env=False): se quem resolvesse e
  conectasse fosse um proxy, a validacao DNS local nao garantiria o
  destino real.

DNS rebinding (TOCTOU) fechado na conexao: a validacao acima resolve o
nome, mas sozinha nao basta, porque o httpx resolveria de novo ao
conectar e um DNS atacante com TTL ~0 poderia trocar o IP publico por
um privado entre as duas consultas. Por isso o transporte usa um
backend de rede proprio (_BackendSoIpPublico): no momento da conexao
ele resolve o nome UMA vez, recusa se qualquer endereco nao for
publico e abre o socket direto no IP que acabou de validar, conferindo
o par conectado. TLS continua com SNI e certificado do hostname (o
httpcore passa server_hostname da origem, nao do IP), e o Host vai no
cabecalho como sempre. A validacao antes da requisicao fica como
recusa cedo (redirect e robots nao chegam nem a tentar conectar).

Robots.txt segue a RFC 9309: 200 = regras; 4xx (exceto 429) = arquivo
ausente, coleta liberada; 429, 5xx, timeout ou falha de conexao =
indisponivel, e ai a RFC manda assumir proibicao total. Nesse caso
levanta RobotsIndisponivelError (falha temporaria: a fonte volta pela
fila com backoff, sem suspender e sem cachear o robots).

Corpo da resposta NUNCA e truncado: JSON/HTML cortado no meio vira parse
quebrado ou coleta parcial silenciosa (vaga some e pode ser fechada por
ausencia). Le em streaming ate `max_response_bytes` (bytes decodificados,
padrao 10 MB, configuravel via CRAWLER_MAX_RESPONSE_BYTES); acima disso
levanta ResponseTooLargeError sem devolver corpo parcial, e a fonte falha
de forma explicita (runs.error / crawl_jobs.last_error), nao "ok parcial".
"""
from __future__ import annotations

import ipaddress
import os
import re
import socket
import time
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.parse import ParseResult, urljoin, urlparse
from urllib.robotparser import RobotFileParser

import httpcore
import httpx
from httpcore._backends.sync import SyncStream

UA = os.environ.get("CRAWLER_USER_AGENT",
                    "job-crawler-pessoal/0.1 (+contato via site da empresa)")
DELAY = float(os.environ.get("CRAWLER_DELAY_SECONDS", "2"))
# Boards JSON/HTML com descricoes passam facil de 800 KB; 10 MB cobre com
# folga e continua pequeno p/ 1 worker sequencial (MemoryMax=512M).
MAX_RESPONSE_BYTES_PADRAO = 10_000_000
MAX_REDIRECTS = 5
_STATUS_REDIRECT = frozenset({301, 302, 303, 307, 308})
# Respostas que dizem "agora nao": reagendar, nunca insistir na rodada.
_STATUS_TEMPORARIO = frozenset({429, 502, 503, 504})
# Host so com rotulos numericos/hex mas que nao e IP canonico
# (2130706433, 0x7f.0.0.1, 0177.0.0.1, 127.1): parsers divergem sobre
# essas formas (inet_aton aceita), entao recusa em vez de confiar que
# a nossa resolucao e a do httpx interpretem igual.
_HOST_NUMERICO = re.compile(r"(?i)(0x[0-9a-f]+|[0-9]+)(\.(0x[0-9a-f]+|[0-9]+))*")


class BlockedError(Exception):
    """Bloqueio explicito: o site (ou a nossa protecao) disse nao.

    motivo: http_403, captcha, robots (Disallow) ou ssrf (URL, redirect
    ou DNS apontando para endereco nao publico). A fonte e suspensa pela
    politica de `politica.py`; nada aqui tenta contornar.
    """

    def __init__(self, mensagem: str, motivo: str = "ssrf"):
        super().__init__(mensagem)
        self.motivo = motivo


class FalhaTemporaria(Exception):
    """O site nao respondeu agora, mas nao nos recusou.

    motivo: http_429, http_503 (502/503/504), dns, rede ou
    robots_indisponivel. retry_after em segundos quando o site informou
    (Retry-After); a politica reagenda a fonte respeitando esse piso.
    """

    def __init__(self, mensagem: str, motivo: str,
                 retry_after: float | None = None):
        super().__init__(mensagem)
        self.motivo = motivo
        self.retry_after = retry_after


class RobotsIndisponivelError(FalhaTemporaria):
    """robots.txt inacessivel por motivo temporario (429, 5xx, rede).

    O site nao nos recusou, so nao respondeu; a RFC 9309 manda nao
    coletar enquanto isso, e a fonte tenta de novo depois.
    """

    def __init__(self, mensagem: str, retry_after: float | None = None):
        super().__init__(mensagem, "robots_indisponivel", retry_after)


def retry_after_segundos(valor: str | None,
                         agora: float | None = None) -> float | None:
    """Retry-After em segundos (RFC 9110: inteiro ou data HTTP).

    Invalido ou ausente = None (a politica usa o proprio backoff). Data
    no passado = 0.
    """
    if not valor:
        return None
    valor = valor.strip()
    if valor.isdigit():
        return float(valor)
    try:
        quando = parsedate_to_datetime(valor)
    except (TypeError, ValueError, IndexError):
        return None
    if quando is None:
        return None
    if quando.tzinfo is None:
        quando = quando.replace(tzinfo=timezone.utc)
    base = time.time() if agora is None else agora
    return max(0.0, quando.timestamp() - base)


class ResponseTooLargeError(Exception):
    """Corpo acima do limite configurado. Nada foi truncado nem coletado.

    Nao e BlockedError: nao e bloqueio do site, e limite nosso. No
    run-once cai no `except Exception` -> run 'failed' com esta mensagem;
    subir CRAWLER_MAX_RESPONSE_BYTES e recoletar resolve.
    """

    def __init__(self, url: str, limite_bytes: int, recebidos_bytes: int):
        self.url = url
        self.limite_bytes = limite_bytes
        self.recebidos_bytes = recebidos_bytes  # minimo comprovado (>=)
        super().__init__(
            f"resposta excede o limite de {limite_bytes} bytes "
            f"(recebidos >= {recebidos_bytes}) em {url}; corpo nao "
            f"truncado nem coletado parcialmente; aumente "
            f"CRAWLER_MAX_RESPONSE_BYTES se a fonte for legitima")


def _limite_resposta(explicito: int | None) -> int:
    """Limite em bytes: argumento > env > padrao. Invalido = erro explicito.

    Lido na construcao (nao no import) pra valer o .env que a CLI carrega
    depois de importar o modulo.
    """
    if explicito is not None:
        limite = explicito
    else:
        bruto = os.environ.get("CRAWLER_MAX_RESPONSE_BYTES")
        if bruto is None or not bruto.strip():
            return MAX_RESPONSE_BYTES_PADRAO
        try:
            limite = int(bruto)
        except ValueError:
            raise ValueError(
                f"CRAWLER_MAX_RESPONSE_BYTES invalido: {bruto!r} "
                f"(esperado inteiro de bytes > 0)") from None
    if limite <= 0:
        raise ValueError(
            f"limite de resposta deve ser > 0 bytes, recebido: {limite}")
    return limite


def _ip_publico(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True so para endereco global roteavel de verdade.

    Desembrulha IPv4-mapped ANTES de julgar: ::ffff:10.0.0.1 e privado
    (e ::ffff:<publico> nao pode cair no is_reserved do endereco v6).
    is_global sozinho nao basta (multicast e "global" no ipaddress),
    e a lista sozinha tambem nao (CGNAT 100.64/10 nao e is_private),
    por isso os dois criterios juntos, fail-closed.
    """
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(ip.is_global) and not (
        ip.is_private or ip.is_loopback or ip.is_link_local
        or ip.is_reserved or ip.is_multicast or ip.is_unspecified)


def _validar_url_publica(url: str) -> ParseResult:
    """Valida scheme/host/DNS da URL ou levanta BlockedError sem requisitar.

    Chamada antes de cada requisicao: URL inicial, cada Location de
    redirect e o robots.txt (e os redirects dele). Ver o limite de DNS
    rebinding no docstring do modulo.
    """
    if any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
        raise BlockedError(f"URL com espacos/controle recusada: {url!r}")
    try:
        p = urlparse(url)
        host_bruto = p.hostname
    except ValueError:  # ex.: IPv6 sem fechar colchete
        raise BlockedError(f"URL malformada recusada: {url!r}") from None
    if p.scheme not in ("http", "https"):
        raise BlockedError(f"scheme nao permitido recusado: {url!r}")
    if p.username or p.password:
        raise BlockedError(f"URL com userinfo recusada: {url!r}")
    host = (host_bruto or "").rstrip(".")
    if not host or "%" in host:  # sem host, ou zone id IPv6 (fe80::1%eth0)
        raise BlockedError(f"host ausente/invalido recusado: {url!r}")
    try:
        porta = p.port
    except ValueError:
        raise BlockedError(f"porta invalida recusada: {url!r}") from None
    if porta == 0:
        raise BlockedError(f"porta invalida recusada: {url!r}")
    if host == "localhost" or host.endswith((".localhost", ".local")):
        raise BlockedError(f"host nao publico recusado: {host}")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None and not _ip_publico(literal):
        raise BlockedError(f"host nao publico recusado: {host}")
    if literal is None and _HOST_NUMERICO.fullmatch(host):
        raise BlockedError(f"host numerico nao canonico recusado: {host}")
    try:
        host_dns = host.encode("idna").decode("ascii") if literal is None else host
    except UnicodeError:
        raise BlockedError(f"host invalido recusado: {host}") from None
    _resolver_publico(host_dns, porta or (443 if p.scheme == "https" else 80))
    return p


def _resolver_publico(host: str, porta: int) -> list[tuple]:
    """getaddrinfo + recusa se QUALQUER endereco nao for publico.

    Devolve as tuplas (family, sockaddr) para quem vai conectar usar
    exatamente o que foi validado aqui.
    """
    try:
        infos = socket.getaddrinfo(host, porta, type=socket.SOCK_STREAM)
    except OSError as e:
        # Fail-closed: sem provar que resolve so para IP publico, nao
        # requisita (nem o robots). Fonte legitima com DNS quebrado
        # falharia na conexao de qualquer forma.
        # Fail-closed continua (nada e requisitado), mas e falha
        # temporaria: DNS fora do ar nao e o site nos bloqueando.
        raise FalhaTemporaria(f"DNS nao resolveu {host}: {e}", "dns") from None
    if not infos:
        raise FalhaTemporaria(f"DNS sem enderecos para {host}", "dns")
    validados = []
    for info in infos:
        endereco = info[4][0]
        try:
            ip = ipaddress.ip_address(endereco)
        except ValueError:
            raise BlockedError(
                f"DNS retornou endereco invalido p/ {host}: {endereco!r}"
            ) from None
        if not _ip_publico(ip):
            raise BlockedError(
                f"host nao publico recusado: {host} resolve para {endereco}")
        validados.append((info[0], info[4]))
    return validados


class _BackendSoIpPublico(httpcore.SyncBackend):
    """Backend de rede que so conecta em IP publico validado na hora.

    Substitui o socket.create_connection(host) do httpcore, que faria
    uma segunda resolucao DNS fora do nosso controle.
    """

    def connect_tcp(self, host, port, timeout=None, local_address=None,
                    socket_options=None):
        enderecos = _resolver_publico(
            host.decode() if isinstance(host, bytes) else host, port)
        ultimo: Exception | None = None
        for familia, sockaddr in enderecos:
            sock = socket.socket(familia, socket.SOCK_STREAM)
            try:
                sock.settimeout(timeout)
                if local_address is not None:
                    sock.bind((local_address, 0))
                sock.connect(sockaddr)
                for opcao in socket_options or ():
                    sock.setsockopt(*opcao)
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                # Confere o par realmente conectado, nao so o que pedimos.
                par = ipaddress.ip_address(sock.getpeername()[0])
                if not _ip_publico(par):
                    raise BlockedError(f"conexao em endereco nao publico: {par}")
                return SyncStream(sock)
            except BlockedError:
                sock.close()
                raise
            except socket.timeout as e:
                sock.close()
                ultimo = httpcore.ConnectTimeout(str(e))
            except OSError as e:
                sock.close()
                ultimo = httpcore.ConnectError(str(e))
        raise ultimo or httpcore.ConnectError(f"sem endereco para {host}")


def _transporte_ip_validado() -> httpx.HTTPTransport:
    """HTTPTransport normal com o backend acima no pool.

    O httpx nao expoe network_backend; o pool do httpcore guarda em
    _network_backend. Se uma versao futura mudar isso, falha na
    construcao em vez de seguir sem a protecao (fail-closed).
    """
    t = httpx.HTTPTransport()
    pool = getattr(t, "_pool", None)
    if (not isinstance(pool, httpcore.ConnectionPool)
            or not isinstance(getattr(pool, "_network_backend", None),
                              httpcore.SyncBackend)):
        raise RuntimeError(
            "httpx/httpcore mudaram a estrutura interna; sem como fixar o "
            "IP validado na conexao, cliente recusado")
    pool._network_backend = _BackendSoIpPublico()
    return t


class PoliteClient:
    def __init__(self, delay: float = DELAY, timeout: float = 20.0,
                 max_response_bytes: int | None = None,
                 transport: httpx.BaseTransport | None = None):
        self.delay = delay
        self.max_response_bytes = _limite_resposta(max_response_bytes)
        self._ultima: dict[str, float] = {}
        self._robots: dict[str, RobotFileParser | None] = {}
        self._retry_after_robots: float | None = None
        self._client = httpx.Client(
            headers={"User-Agent": UA}, timeout=timeout,
            # Manual: cada Location passa por _validar_url_publica e
            # pelo robots do novo host antes de virar requisicao.
            follow_redirects=False,
            # Sem proxy de ambiente: a validacao DNS acima so garante
            # o destino se a conexao for direta (ver docstring).
            trust_env=False,
            # Teste injeta MockTransport; producao sempre usa o backend
            # que conecta so no IP validado.
            transport=transport or _transporte_ip_validado())

    def _esperar(self, host: str) -> None:
        resto = self.delay - (time.monotonic() - self._ultima.get(host, 0))
        if resto > 0:
            time.sleep(resto)
        self._ultima[host] = time.monotonic()

    def _ler_corpo(self, r: httpx.Response, url: str) -> str:
        """Le o corpo inteiro em streaming ou levanta ResponseTooLargeError.

        Conta bytes decodificados (iter_bytes desfaz gzip), nao caracteres:
        o teto antigo era de caracteres e cortava JSON/HTML no meio.
        """
        declarado = r.headers.get("Content-Length")
        if declarado is not None:
            try:
                if int(declarado) > self.max_response_bytes:
                    raise ResponseTooLargeError(
                        url, self.max_response_bytes, int(declarado))
            except ValueError:
                pass  # header invalido: quem decide e a leitura em streaming
        partes: list[bytes] = []
        total = 0
        for pedaco in r.iter_bytes():
            total += len(pedaco)
            if total > self.max_response_bytes:
                raise ResponseTooLargeError(
                    url, self.max_response_bytes, total)
            partes.append(pedaco)
        bruto = b"".join(partes)
        encoding = r.encoding or "utf-8"
        if "charset=" not in (r.headers.get("Content-Type") or "").lower():
            meta = re.search(rb'charset=["\']?([\w-]+)', bruto[:4096],
                             re.I)
            if meta:
                encoding = meta.group(1).decode("ascii", "replace")
        try:
            return bruto.decode(encoding, errors="replace")
        except LookupError:  # charset desconhecido no header/meta
            return bruto.decode("utf-8", errors="replace")

    def _robots_ok(self, url: str) -> bool:
        p = urlparse(url)
        host = p.hostname or ""
        if ":" in host:  # literal IPv6 volta sem colchetes do urlparse
            host = f"[{host}]"
        base = f"{p.scheme}://{host}" + (f":{p.port}" if p.port else "")
        if base not in self._robots:
            rp = RobotFileParser()
            try:
                # Mesma validacao/redirect manual da pagina, mas com
                # robots=True: buscar o robots nao consulta robots de
                # novo (sem recursao), e status != 200 mantem a
                # semantica antiga (sem restricao conhecida).
                status, _final, texto = self._get_validado(
                    base + "/robots.txt", robots=True)
            except httpx.HTTPError as e:
                # Timeout/conexao: inacessivel, nao "ausente". Sem cache,
                # para a proxima rodada tentar de novo.
                raise RobotsIndisponivelError(
                    f"robots.txt inacessivel em {base}: {e}") from None
            if status == 429 or status >= 500:
                raise RobotsIndisponivelError(
                    f"robots.txt respondeu HTTP {status} em {base}; "
                    f"RFC 9309: coleta suspensa ate responder",
                    retry_after=self._retry_after_robots)
            # BlockedError (SSRF/redirect p/ nao publico, saltos demais)
            # e ResponseTooLargeError propagam: robots cortado ou
            # redirecionado p/ dentro poderia esconder um Disallow;
            # falhar explicito e o comportamento certo. Nada e cacheado
            # nesses casos.
            # 200 = regras; demais 4xx = sem robots, coleta liberada.
            rp.parse(texto.splitlines() if status == 200 else [])
            self._robots[base] = rp
        return self._robots[base].can_fetch(UA, url)

    def _get_validado(self, url: str, *, robots: bool = False,
                      dados: dict | None = None) -> tuple[int, str, str]:
        """GET (ou POST de formulario, se dados) com validacao SSRF +
        robots por salto e redirect manual.

        robots=True e so para o proprio robots.txt: pula a consulta ao
        robots (anti-recursao) e nao trata 403/429 como bloqueio, mas
        passa pela mesma validacao de URL/DNS/redirect. Redirect
        301/302/303 apos POST vira GET sem corpo (semantica HTTP);
        307/308 mantem metodo e dados.
        """
        atual = url
        for salto in range(MAX_REDIRECTS + 1):
            p = _validar_url_publica(atual)
            if not robots and not self._robots_ok(atual):
                raise BlockedError(f"robots.txt proibe: {atual}", "robots")
            self._esperar(p.hostname or "")
            proxima: str | None = None
            try:
                metodo = "POST" if dados is not None else "GET"
                with self._client.stream(
                        metodo, atual,
                        data=dados if metodo == "POST" else None) as r:
                    location = (r.headers.get("Location") or "").strip()
                    if r.status_code in _STATUS_REDIRECT and location:
                        if salto == MAX_REDIRECTS:
                            raise BlockedError(
                                f"redirects demais (>{MAX_REDIRECTS} saltos) "
                                f"a partir de {url}")
                        # Corpo do redirect nao e lido; o destino so vira
                        # requisicao depois de revalidado no topo do loop.
                        try:
                            proxima = urljoin(atual, location)
                        except ValueError:
                            raise BlockedError(
                                f"Location malformada recusada: {location!r}"
                            ) from None
                        if r.status_code in (301, 302, 303):
                            dados = None
                    elif r.status_code == 403 and not robots:
                        raise BlockedError(f"HTTP 403 em {atual}", "http_403")
                    elif r.status_code in _STATUS_TEMPORARIO and not robots:
                        bruto = r.headers.get("Retry-After")
                        raise FalhaTemporaria(
                            f"HTTP {r.status_code} em {atual} "
                            f"(Retry-After={bruto})",
                            "http_429" if r.status_code == 429 else "http_503",
                            retry_after_segundos(bruto))
                    elif robots and r.status_code != 200:
                        self._retry_after_robots = retry_after_segundos(
                            r.headers.get("Retry-After"))
                        return r.status_code, str(r.url), ""
                    else:
                        texto = self._ler_corpo(r, atual)
                        return r.status_code, str(r.url), texto
            except httpx.InvalidURL:
                raise BlockedError(
                    f"URL invalida recusada: {atual!r}") from None
            except httpx.RemoteProtocolError as e:
                # Mesmo sem seguir redirect, o httpx parseia o Location
                # p/ montar next_request e levanta isto se ele for
                # malformado -- antes de qualquer requisicao ao alvo.
                # So esse caso vira BlockedError; outro erro de
                # protocolo continua HTTPError p/ quem chama.
                if "location" not in str(e).lower():
                    raise
                raise BlockedError(
                    f"Location malformada recusada em {atual}: {e}"
                ) from None
            except httpx.TransportError as e:
                if robots:
                    raise  # _robots_ok traduz em RobotsIndisponivelError
                # Timeout/conexao recusada na pagina: o site pode estar
                # fora; tenta de novo com backoff, sem suspender.
                if not isinstance(e, (httpx.TimeoutException,
                                      httpx.NetworkError)):
                    raise
                raise FalhaTemporaria(
                    f"rede: {type(e).__name__} em {atual}: {e}", "rede"
                ) from None
            atual = proxima  # type: ignore[assignment]
        raise AssertionError("inalcancavel: loop de redirect sem retorno")

    def _checar_captcha(self, url: str, texto: str) -> None:
        baixo = texto.lower()
        if "captcha" in baixo and ("verifique" in baixo or "verify" in baixo):
            raise BlockedError(f"captcha detectado em {url}", "captcha")

    def get(self, url: str) -> tuple[int, str, str]:
        """Retorna (status, url_final, texto_inteiro).

        Levanta BlockedError em bloqueio/SSRF/redirect recusado e
        ResponseTooLargeError se o corpo passar de max_response_bytes
        (nunca devolve texto truncado).
        """
        status, final, texto = self._get_validado(url)
        self._checar_captcha(url, texto)
        return status, final, texto

    def post_form(self, url: str,
                  dados: dict) -> tuple[int, str, str]:
        """POST application/x-www-form-urlencoded com as mesmas
        protecoes do get (robots, SSRF, delay, 403/429/captcha).

        So para formulario publico de paginacao/busca (ex.: APinfo);
        nunca login/cadastro. Cookies da sessao persistem no cliente.
        """
        status, final, texto = self._get_validado(url, dados=dados)
        self._checar_captcha(url, texto)
        return status, final, texto

    def close(self) -> None:
        self._client.close()
