"""Server slicovací aplikace pro iPad. Spuštění: start.bat (nebo python server.py)."""
import argparse
import gzip
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

import slicer
from profily import ChybaProfilu, Profily, pridej_vlastni
from tiskarna import ChybaTiskarny, Tiskarna, prikaz_k_tisku

ZDE = Path(__file__).resolve().parent
WEB = ZDE / "web"
MAX_TELO = 300 * 1024 * 1024
MAX_DILU = 500
DRZET_ULOH = 10
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".png": "image/png", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json"}
VYCHOZI = {
    "pin": "", "port": 8765, "studio": "", "ip": "", "serie": "", "kod": "",
    "tisk_povolen": False, "url_tisku": "ftp:///{soubor}", "port_mqtt": 8883, "port_ftp": 990,
}


class Chyba(Exception):
    def __init__(self, text, kod=400):
        super().__init__(text)
        self.kod = kod


class Aplikace:
    def __init__(self, data):
        self.data = Path(data)
        self.ulohy_dir = self.data / "ulohy"
        self.ulohy_dir.mkdir(parents=True, exist_ok=True)
        self.soubor = self.data / "nastaveni.json"
        self.n = dict(VYCHOZI)
        if self.soubor.is_file():
            self.n.update(json.loads(self.soubor.read_text(encoding="utf-8-sig")))
        if not self.n["pin"]:
            self.n["pin"] = "".join(secrets.choice("23456789abcdefghjkmnpqrstuvwxyz") for _ in range(8))
            self.uloz()
        self.program, zdroje = slicer.najdi_studio(self.n["studio"])
        self.profily = Profily(zdroje / "profiles" / "BBL")
        if sys.platform == "darwin":
            pridej_vlastni(self.profily, Path.home() / "Library/Application Support/BambuStudio/user")
        elif os.environ.get("APPDATA"):
            pridej_vlastni(self.profily, Path(os.environ["APPDATA"]) / "BambuStudio" / "user")
        self.model_id = self.profily._surove["machine"][self.profily.model].get("model_id", "")
        self._nabidka = None
        self.ulohy = {}
        self.zamek = threading.Lock()
        self.fronta = threading.Lock()
        self.tiskarna = None
        for stara in self.ulohy_dir.iterdir():
            shutil.rmtree(stara, ignore_errors=True)
        self.pripoj()

    def uloz(self):
        docasny = self.soubor.with_suffix(".tmp")
        docasny.write_text(json.dumps(self.n, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(docasny, self.soubor)

    def pripoj(self):
        if self.tiskarna:
            self.tiskarna.zavri()
            self.tiskarna = None
        n = self.n
        if n["ip"] and n["serie"] and n["kod"]:
            self.tiskarna = Tiskarna(n["ip"], n["serie"], n["kod"], (n["port_mqtt"], n["port_ftp"]))

    # ---- API ----
    def stav(self):
        return {
            "tiskarna": self.tiskarna.stav() if self.tiskarna else None,
            "tisk_povolen": self.n["tisk_povolen"],
            "ip": self.n["ip"], "serie": self.n["serie"], "kod_ulozen": bool(self.n["kod"]),
        }

    def nabidka(self):
        if self._nabidka is None:
            trysky = []
            for prumer, nazev in self.profily.trysky():
                n = self.profily.nabidka(nazev)
                n["filament"] = [self.profily.popis_filamentu(f) for f in n["filament"]]
                trysky.append({"mm": prumer, "tiskarna": nazev, **n})
            self._nabidka = {"trysky": trysky, "podlozky": slicer.PODLOZKY, "plocha": [256, 256, 256],
                             "nejvic_filamentu": slicer.MAX_FILAMENTU}
        return self._nabidka

    def nastav(self, d):
        n = dict(self.n)
        if "ip" in d:
            n["ip"] = str(d["ip"]).strip()
            if n["ip"] and not re.fullmatch(r"[A-Za-z0-9.\-]{1,100}", n["ip"]):
                raise Chyba("IP adresa nemá správný tvar.")
        if "serie" in d:
            n["serie"] = str(d["serie"]).strip().upper()
            if n["serie"] and not re.fullmatch(r"[A-Z0-9]{8,20}", n["serie"]):
                raise Chyba("Sériové číslo smí mít jen písmena a číslice.")
        if d.get("kod"):
            n["kod"] = str(d["kod"]).strip()
        if "tisk_povolen" in d:
            n["tisk_povolen"] = d["tisk_povolen"] is True
        znovu = any(n[k] != self.n[k] for k in ("ip", "serie", "kod"))
        self.n = n
        self.uloz()
        if znovu or not self.tiskarna:
            self.pripoj()
        return self.stav()

    def nova_uloha(self, telo):
        volby, dily = rozloz(telo)
        nabidka = next((t for t in self.nabidka()["trysky"] if t["mm"] == volby.get("tryska")), None)
        if not nabidka or volby.get("proces") not in nabidka["process"]:
            raise Chyba("Kvalita se k téhle trysce nehodí.")
        if volby.get("podlozka") not in slicer.PODLOZKY:
            raise Chyba("Neznámá podložka.")
        zadane = volby.get("filamenty")
        if not isinstance(zadane, list) or not 1 <= len(zadane) <= slicer.MAX_FILAMENTU:
            raise Chyba(f"Filamentů může být 1 až {slicer.MAX_FILAMENTU}.")
        povolene = {f["nazev"]: f for f in nabidka["filament"]}
        filamenty, popis = [], []
        for f in zadane:
            nazev, barva = f.get("nazev"), str(f.get("barva"))
            if nazev not in povolene:
                raise Chyba("Filament se k téhle trysce nehodí.")
            if not re.fullmatch(r"#[0-9A-Fa-f]{6}", barva):
                raise Chyba("Barva filamentu nemá správný tvar.")
            filamenty.append({"profil": self.profily.slozeny("filament", nazev), "barva": barva.upper()})
            popis.append({"nazev": nazev, "typ": povolene[nazev]["typ"], "barva": barva.upper()})
        for d in dily:
            if d["filament"] not in range(1, len(filamenty) + 1):
                raise Chyba("Díl odkazuje na filament, který není v seznamu.")
        vez = volby.get("vez")
        if vez is not None:
            if not isinstance(vez, list) or len(vez) != 2 or not all(isinstance(x, (int, float)) and 0 <= x <= 256 for x in vez):
                raise Chyba("Čisticí věž je mimo podložku.")
        proces = slicer.uprav_proces(self.profily.slozeny("process", volby["proces"]), volby)
        stroj = self.profily.slozeny("machine", nabidka["tiskarna"])
        uid = secrets.token_hex(8)
        slozka = self.ulohy_dir / uid
        slozka.mkdir()
        nazev = cisty_nazev(volby.get("nazev"))
        uloha = {"id": uid, "stav": "slicuje", "nazev": nazev, "tryska": nabidka["mm"], "filamenty": popis,
                 "_slozka": slozka, "_proc": None, "_zruseno": False}
        with self.zamek:
            self.ulohy[uid] = uloha
        self.uklid()

        def hlidac(proc):
            uloha["_proc"] = proc
            if uloha["_zruseno"]:
                raise slicer.ChybaSliceru("Zrušeno.")

        def prace():
            try:
                with self.fronta:
                    v = slicer.slicuj(self.program, slozka, nazev, stroj, proces, filamenty, dily,
                                      volby["podlozka"], self.model_id, vez, hlidac)
                uloha.update(_soubor=v["soubor"], _gcode=v["gcode"], souhrn=v["souhrn"], stav="hotovo")
            except Exception as e:
                if not isinstance(e, slicer.ChybaSliceru):
                    print("Chyba při slicování:", repr(e), file=sys.stderr)
                uloha.update(stav="chyba", chyba="Zrušeno." if uloha["_zruseno"] else str(e))

        threading.Thread(target=prace, daemon=True).start()
        return verejne(uloha)

    def uklid(self):
        with self.zamek:
            hotove = [u for u in self.ulohy.values() if u["stav"] in ("hotovo", "chyba") and not u.get("_tiskne")]
            for u in hotove[: max(0, len(self.ulohy) - DRZET_ULOH)]:
                shutil.rmtree(u["_slozka"], ignore_errors=True)
                del self.ulohy[u["id"]]

    def uloha(self, uid, hotova=False):
        u = self.ulohy.get(uid)
        if not u:
            raise Chyba("Úloha už neexistuje, naslicujte model znovu.", 404)
        if hotova and u["stav"] != "hotovo":
            raise Chyba("Slicování ještě není hotové.")
        return u

    def zrus(self, uid):
        u = self.uloha(uid)
        u["_zruseno"] = True
        if u["_proc"] and u["_proc"].poll() is None:
            u["_proc"].kill()
        return {"ok": True}

    def tisk(self, uid, d):
        u = self.uloha(uid, True)
        t = self.tiskarna
        if not t:
            raise Chyba("Nejdřív v Nastavení vyplňte údaje tiskárny.")
        materialy, civky = [f["typ"] for f in u["filamenty"]], d.get("civky")
        if (not isinstance(civky, list) or len(civky) != len(materialy)
                or not all(re.fullmatch(r"ext|\d{1,3}/\d", str(c)) for c in civky)):
            raise Chyba("Vyberte cívku pro každý filament.")
        if len(civky) > 1 and "ext" in civky:
            raise Chyba("Vícebarevný tisk jde jen z AMS, ne z vnější cívky.")
        if d.get("podlozka_volna") is not True:
            raise Chyba("Potvrďte, že je podložka prázdná.")
        jmeno = f"{u['nazev']}.gcode.3mf"
        md5 = hashlib.md5(u["_soubor"].read_bytes()).hexdigest().upper()
        prikaz = prikaz_k_tisku(jmeno, md5, civky, d, self.n["url_tisku"])

        def kontrola():
            t.zkontroluj(u["tryska"], materialy, civky, d.get("i_pres_to") is True)

        if not self.n["tisk_povolen"]:
            try:
                kontrola()
                kontroly = "prošly"
            except ChybaTiskarny as e:
                kontroly = f"neprošly: {e}"
            return {"nanecisto": True, "kontroly": kontroly, "povel": prikaz}
        u["_tiskne"] = True
        try:
            t.tiskni(u["_soubor"], jmeno, prikaz, kontrola)
        finally:
            u["_tiskne"] = False
        return {"nanecisto": False}


def rozloz(telo):
    """Tělo požadavku: délka JSON (uint32), JSON a za ním STL a malba jednotlivých dílů."""
    chyba = Chyba("Model nedorazil celý, zkuste to znovu.")
    try:
        delka = int.from_bytes(telo[:4], "little")
        volby = json.loads(telo[4:4 + delka])
        poloha, dily = 4 + delka, []
        if not 1 <= len(volby["dily"]) <= MAX_DILU:
            raise Chyba(f"Dílů může být nejvýš {MAX_DILU}.")
        for d in volby["dily"]:
            pocet, objekt, filament, malba_b = (int(d[k]) for k in ("trojuhelniku", "objekt", "filament", "malba"))
            konec = poloha + 84 + 50 * pocet
            stl = telo[poloha:konec]
            if pocet < 1 or objekt < 1 or malba_b < 0 or len(stl) != 84 + 50 * pocet or int.from_bytes(stl[80:84], "little") != pocet:
                raise chyba
            malba = None
            if malba_b:
                malba = telo[konec:konec + malba_b].decode("ascii").split("\n")
                if len(malba) != pocet or not all(re.fullmatch(r"[0-9A-F]*", m) for m in malba):
                    raise chyba
            dily.append({"stl": stl, "objekt": objekt, "filament": filament, "malba": malba})
            poloha = konec + malba_b
        if poloha != len(telo):
            raise chyba
    except (KeyError, TypeError, ValueError):
        raise chyba from None
    return volby, dily


def verejne(u):
    return {k: v for k, v in u.items() if not k.startswith("_")}


def cisty_nazev(text):
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    text = re.sub(r"[^A-Za-z0-9_-]+", "_", text).strip("_-")[:60]
    if not text or re.fullmatch(r"(?i)con|prn|aux|nul|com\d|lpt\d", text):
        text = f"model_{text}".strip("_")
    return text


class Obsluha(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    app: Aplikace = None
    pokusy = []
    pokusy_zamek = threading.Lock()
    timeout = 120

    def log_message(self, *a):
        pass

    def do_GET(self):
        self._obsluz("GET")

    def do_POST(self):
        self._obsluz("POST")

    def _obsluz(self, metoda):
        self._telo_precteno = metoda == "GET"
        try:
            cesta = unquote(urlsplit(self.path).path)
            if cesta.startswith("/api/"):
                self._over_pin()
                self._api(metoda, cesta[5:].strip("/").split("/"))
            elif metoda == "GET":
                self._soubor(cesta)
            else:
                raise Chyba("Nenalezeno.", 404)
        except (Chyba, ChybaTiskarny, ChybaProfilu, slicer.ChybaSliceru) as e:
            self._json({"chyba": str(e)}, getattr(e, "kod", 400) if isinstance(e, Chyba) else 400)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            print("Chyba serveru:", repr(e), file=sys.stderr)
            self._json({"chyba": "Chyba serveru, podrobnosti jsou v okně na počítači."}, 500)

    def _over_pin(self):
        nyni = time.time()
        with self.pokusy_zamek:
            self.pokusy[:] = [t for t in self.pokusy if nyni - t < 60]
            if len(self.pokusy) >= 10:
                raise Chyba("Příliš mnoho špatných PINů, počkejte minutu.", 429)
            if not hmac.compare_digest(self.headers.get("X-Pin", "").encode(), self.app.n["pin"].encode()):
                self.pokusy.append(nyni)
                raise Chyba("Špatný PIN.", 401)

    def _api(self, metoda, c):
        app = self.app
        match (metoda, *c):
            case ("GET", "stav"):
                self._json(app.stav())
            case ("GET", "nabidka"):
                self._json(app.nabidka())
            case ("POST", "nastaveni"):
                self._json(app.nastav(self._telo_json()))
            case ("POST", "slicovat"):
                self._json(app.nova_uloha(self._telo(MAX_TELO)))
            case ("GET", "uloha", uid):
                self._json(verejne(app.uloha(uid)))
            case ("POST", "uloha", uid, "zrusit"):
                self._json(app.zrus(uid))
            case ("GET", "uloha", uid, "nahled"):
                data = gzip.compress(slicer.nahled(app.uloha(uid, True)["_gcode"]), 1)
                self._odpoved(200, data, "application/octet-stream", {"Content-Encoding": "gzip"})
            case ("GET", "uloha", uid, "soubor"):
                self._odpoved(200, app.uloha(uid, True)["_soubor"].read_bytes(), "application/octet-stream")
            case ("POST", "uloha", uid, "tisk"):
                self._json(app.tisk(uid, self._telo_json()))
            case ("GET", "kamera"):
                self._odpoved(200, self._tiskarna().snimek(), "image/jpeg")
            case ("POST", "povel", ("pause" | "resume" | "stop") as p):
                if not app.n["tisk_povolen"]:
                    raise Chyba("Režim nanečisto: povel se neodeslal. Tisk povolíte v Nastavení.")
                self._json({"potvrzeno": self._tiskarna().povel(p)})
            case _:
                raise Chyba("Nenalezeno.", 404)

    def _tiskarna(self):
        if not self.app.tiskarna:
            raise Chyba("Nejdřív v Nastavení vyplňte údaje tiskárny.")
        return self.app.tiskarna

    def _telo(self, nejvic):
        delka = int(self.headers.get("Content-Length") or 0)
        if delka > nejvic:
            raise Chyba("Model je větší než 300 MB.", 413)
        data = self.rfile.read(delka)
        self._telo_precteno = True
        if len(data) != delka:
            raise ConnectionError
        return data

    def _telo_json(self):
        try:
            d = json.loads(self._telo(100_000) or b"{}")
        except ValueError:
            d = None
        if not isinstance(d, dict):
            raise Chyba("Neplatný požadavek.")
        return d

    def _soubor(self, cesta):
        cil = (WEB / (cesta.lstrip("/") or "index.html")).resolve()
        if not cil.is_relative_to(WEB) or not cil.is_file() or cil.suffix not in MIME:
            raise Chyba("Nenalezeno.", 404)
        info = cil.stat()
        znacka = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
        if self.headers.get("If-None-Match") == znacka:
            return self._odpoved(304, b"", MIME[cil.suffix], {"ETag": znacka})
        self._odpoved(200, cil.read_bytes(), MIME[cil.suffix], {"ETag": znacka})

    def _json(self, d, kod=200):
        self._odpoved(kod, json.dumps(d, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def _odpoved(self, kod, data, typ, navic=None):
        if not self._telo_precteno:
            self.close_connection = True  # nepřečtené tělo by se pletlo do dalšího požadavku
        try:
            self.send_response(kod)
            self.send_header("Content-Type", typ)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            if self.close_connection:
                self.send_header("Connection", "close")
            for k, v in (navic or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)
        except (ConnectionError, TimeoutError):
            self.close_connection = True


def adresy():
    ven = []
    try:
        if sys.platform == "darwin":  # Mac přes jméno počítače svou adresu většinou nevrátí
            text = subprocess.run(["/sbin/ifconfig"], capture_output=True, text=True, timeout=5).stdout
            nalezene = re.findall(r"^\s+inet (\d+\.\d+\.\d+\.\d+)", text, re.M)
        else:
            nalezene = socket.gethostbyname_ex(socket.gethostname())[2]
        for a in nalezene:
            if not a.startswith(("127.", "169.254.")) and a not in ven:
                ven.append(a)
    except (OSError, subprocess.SubprocessError):
        pass
    return ven or ["IP-adresa-pocitace"]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--data", default=str(ZDE / "data"))
    a = p.parse_args()
    if sys.stdout and hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        app = Aplikace(a.data)
    except (slicer.ChybaSliceru, ChybaProfilu, ValueError) as e:
        sys.exit(f"Nejde spustit: {e}")
    Obsluha.app = app
    server = ThreadingHTTPServer(("0.0.0.0", app.n["port"]), Obsluha)
    server.daemon_threads = True
    print("Slicer pro iPad běží. Okno nechte otevřené.\n")
    for ip in adresy():
        kde = "odkudkoli přes Tailscale" if ip.startswith("100.") else "doma na Wi-Fi"
        print(f"  http://{ip}:{app.n['port']}   ({kde})")
    print(f"\n  PIN: {app.n['pin']}\n")
    print("Odesílání tisku:", "POVOLENO" if app.n["tisk_povolen"] else "jen nanečisto (povolíte v Nastavení na iPadu)")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
