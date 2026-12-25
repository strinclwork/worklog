"""Spouštění Bambu Studia z příkazové řádky a příprava náhledu vrstev."""
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import zipfile
from array import array
from pathlib import Path

LIMIT_SEKUND = 30 * 60
MAX_USEKU = 3_000_000

PODLOZKY = ["Textured PEI Plate", "High Temp Plate", "Engineering Plate", "Supertack Plate"]

TYPY = [
    "Outer wall", "Inner wall", "Overhang wall", "Top surface", "Bottom surface",
    "Internal solid infill", "Sparse infill", "Bridge", "Support", "Support interface",
    "Brim", "Skirt", "Prime tower", "Gap infill", "Ironing",
]
_CISLO_TYPU = {t: i for i, t in enumerate(TYPY)}
OSTATNI = len(TYPY)


class ChybaSliceru(Exception):
    pass


def najdi_studio(rucne=""):
    """Vrátí (program, složka resources). Ručně zadaná cesta má přednost."""
    kandidati = [rucne] if rucne else []
    for prom in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)", "LOCALAPPDATA"):
        zaklad = os.environ.get(prom)
        if zaklad:
            kandidati.append(os.path.join(zaklad, "Bambu Studio", "bambu-studio.exe"))
            kandidati.append(os.path.join(zaklad, "Programs", "Bambu Studio", "bambu-studio.exe"))
    for k in kandidati:
        program = Path(k).resolve()
        if program.is_file():
            for zdroje in (program.parent / "resources", program.parent.parent / "resources"):
                if (zdroje / "profiles" / "BBL").is_dir():
                    return program, zdroje
    raise ChybaSliceru(
        "Nenašel jsem Bambu Studio. Nainstalujte ho, nebo do data/nastaveni.json "
        "doplňte do položky studio celou cestu k bambu-studio.exe."
    )


def uprav_proces(profil, volby):
    """Promítne volby z iPadu do profilu kvality. Prázdná volba = beze změny."""
    zmeny = {}
    if volby.get("vypln") is not None:
        zmeny["sparse_infill_density"] = f"{_cele(volby['vypln'], 0, 100, 'Výplň')}%"
    if volby.get("steny") is not None:
        zmeny["wall_loops"] = str(_cele(volby["steny"], 1, 20, "Počet stěn"))
    podpery = volby.get("podpery")
    if podpery:
        if podpery not in ("ne", "tree(auto)", "normal(auto)"):
            raise ChybaSliceru("Neznámý typ podpěr.")
        zmeny["enable_support"] = "0" if podpery == "ne" else "1"
        if podpery != "ne":
            zmeny["support_type"] = podpery
    lem = volby.get("lem")
    if lem:
        if lem not in ("auto_brim", "outer_only", "no_brim"):
            raise ChybaSliceru("Neznámý typ lemu.")
        zmeny["brim_type"] = lem
    if zmeny:
        puvodni = profil["name"]
        profil = dict(profil, **zmeny)
        if profil.get("from") == "system":
            profil["inherits"] = puvodni
        profil["from"] = "User"
        profil["name"] = f"{puvodni} (iPad)"
    return profil


def _cele(hodnota, od, do, nazev):
    try:
        cislo = int(hodnota)
    except (TypeError, ValueError):
        raise ChybaSliceru(f"{nazev}: zadejte celé číslo.")
    if not od <= cislo <= do:
        raise ChybaSliceru(f"{nazev}: povolený rozsah je {od} až {do}.")
    return cislo


