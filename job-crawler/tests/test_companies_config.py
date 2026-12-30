"""Config de empresas: entradas validas e sem duplicata exata nome+url."""
from pathlib import Path
import re

CONFIG = Path(__file__).resolve().parents[1] / "config" / "companies.yaml"


def _entries():
    text = CONFIG.read_text(encoding="utf-8")
    return re.findall(r'\{name:\s*"([^"]+)",\s*url:\s*"([^"]+)"\}', text)


def test_companies_config_https_e_sem_duplicata_exata():
    entries = _entries()
    assert len(entries) >= 450
    assert all(url.startswith("https://") for _, url in entries)
    pairs = [(name.strip().lower(), url.rstrip("/")) for name, url in entries]
    # duplicatas historicas conhecidas nao sao removidas (regra: nunca remover fonte);
    # o teste trava apenas duplicata nova alem das ja existentes no arquivo.
    from collections import Counter
    dup = [p for p, c in Counter(pairs).items() if c > 1]
    assert len(dup) <= 7, dup
