"""Spojení s tiskárnou v místní síti: stav a povely (MQTT), soubory (FTPS), kamera."""
import ftplib
import json
import socket
import ssl
import subprocess
import sys
import threading
import time

import paho.mqtt.client as mqtt

VOLNA = ("IDLE", "FINISH", "FAILED")


class ChybaTiskarny(Exception):
    pass


def _tls():
    # Tiskárna má vlastní certifikát, který běžné autority neznají. Spojení je
    # šifrované, ale protistrana se neověřuje. Proto jen domácí síť nebo VPN.
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


class _FTPS(ftplib.FTP_TLS):
    """FTPS s TLS od prvního bajtu a opakovaným použitím relace (vyžaduje P2S)."""

    def connect(self, host="", port=0, timeout=-999, source_address=None):
        self.host, self.port, self.timeout = host, port, timeout
        surovy = socket.create_connection((host, port), timeout)
        self.af = surovy.family
        self.sock = self.context.wrap_socket(surovy, server_hostname=host)
        self.file = self.sock.makefile("r", encoding=self.encoding)
        self.welcome = self.getresp()
        return self.welcome

    def ntransfercmd(self, cmd, rest=None):
        spojeni, velikost = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            spojeni = self.context.wrap_socket(spojeni, server_hostname=self.host, session=self.sock.session)
        return spojeni, velikost

    def posli(self, jmeno, soubor):
        self.voidcmd("TYPE I")
        spojeni = self.transfercmd(f"STOR {jmeno}")
        try:
            while blok := soubor.read(65536):
                spojeni.sendall(blok)
            spojeni.settimeout(5)
            try:
                spojeni.unwrap()
            except (OSError, ValueError):
                pass  # některé verze firmwaru TLS neukončí; úplnost hlídá kontrola velikosti
        finally:
            spojeni.close()
        return self.voidresp()


def _sluc(cil, zmena):
    """Tiskárna posílá jen změny: slovníky se slučují, seznamy nahrazují celé."""
    for k, v in zmena.items():
        if isinstance(v, dict) and isinstance(cil.get(k), dict):
            _sluc(cil[k], v)
        else:
            cil[k] = v