def slicuj(program, slozka, nazev, stroj, proces, filament, podlozka, model_id, pri_startu=None):
    """Naslicuje slozka/<nazev>.stl a vrátí souhrn. Zapisuje jen do dané složky."""
    slozka = Path(slozka).resolve()
    for jmeno, data in (("stroj", stroj), ("proces", proces), ("filament", filament)):
        (slozka / f"{jmeno}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    vystup = slozka / "vystup"
    shutil.rmtree(vystup, ignore_errors=True)
    vystup.mkdir()
    prikaz = [
        str(program),
        "--load-settings", f"{slozka / 'stroj.json'};{slozka / 'proces.json'}",
        "--load-filaments", str(slozka / "filament.json"),
        "--curr-bed-type", podlozka,
        "--orient", "0", "--arrange", "0", "--ensure-on-bed",
        "--slice", "0", "--debug", "2",
        "--outputdir", str(vystup),
        "--export-3mf", f"{nazev}.gcode.3mf",
        str(slozka / f"{nazev}.stl"),
    ]
    okno = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
    with open(slozka / "log.txt", "wb") as log:
        proc = subprocess.Popen(prikaz, cwd=slozka, stdout=log, stderr=log, stdin=subprocess.DEVNULL, **okno)
        if pri_startu:
            pri_startu(proc)
        try:
            kod = proc.wait(LIMIT_SEKUND)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise ChybaSliceru("Slicování trvalo déle než 30 minut, zastavil jsem ho.")
    zprava = {}
    try:
        zprava = json.loads((vystup / "result.json").read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        pass
    soubor = vystup / f"{nazev}.gcode.3mf"
    gcode = vystup / "plate_1.gcode"
    if kod != 0 or zprava.get("return_code", 0) != 0 or not soubor.is_file() or not gcode.is_file():
        text = zprava.get("error_string") or f"Bambu Studio skončilo s kódem {kod}."
        raise ChybaSliceru(f"{text} Podrobnosti jsou v {slozka / 'log.txt'}.")
    _dopln_model(soubor, model_id)
    return {"soubor": soubor, "gcode": gcode, "souhrn": souhrn(gcode)}


def _dopln_model(soubor, model_id):
    """Příkazová řádka nechá označení tiskárny prázdné; doplní ho z profilu Bambu."""
    prazdne = b'key="printer_model_id" value=""'
    cil = "Metadata/slice_info.config"
    with zipfile.ZipFile(soubor) as z:
        if not model_id or prazdne not in z.read(cil):
            return
        docasny = soubor.with_suffix(".tmp")
        with zipfile.ZipFile(docasny, "w", zipfile.ZIP_DEFLATED) as novy:
            for polozka in z.infolist():
                data = z.read(polozka)
                if polozka.filename == cil:
                    data = data.replace(prazdne, f'key="printer_model_id" value="{model_id}"'.encode())
                novy.writestr(polozka, data)
    os.replace(docasny, soubor)


def souhrn(gcode):
    with open(gcode, encoding="utf-8", errors="replace") as f:
        hlava = f.read(4000)

    def najdi(vzor):
        m = re.search(vzor, hlava)
        return m.group(1).strip() if m else None

    return {
        "cas": najdi(r"total estimated time: ([^\n;]+)"),
        "gramy": _soucet(najdi(r"total filament weight \[g\] : ([^\n]+)")),
        "metry": round(_soucet(najdi(r"total filament length \[mm\] : ([^\n]+)")) / 1000, 2),
        "vrstev": int(najdi(r"total layer number: (\d+)") or 0),
    }


def _soucet(text):
    return round(sum(float(x) for x in re.findall(r"[\d.]+", text or "")), 2)


def nahled(gcode):
    """Převede G-code na úsečky. Vrchol = 4x uint16: x, y, z (v 1/200 mm) a typ dráhy."""
    body = array("H")
    zacatky, vysky = [], []
    x = y = 0.0
    zi = 0
    typ = None
    platny = False
    orezano = False

    def usek(x0, y0, x1, y1):
        body.extend((
            _u(x0), _u(y0), zi, typ,
            _u(x1), _u(y1), zi, typ,
        ))

    with open(gcode, encoding="utf-8", errors="replace") as f:
        for radek in f:
            if radek.startswith("; "):
                if radek.startswith("; FEATURE: "):
                    jmeno = radek[11:].strip()
                    typ = None if jmeno == "Custom" else _CISLO_TYPU.get(jmeno, OSTATNI)
                elif radek.startswith("; Z_HEIGHT: "):
                    if len(body) // 8 >= MAX_USEKU:
                        orezano = True
                        break
                    z = float(radek[12:])
                    zi = _u(z)
                    zacatky.append(len(body) // 4)
                    vysky.append(z)
                    platny = True
                continue
            if radek[:3] not in ("G1 ", "G2 ", "G3 ", "G0 "):
                continue
            nx, ny, e, i, j = x, y, 0.0, 0.0, 0.0
            pohyb = False
            for cast in radek.split(";", 1)[0].split()[1:]:
                p = cast[0]
                if p not in "XYEIJ":
                    continue
                try:
                    h = float(cast[1:])
                except ValueError:
                    continue
                if p == "X":
                    nx, pohyb = h, True
                elif p == "Y":
                    ny, pohyb = h, True
                elif p == "E":
                    e = h
                elif p == "I":
                    i = h
                else:
                    j = h
            if platny and typ is not None and e > 0 and pohyb:
                if radek[1] in "23":
                    _oblouk(usek, x, y, nx, ny, i, j, radek[1] == "2")
                else:
                    usek(x, y, nx, ny)
            x, y = nx, ny
    if sys.byteorder == "big":
        body.byteswap()
    hlava = json.dumps(
        {"typy": TYPY + ["Ostatní"], "zacatky": zacatky, "vysky": vysky, "vrcholu": len(body) // 4, "orezano": orezano}
    ).encode()
    hlava += b" " * (-(len(hlava) + 4) % 4)
    return struct.pack("<I", len(hlava)) + hlava + body.tobytes()


def _u(mm):
    return max(0, min(65535, round(mm * 200)))


def _oblouk(usek, x0, y0, x1, y1, i, j, po_smeru):
    cx, cy = x0 + i, y0 + j
    r = math.hypot(i, j)
    a0 = math.atan2(y0 - cy, x0 - cx)
    a1 = math.atan2(y1 - cy, x1 - cx)
    uhel = a1 - a0
    if po_smeru and uhel >= -1e-9:
        uhel -= 2 * math.pi
    elif not po_smeru and uhel <= 1e-9:
        uhel += 2 * math.pi
    kroku = max(1, min(90, math.ceil(abs(uhel) * r / 0.6)))
    px, py = x0, y0
    for k in range(1, kroku + 1):
        if k == kroku:
            qx, qy = x1, y1
        else:
            a = a0 + uhel * k / kroku
            qx, qy = cx + r * math.cos(a), cy + r * math.sin(a)
        usek(px, py, qx, qy)
        px, py = qx, qy
