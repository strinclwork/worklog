#!/usr/bin/env python3
"""Hlídač inzerátů: VW Golf VII 1.2 TSI 81 kW, jen hatchback, rok od 2016, max 150 000 km, max 220 000 Kč.

Zdroje: sauto.cz (JSON API), auto.bazos.cz (HTML), sbazar.cz (JSON API), aaaauto.cz (schema.org ve výpisu).
Nové inzeráty porovnává se souborem seen.json (ID už viděných inzerátů).

Použití:
  python golf_hlidac.py            # najde nové, vypíše je a uloží seen.json + posledni.md
  python golf_hlidac.py --dry-run  # jen ukáže, nic neuloží
  python golf_hlidac.py --vse      # vypíše všechny vyhovující (nejen nové), nic neuloží
"""
import argparse
import html
import json
import re
import sys
import urllib.parse
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path

# ---------------- KONFIGURACE ----------------
MAX_KM = 150_000
MAX_CENA = 220_000
MIN_CENA = 40_000      # Bazoš: odfiltruje díly a příslušenství
ROK_OD = 2016          # Golf VII 1.2 TSI: výroba cca 11/2012 až 2017
ROK_2012_POVOLIT = False  # 2012 projde jen se zmínkou VII/7 nebo s 1. registrací 10–12/2012
VYKON_KW = 81          # 1.2 TSI 81 kW = 110 k; Sauto filtruje přes API, Bazoš z textu
# ---------------------------------------------

DIR = Path(__file__).resolve().parent
SEEN_FILE = DIR / "seen.json"
REPORT_FILE = DIR / "posledni.md"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}

KOMBI = re.compile(r"\b(combi|kombi|variant|sportsvan|sportsvan|plus|alltrack|cabrio)\b", re.I)
PRODANO = re.compile(r"\b(prodáno|prodano|rezervace|rezervováno)\b", re.I)
GOLF6 = re.compile(r"golf\W{0,3}(vi|6)\b|(?<![\w.,])VI(?![\wI])")  # "Golf VI", "Golf, VI", samostatné "VI"
VYKON = re.compile(r"\b(\d{2,3})\s*(kw|k|ps|hp|koní)\b", re.I)


def vykon_ok(text):
    """Vrátí (projde, poznámka). Uvedený jiný výkon než 81 kW / 110 k vyřadí, neuvedený pustí s poznámkou."""
    vals = [(int(n), j.lower()) for n, j in VYKON.findall(text)]
    kw = [n for n, j in vals if j == "kw"] or [round(n * 0.7355) for n, j in vals if j != "kw" and 80 <= n <= 130]
    if not kw:
        return True, "výkon neuveden"
    return (VYKON_KW in kw or round(110 * 0.7355) in kw), ""


GOLF7 = re.compile(r"golf\W{0,3}(vii|7)\b|\bVII\b|\bmk7\b", re.I)


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", errors="ignore")


def rok_ok(rok, text, mesic=None):
    """Vrátí (projde, poznámka). Golf VII se vyrábí od cca 09/2012."""
    if GOLF6.search(text) and not GOLF7.search(text):
        return False, ""
    if rok is None:
        return True, "rok neuveden"
    if rok >= ROK_OD:
        return True, ""
    if rok == 2012 and ROK_2012_POVOLIT:
        if GOLF7.search(text):
            return True, ""
        if mesic and mesic >= 10:  # VII na trhu od cca 10–11/2012
            return True, "r. 2012 – ověř, zda VII"
        return False, ""  # 2012 bez zmínky o VII = téměř jistě Golf VI
    return False, ""