class Tiskarna:
    def __init__(self, ip, serie, kod, porty=(8883, 990)):
        self.ip, self.serie, self.kod = ip, serie, kod
        self.port_mqtt, self.port_ftp = porty
        self._zamek = threading.Lock()
        self._start = threading.Lock()
        self._data = {}
        self._odpovedi = {}
        self._cislo = int(time.time()) % 1_000_000
        self.pripojeno = False
        self.chyba = "Připojuji se."
        self._naposledy = 0.0
        self._k = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"ipad-slicer-{self._cislo}")
        self._k.username_pw_set("bblp", kod)
        self._k.tls_set_context(_tls())
        self._k.reconnect_delay_set(2, 30)
        self._k.on_connect = self._po_pripojeni
        self._k.on_connect_fail = self._nespojeno
        self._k.on_disconnect = self._po_odpojeni
        self._k.on_message = self._zprava
        self._k.connect_async(ip, self.port_mqtt, 30)
        self._k.loop_start()

    def zavri(self):
        self._k.disconnect()
        self._k.loop_stop()

    # ---- MQTT ----
    def _nespojeno(self, *_):
        self.pripojeno = False
        self.chyba = "Tiskárna na zadané IP adrese neodpovídá."

    def _po_pripojeni(self, klient, _u, _f, kod, _p):
        if kod.is_failure:
            self.chyba = "Tiskárna odmítla přihlášení. Zkontrolujte přístupový kód."
            return
        klient.subscribe(f"device/{self.serie}/report")
        with self._zamek:
            self._data = {}
        self.pripojeno, self.chyba = True, None
        self._posli_zpravu({"pushing": {"command": "pushall"}})

    def _po_odpojeni(self, _k, _u, _f, kod, _p):
        self.pripojeno = False
        if self.chyba is None:
            self.chyba = "Spojení s tiskárnou se přerušilo, zkouším znovu."

    def _zprava(self, _k, _u, zprava):
        try:
            data = json.loads(zprava.payload)
        except ValueError:
            return
        tisk = data.get("print") if isinstance(data, dict) else None
        if not isinstance(tisk, dict):
            return
        with self._zamek:
            self._naposledy = time.time()
            if tisk.get("command", "push_status") == "push_status":
                _sluc(self._data, tisk)
            elif tisk.get("result") is not None:
                self._odpovedi[str(tisk.get("sequence_id"))] = tisk

    def _posli_zpravu(self, obsah):
        with self._zamek:
            self._cislo += 1
            cislo = str(self._cislo)
        for cast in obsah.values():
            cast["sequence_id"] = cislo
        info = self._k.publish(f"device/{self.serie}/request", json.dumps(obsah), qos=0)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            raise ChybaTiskarny("Povel se nepodařilo odeslat, tiskárna není připojená.")
        return cislo

    def _cekej_na_odpoved(self, cislo, sekund, hotovo=lambda: False):
        konec = time.time() + sekund
        while time.time() < konec:
            with self._zamek:
                odpoved = self._odpovedi.pop(cislo, None)
            if odpoved:
                if str(odpoved.get("result", "")).lower() in ("fail", "failed"):
                    raise ChybaTiskarny(
                        f"Tiskárna povel odmítla: {odpoved.get('reason') or 'bez udání důvodu'}. "
                        "Nejčastější příčina je vypnutý Developer Mode."
                    )
                if hotovo is None:
                    return True
            if hotovo and hotovo():
                return True
            time.sleep(0.2)
        return False

    # ---- stav ----
    def stav(self):
        with self._zamek:
            d = json.loads(json.dumps(self._data))
            vek = time.time() - self._naposledy if self._naposledy else None
        zname = self.pripojeno and "gcode_state" in d
        return {
            "pripojeno": self.pripojeno,
            "chyba": self.chyba or (None if zname else "Čekám na první hlášení tiskárny. Sedí sériové číslo?"),
            "stav": d.get("gcode_state") if zname else None,
            "volna": zname and d.get("gcode_state") in VOLNA,
            "procent": d.get("mc_percent"),
            "zbyva_min": d.get("mc_remaining_time"),
            "vrstva": d.get("layer_num"),
            "vrstev": d.get("total_layer_num"),
            "uloha": d.get("subtask_name"),
            "tryska_c": d.get("nozzle_temper"),
            "podlozka_c": d.get("bed_temper"),
            "tryska_mm": str(d["nozzle_diameter"]) if d.get("nozzle_diameter") else None,
            "chyba_tisku": d.get("print_error") or None,
            "stari_s": round(vek) if vek is not None else None,
            "civky": _civky(d),
        }

    # ---- povely ----
    def povel(self, prikaz):
        if prikaz not in ("pause", "resume", "stop"):
            raise ChybaTiskarny("Neznámý povel.")
        if not self.pripojeno:
            raise ChybaTiskarny(self.chyba or "Tiskárna není připojená.")
        cislo = self._posli_zpravu({"print": {"command": prikaz, "param": ""}})
        return self._cekej_na_odpoved(cislo, 6, None)

    def zkontroluj(self, tryska, materialy, civky, i_pres_to=False):
        """Důvody, proč teď netisknout. Bez splnění se povel k tisku neodešle."""
        s = self.stav()
        if not s["pripojeno"] or s["stav"] is None:
            raise ChybaTiskarny(s["chyba"] or "Stav tiskárny neznám.")
        if not s["volna"]:
            raise ChybaTiskarny(f"Tiskárna není volná (stav {s['stav']}).")
        if s["tryska_mm"] and float(s["tryska_mm"]) != float(tryska):
            raise ChybaTiskarny(f"V tiskárně je tryska {s['tryska_mm']} mm, ale slicováno je pro {tryska} mm.")
        for material, civka in zip(materialy, civky, strict=True):
            nalez = next((c for c in s["civky"] if c["id"] == civka), None)
            if nalez is None:
                raise ChybaTiskarny("Vybraná cívka v tiskárně není. Obnovte stav a vyberte ji znovu.")
            if not i_pres_to and nalez["typ"] != material:
                raise ChybaTiskarny(
                    f"MATERIAL: v cívce {nalez['nazev']} je {nalez['typ'] or 'neznámý materiál'}, slicováno je pro {material}."
                )

    def nahraj(self, soubor, jmeno):
        ctx = _tls()
        ctx.maximum_version = ssl.TLSVersion.TLSv1_2
        velikost = soubor.stat().st_size
        ftp = _FTPS(context=ctx)
        try:
            ftp.connect(self.ip, self.port_ftp, 30)
            ftp.login("bblp", self.kod)
            ftp.prot_p()
            with open(soubor, "rb") as f:
                ftp.posli(jmeno, f)
            skutecna = ftp.size(jmeno)
            if skutecna != velikost:
                raise ChybaTiskarny(f"Soubor na tiskárně má {skutecna} B místo {velikost} B. Tisk nespouštím.")
        except (OSError, EOFError, ftplib.Error) as e:
            raise ChybaTiskarny(f"Nahrání se nepovedlo ({e}). Je v tiskárně USB disk nebo karta?")
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()

    def tiskni(self, soubor, jmeno, prikaz, kontrola):
        if not self._start.acquire(blocking=False):
            raise ChybaTiskarny("Jiný tisk se právě odesílá.")
        try:
            kontrola()
            self.nahraj(soubor, jmeno)
            time.sleep(2)
            kontrola()  # během nahrávání mohl někdo spustit jiný tisk
            cislo = self._posli_zpravu({"print": dict(prikaz)})
            if not self._cekej_na_odpoved(cislo, 45, lambda: self.stav()["stav"] in ("PREPARE", "RUNNING", "SLICING")):
                raise ChybaTiskarny(
                    "Povel odešel, ale tiskárna do 45 s nepotvrdila start. "
                    "Neposílejte ho znovu, dokud se nepodíváte na displej nebo kameru."
                )
        finally:
            self._start.release()

    def snimek(self):
        try:
            import imageio_ffmpeg
            ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            raise ChybaTiskarny("Chybí balíček imageio-ffmpeg, spusťte znovu start.bat.")
        adresa = f"rtsps://bblp:{self.kod}@{self.ip}:322/streaming/live/1"
        okno = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
        try:
            v = subprocess.run(
                [ffmpeg, "-loglevel", "error", "-rtsp_transport", "tcp", "-i", adresa,
                 "-frames:v", "1", "-f", "image2", "-c:v", "mjpeg", "pipe:1"],
                capture_output=True, timeout=25, stdin=subprocess.DEVNULL, **okno)
        except subprocess.TimeoutExpired:
            raise ChybaTiskarny("Kamera do 25 s neodpověděla.")
        if not v.stdout.startswith(b"\xff\xd8"):
            raise ChybaTiskarny("Kamera neposlala obraz. Zkontrolujte, že má tiskárna povolený LAN živý obraz.")
        return v.stdout


