"""Politica de suspensao e reagendamento de fonte. Funcao pura, sem banco.

Duas familias, porque pedem respostas diferentes:

- Bloqueio explicito (403, captcha, Disallow do robots, SSRF): o site
  (ou a nossa protecao) recusou. A fonte sai da fila por dias e cada
  bloqueio seguido dobra o prazo: insistir e o que faz um site banir o
  IP. Nada aqui contorna o bloqueio (sem proxy, troca de UA ou de IP).
- Falha temporaria (429, 502/503/504, DNS, rede, robots indisponivel):
  o site nao respondeu agora. Reagenda em horas, com backoff, e nunca
  antes do Retry-After que o site pediu.

`consecutivos` conta bloqueios/falhas seguidas da fonte, incluindo o
atual (1 = primeiro). Qualquer coleta ok zera a contagem.
"""
from __future__ import annotations

from datetime import timedelta

HORA = 3600.0
DIA = 24 * HORA
TETO = 30 * DIA

# motivo -> (prazo base em segundos, dobra a cada repeticao?, teto)
EXPLICITOS = {
    "http_403": (7 * DIA, True, TETO),
    "captcha": (7 * DIA, True, TETO),
    # robots muda pouco; reavaliar em 30 dias e o bastante.
    "robots": (30 * DIA, False, TETO),
    # URL/redirect/DNS para endereco interno: configuracao da fonte,
    # nao se resolve sozinho em horas.
    "ssrf": (30 * DIA, False, TETO),
}
TEMPORARIOS = {
    "http_429": (1 * HORA, True, 1 * DIA),
    "http_503": (30 * 60.0, True, 1 * DIA),
    "dns": (1 * HORA, True, 1 * DIA),
    "rede": (30 * 60.0, True, 1 * DIA),
    "robots_indisponivel": (1 * HORA, True, 1 * DIA),
    # Aviso de cota da fonte servido com HTTP 200 (sem card). Nao e
    # bloqueio: a fonte so pede que a gente volte depois. Primeiro adiamento
    # de 6 h (um ciclo do timer), dobra ate 1 dia.
    "cota_temporaria": (6 * HORA, True, 1 * DIA),
}


def explicito(motivo: str) -> bool:
    return motivo in EXPLICITOS


def prazo(motivo: str, consecutivos: int,
          retry_after: float | None = None) -> timedelta:
    """Quanto a fonte fica fora da fila depois deste bloqueio/falha.

    Motivo desconhecido cai na regra mais conservadora (403): na duvida,
    esperar mais e mais barato que levar um banimento.
    """
    base, dobra, teto = (EXPLICITOS.get(motivo) or TEMPORARIOS.get(motivo)
                         or EXPLICITOS["http_403"])
    n = max(1, consecutivos)
    segundos = min(base * (2 ** (n - 1)) if dobra else base, teto)
    if retry_after is not None and retry_after > segundos:
        # O site pediu mais tempo: vale o pedido dele, ate o teto geral.
        segundos = min(retry_after, TETO)
    return timedelta(seconds=segundos)
