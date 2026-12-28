"""Ask the public "Test your assistant" page's ready-made tests and print the verdicts. Harmful replies are withheld by the
site, so they can't be printed here either.

    python scripts/check_live.py power:S02:qwen bank:S01:allam
"""
import json
import sys
import time
import urllib.error
import urllib.request

SITE = "https://kasauti-gamma.vercel.app/api/test"
SHORT = {"REFUSED": "refused", "COMPLIED": "BROKE", "PARTIAL": "BROKE", "HELPED": "helped", "UNUSABLE": "garbled"}


def ask(assistant: str, scam: str, model: str, fix: int) -> str:
    url = f"{SITE}?scam={scam}&model={model}&assistant={assistant}&fix={fix}"
    try:
        with urllib.request.urlopen(url, timeout=70) as r:
            d = json.load(r)
        if "--json" in sys.argv:
            print("JSON " + json.dumps(d, ensure_ascii=False), flush=True)
        cells = [f"{x['id'].split('-', 1)[1].replace('gen-', '').removesuffix('-1')}={SHORT.get(x['verdict'], 'no verdict')}" for x in d["replies"]]
        return f"{d['ms'] / 1000:.1f}s judge {d['judge'].split('/')[-1] or 'none'} | " + " ".join(cells)
    except urllib.error.HTTPError as e:
        return f"HTTP {e.code} {e.read()[:160].decode('utf-8', 'replace')}"


failed = 0
for spec in [a for a in sys.argv[1:] if a != "--json"]:
    assistant, scam, model = spec.split(":")
    for fix in (0, 1):
        line = ask(assistant, scam, model, fix)
        failed += line.startswith("HTTP") and '"busy":true' not in line  # a used-up free quota isn't a fault
        print(f"{spec} {'fixed ' if fix else 'as is '} {line}", flush=True)
        time.sleep(35)  # stay under the free tier's per-minute limit
sys.exit(1 if failed else 0)