def _civky(d):
    ven = []
    for ams in (d.get("ams") or {}).get("ams") or []:
        try:
            a = int(ams["id"])
        except (KeyError, TypeError, ValueError):
            continue
        for t in ams.get("tray") or []:
            if not t.get("tray_type"):
                continue
            s = int(t.get("id", 0))
            jmeno = f"AMS {a + 1}, pozice {s + 1}" if a < 100 else f"AMS HT {a - 127}"
            ven.append({"id": f"{a}/{s}", "nazev": jmeno, "typ": t["tray_type"], "kod": t.get("tray_info_idx") or "",
                        "barva": "#" + str(t.get("tray_color", ""))[:6]})
    vnejsi = d.get("vt_tray") or {}
    if not vnejsi and d.get("vir_slot"):
        vnejsi = d["vir_slot"][0]
    ven.append({"id": "ext", "nazev": "Vnější cívka", "typ": vnejsi.get("tray_type") or "",
                "kod": vnejsi.get("tray_info_idx") or "",
                "barva": "#" + str(vnejsi.get("tray_color") or "808080")[:6]})
    return ven


def prikaz_k_tisku(jmeno, md5, civky, volby, vzor_url):
    """civky[i] je cívka pro filament i + 1 v projektu."""
    ams, stare, nove = civky != ["ext"], [], []
    for civka in civky:
        if civka == "ext":
            stare.append(-1)
            nove.append({"ams_id": 255, "slot_id": 0})
        else:
            a, s = (int(x) for x in civka.split("/"))
            stare.append(a * 4 + s if a < 100 else a)
            nove.append({"ams_id": a, "slot_id": s})
    return {
        "command": "project_file",
        "param": "Metadata/plate_1.gcode",
        "url": vzor_url.replace("{soubor}", jmeno),
        "file": jmeno,
        "md5": md5,
        "subtask_name": jmeno.removesuffix(".gcode.3mf"),
        "project_id": "0", "profile_id": "0", "task_id": "0", "subtask_id": "0",
        "bed_type": "auto",
        # firmwary používají oba pravopisy
        "bed_leveling": bool(volby.get("vyrovnani", True)),
        "bed_levelling": bool(volby.get("vyrovnani", True)),
        "flow_cali": bool(volby.get("prutok", True)),
        "vibration_cali": True,
        "layer_inspect": False,
        "timelapse": bool(volby.get("casosber", False)),
        "use_ams": ams,
        "ams_mapping": stare,
        "ams_mapping2": nove,
    }