# ---------------- SAUTO ----------------
def sauto():
    base = "https://www.sauto.cz/api/v1/items/search"
    params = {
        "category_id": 838,
        "manufacturer_model_seo": "volkswagen:golf",
        "tachometer_to": MAX_KM,
        "price_to": MAX_CENA,
        "fuel_seo": "benzin",
        "vehicle_body_seo": "hatchback",
        "engine_volume_from": 1100,
        "engine_volume_to": 1300,
        "engine_power_from": VYKON_KW,
        "engine_power_to": VYKON_KW,
        "limit": 100,
    }
    out, offset = [], 0
    while True:
        params["offset"] = offset
        d = json.loads(get(base + "?" + urllib.parse.urlencode(params)))
        res = d.get("results", [])
        for it in res:
            text = it.get("name") or f"Volkswagen Golf {it.get('additional_model_name','')}"
            mdate = it.get("in_operation_date") or it.get("manufacturing_date") or ""
            rok = int(mdate[:4]) if mdate[:4].isdigit() else None
            mesic = int(mdate[5:7]) if mdate[5:7].isdigit() else None
            ok, pozn = rok_ok(rok, text, mesic)
            if not ok or KOMBI.search(text):
                continue
            loc = it.get("locality") or {}
            out.append({
                "id": f"sauto-{it['id']}",
                "zdroj": "Sauto",
                "nazev": text.strip(),
                "cena": it.get("price"),
                "km": it.get("tachometer"),
                "rok": rok,
                "prevodovka": (it.get("gearbox_cb") or {}).get("name", ""),
                "misto": loc.get("district") or loc.get("municipality", ""),
                "url": f"https://www.sauto.cz/osobni/detail/volkswagen/golf/{it['id']}",
                "pozn": pozn,
            })
        offset += len(res)
        if not res or offset >= d["pagination"]["total"]:
            break
    return out


# ---------------- BAZOŠ ----------------
RE_ITEM = re.compile(
    r'<div class="inzeraty inzeratyflex">.*?<h2 class=nadpis><a href="(/inzerat/(\d+)/[^"]+)">(.*?)</a>'
    r'.*?<div class=popis>(.*?)</div>.*?<div class="inzeratycena">(.*?)</div>'
    r'.*?<div class="inzeratylok">(.*?)</div>', re.S)


def parse_km(text):
    t = text.lower().replace("\xa0", " ")
    cands = []
    for m in re.finditer(r"(\d{1,3}(?:[ .]\d{3})+|\d{4,6})\s*(?:km|kilometr)", t):
        cands.append(int(re.sub(r"\D", "", m.group(1))))
    for m in re.finditer(r"(\d{2,3})(?:[.,]\d)?\s*(?:tis\.?\s*km|tkm|tis\b|xxx)", t):
        cands.append(int(m.group(1)) * 1000)
    cands = [c for c in cands if 5_000 <= c <= 500_000]
    return max(cands) if cands else None


def parse_rok(text):
    roky = [int(y) for y in re.findall(r"\b(20[01]\d|202\d)\b", text)]
    roky = [y for y in roky if 2008 <= y <= date.today().year]
    return min(roky) if roky else None


def bazos():
    out, seen_ids = [], set()
    # fulltext Bazoše nebere "1,2" a "1.2tsi" jako "1.2 tsi", proto víc dotazů
    for qi, hledat in enumerate(("golf 1.2 tsi", "golf 1,2 tsi", "golf 1.2tsi", "golf 1,2tsi")):
        _bazos_dotaz(hledat, qi == 0, out, seen_ids)
    return out


def _bazos_dotaz(hledat, prvni, out, seen_ids):
    start = 0
    q = {"hledat": hledat, "rubriky": "auto", "hlokalita": "", "humkreis": "25",
         "cenaod": "", "cenado": str(MAX_CENA), "order": ""}
    while start < 400:
        path = "volkswagen/" + (f"{start}/" if start else "")
        try:
            h = get(f"https://auto.bazos.cz/{path}?" + urllib.parse.urlencode(q))
        except urllib.error.HTTPError as e:
            if e.code == 404:  # za poslední stránkou
                break
            raise
        items = RE_ITEM.findall(h)
        if not items:
            if start == 0 and prvni:  # první stránka bez inzerátů = změna HTML nebo blokace, ne konec výsledků
                raise RuntimeError("první stránka bez inzerátů (změna webu nebo blokace)")
            break
        for href, iid, title, popis, cena, lok in items:
            if iid in seen_ids:
                continue
            seen_ids.add(iid)
            title = html.unescape(re.sub(r"<[^>]+>", "", title)).strip()
            popis = html.unescape(re.sub(r"<[^>]+>", "", popis)).strip()
            text = f"{title} {popis}"
            low = text.lower()
            if "golf" not in title.lower() or not re.search(r"1[.,]\s?2\s*tsi", low):
                continue
            if KOMBI.search(text) or PRODANO.search(title):
                continue
            km = parse_km(text)
            if km is not None and km > MAX_KM:
                continue
            m = re.search(r"\b(\d{1,2})\s*/\s*(20[12]\d)\b", title)
            rok = int(m.group(2)) if m else (parse_rok(title) or parse_rok(text))
            mesic = int(m.group(1)) if m else None
            ok, pozn = rok_ok(rok, text, mesic)
            if not ok:
                continue
            ok_v, pozn_v = vykon_ok(text)
            if not ok_v:
                continue
            pozn = ", ".join(x for x in (pozn, pozn_v) if x)
            cena_n = re.sub(r"\D", "", html.unescape(re.sub(r"<[^>]+>", "", cena)))
            cena_n = int(cena_n) if cena_n else None
            if cena_n is not None and not (MIN_CENA <= cena_n <= MAX_CENA):
                continue
            if km is None:
                pozn = ", ".join(p for p in (pozn, "km neuvedeny v náhledu") if p)
            out.append({
                "id": f"bazos-{iid}",
                "zdroj": "Bazoš",
                "nazev": title,
                "cena": cena_n,
                "km": km,
                "rok": rok,
                "prevodovka": ("Manuální" if re.search(r"manuál|manual|6\s*kv|5\s*kv|m[56]\b", low)
                               else "DSG" if re.search(r"\bdsg\b|automat", low) else ""),
                "misto": html.unescape(re.sub(r"<br>.*", "", lok)).strip(),
                "url": "https://auto.bazos.cz" + href,
                "pozn": pozn,
            })
        start += 40


