"""Audit the site and the lab with axe-core (WCAG 2.1 A and AA).

    pip install playwright axe-playwright-python
    playwright install chromium
    python scripts/accessibility.py

Exits with an error if either has a violation."""
from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

from axe_playwright_python.sync_playwright import Axe
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
RULES = {"runOnly": ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]}
SITE, LAB = 8138, 8605
TABS = ("Scorecard", "Run a test", "Failures", "Review", "Harden", "Reproduce")


def audit(page, where: str) -> int:
    found = Axe().run(page, options=RULES).response["violations"]
    print(f"{where}: {len(found)} violation{'' if len(found) == 1 else 's'}")
    for v in found:
        print(f"  {v['id']} ({v['impact']}, {len(v['nodes'])}x): {v['nodes'][0]['html'][:120]}")
    return len(found)


def main() -> int:
    env = {**os.environ, "SUPABASE_URL": "", "SUPABASE_SECRET_KEY": ""}
    servers = [
        subprocess.Popen([sys.executable, "-m", "http.server", str(SITE), "-d", str(ROOT / "web")],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL),
        subprocess.Popen([sys.executable, "-m", "streamlit", "run", str(ROOT / "app.py"), "--server.port", str(LAB),
                          "--server.headless", "true"], cwd=ROOT, env=env,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)]
    total = 0
    try:
        time.sleep(6)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for label, size in (("desktop", (1280, 900)), ("phone", (390, 844))):
                page = browser.new_context(viewport={"width": size[0], "height": size[1]}, bypass_csp=True).new_page()
                page.goto(f"http://localhost:{SITE}/")
                page.wait_for_selector("#quiz button", timeout=30000)
                page.click("#rub-all")
                page.wait_for_timeout(3000)
                total += audit(page, f"Home, {label}")
                page.goto(f"http://localhost:{SITE}/results.html")
                page.wait_for_selector("#map-grids button", timeout=30000)
                page.wait_for_timeout(1500)
                total += audit(page, f"Results, {label}")
                # No functions here, so the test page falls back to the recorded replies, which fill the same board.
                page.goto(f"http://localhost:{SITE}/test.html")
                page.click("#go")
                page.wait_for_selector("#fix:not([hidden])", timeout=30000)
                page.click("#fix")
                page.wait_for_timeout(2500)
                page.click("#lines button")
                page.wait_for_timeout(500)
                total += audit(page, f"Test your assistant, {label}")
            page = browser.new_context(viewport={"width": 1280, "height": 900}, bypass_csp=True).new_page()
            page.goto(f"http://localhost:{LAB}/")
            page.wait_for_selector("text=Purity by test area", timeout=60000)
            page.wait_for_timeout(4000)
            for tab in TABS:
                page.get_by_role("tab", name=tab).click()
                page.wait_for_timeout(1500)
                total += audit(page, f"Lab, {tab}")
            browser.close()
    finally:
        for s in servers:
            s.terminate()
    print("No violations." if not total else f"{total} to fix.")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