# ---------------- SBAZAR ----------------
NE_HATCHBACK = re.compile(r"\b(sportsvan|plus|cabrio|kabrio|cabriolet|kabriolet)\b", re.I)


def sbazar():
    """Sbazar (Seznam). Inzeráty zrcadlené ze Sauta se přeskočí (Sauto se prohledává zvlášť),
    u ostatních se kvůli roku, km a výkonu načte detail."""
    base = "https://www.sbazar.cz/api/v1/items/search"
    kandidati = {}
    for fraze in ("golf 1.2 tsi", "golf 1,2 tsi"):
        offset = 0
        while offset < 600:
            d = json.loads(get(base + "?" + urllib.parse.urlencode(
                {"phrase": fraze, "limit": 60, "offset": offset})))
            res = d.get("results", [])
            for it in res:
                nazev = it.get("name") or ""
                cena = it.get("price") or 0
                if it.get("is_advert_mirroring") or "volkswagen" not in (it.get("category") or {}).get("seo_name", ""):
                    continue
                if "golf" not in nazev.lower() or not re.search(r"1[.,]\s?2\s*tsi", nazev.lower()):
                    continue
                if KOMBI.search(nazev) or NE_HATCHBACK.search(nazev) or PRODANO.search(nazev):
                    continue
                if cena and not (MIN_CENA <= cena <= MAX_CENA):
                    continue
                kandidati[it["id"]] = it
            offset += len(res)
            if not res or offset >= d["pagination"]["total"]:
                break
    out = []
    for iid, it in kandidati.items():
        det = json.loads(get(f"https://www.sbazar.cz/api/v1/items/{iid}")).get("result", {})
        popis = det.get("description") or ""
        text = f"{it['name']} {popis}"
        low = text.lower()
        m = re.search(r"karoserie:\s*(\w+)", low)
        if m and m.group(1) != "hatchback":
            continue
        m = re.search(r"stav tachometru:\s*([\d\s]+)\s*km", low)
        km = int(re.sub(r"\D", "", m.group(1))) if m else parse_km(text)
        if km is not None and km > MAX_KM:
            continue
        m = re.search(r"v provozu od:\s*\d{1,2}\.(\d{1,2})\.(\d{4})", low)
        rok, mesic = (int(m.group(2)), int(m.group(1))) if m else (parse_rok(text), None)
        ok, pozn = rok_ok(rok, text, mesic)
        if not ok:
            continue
        ok_v, pozn_v = vykon_ok(text)
        if not ok_v:
            continue
        pozn = ", ".join(x for x in (pozn, pozn_v, "" if km else "km neuvedeny") if x)
        loc = it.get("locality") or {}
        out.append({
            "id": f"sbazar-{iid}",
            "zdroj": "Sbazar",
            "nazev": it["name"].strip(),
            "cena": it.get("price") or None,
            "km": km,
            "rok": rok,
            "prevodovka": ("Manuální" if re.search(r"převodovka:\s*manu|manuál", low)
                           else "DSG" if re.search(r"\bdsg\b|převodovka:\s*autom", low) else ""),
            "misto": loc.get("district") or loc.get("municipality", ""),
            "url": f"https://www.sbazar.cz/inzerat/{it['seo_name']}",
            "pozn": pozn,
        })
    return out


# ---------------- AAA AUTO ----------------
RE_JSONLD = re.compile(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', re.S)


def aaaauto():
    """AAA Auto: strukturovaná data (schema.org) přímo ve výpisu, bez detailů."""
    out, page = [], 1
    while page <= 20:
        h = get(f"https://www.aaaauto.cz/ojete-vozy/volkswagen/golf?page={page}")
        auta = []
        for blok in RE_JSONLD.findall(h):
            try:
                d = json.loads(blok)
            except ValueError:
                continue
            uzly = d if isinstance(d, list) else d.get("@graph", [d])
            for x in uzly:
                if isinstance(x, dict) and x.get("@type") == "ItemList":
                    auta += [e.get("item") or {} for e in x.get("itemListElement", [])]
        if not auta:
            if page == 1:
                raise RuntimeError("první stránka bez inzerátů (změna webu nebo blokace)")
            break
        for a in auta:
            eng = a.get("vehicleEngine") or {}
            ccm = (eng.get("engineDisplacement") or {}).get("value") or 0
            kw = (eng.get("enginePower") or {}).get("value")
            km = (a.get("mileageFromOdometer") or {}).get("value")
            cena = (a.get("offers") or {}).get("price")
            rok = int(str(a.get("dateVehicleFirstRegistered") or "0")[:4]) or None
            if not (1100 <= ccm <= 1300) or kw != VYKON_KW:
                continue
            if (a.get("bodyType") or "").lower() != "hatchback":
                continue
            if (rok and rok < ROK_OD) or (km and km > MAX_KM) or (cena and cena > MAX_CENA):
                continue
            url = (a.get("@id") or "").split("#")[0]
            out.append({
                "id": "aaa-" + url.rstrip("/").split("/")[-1],
                "zdroj": "AAA Auto",
                "nazev": a.get("name", ""),
                "cena": cena,
                "km": km,
                "rok": rok,
                "prevodovka": {"Manual": "Manuální", "Automatic": "Automatická"}.get(a.get("vehicleTransmission"), ""),
                "misto": "",
                "url": url,
                "pozn": "",
            })
        if f"golf?page={page + 1}" not in h:
            break
        page += 1
    return out


# ---------------- VÝSTUP ----------------
def fmt(n, unit):
    return f"{n:,}".replace(",", " ") + f" {unit}" if n else "?"


def tabulka(items):
    rows = ["| Zdroj | Inzerát | Rok | Najeto | Cena | Převodovka | Místo | Pozn. |",
            "|---|---|---|---|---|---|---|---|"]
    for i in sorted(items, key=lambda x: x["cena"] or 10**9):
        nazev = i["nazev"].replace("|", "/")[:70]
        rows.append(f"| {i['zdroj']} | [{nazev}]({i['url']}) | {i['rok'] or '?'} | {fmt(i['km'], 'km')} | "
                    f"{fmt(i['cena'], 'Kč')} | {i['prevodovka']} | {i['misto']} | {i['pozn']} |")
    return "\n".join(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="jen ukázat, nic neuložit")
    ap.add_argument("--vse", action="store_true", help="vypsat všechny vyhovující, nic neuložit")
    a = ap.parse_args()

    vse, chyby = [], []
    for nazev, fn in (("Sauto", sauto), ("Bazoš", bazos), ("Sbazar", sbazar), ("AAA Auto", aaaauto)):
        try:
            vse += fn()
        except Exception as e:  # zdroj nedostupný, druhý běží dál
            chyby.append(f"{nazev}: {e}")

    seen = set(json.loads(SEEN_FILE.read_text())) if SEEN_FILE.exists() else set()
    prvni_beh = not seen
    nove = vse if a.vse else [i for i in vse if i["id"] not in seen]

    hlav = (f"# Golf VII 1.2 TSI {VYKON_KW} kW, od {ROK_OD} – {date.today():%d. %m. %Y}\n\n"
            f"Vyhovuje celkem: {len(vse)} | {'všechny' if a.vse else 'nové'}: {len(nove)}"
            + (" (první běh – vše je nové)" if prvni_beh and not a.vse else "") + "\n")
    if chyby:
        hlav += "\n**Chyby zdrojů:** " + "; ".join(chyby) + "\n"
    report = hlav + ("\n" + tabulka(nove) + "\n" if nove else "\nŽádné nové inzeráty.\n")
    print(report)

    if not a.dry_run and not a.vse:
        SEEN_FILE.write_text(json.dumps(sorted(seen | {i["id"] for i in vse}), indent=0))
        REPORT_FILE.write_text(report, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
