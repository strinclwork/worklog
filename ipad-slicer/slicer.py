"""Spouštění Bambu Studia z příkazové řádky a příprava náhledu vrstev."""
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from array import array
from pathlib import Path

LIMIT_SEKUND = 30 * 60
MAX_USEKU = 3_000_000
MAX_FILAMENTU = 16
_NS = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"

PODLOZKY = ["Textured PEI Plate", "High Temp Plate", "Engineering Plate", "Supertack Plate"]

TYPY = [
    "Outer wall", "Inner wall", "Overhang wall", "Top surface", "Bottom surface",
    "Internal solid infill", "Sparse infill", "Bridge", "Support", "Support interface",
    "Brim", "Skirt", "Prime tower", "Gap infill", "Ironing", "Floating vertical shell",
]
_CISLO_TYPU = {t: i for i, t in enumerate(TYPY)}
OSTATNI = len(TYPY)
_VYMENA = re.compile(r"\s*T(\d+)\b")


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
    if sys.platform == "darwin":
        for slozka in ("/Applications", os.path.expanduser("~/Applications")):
            kandidati.append(os.path.join(slozka, "BambuStudio.app"))
    for k in kandidati:
        if k.rstrip("/").endswith(".app"):
            k = os.path.join(k, "Contents", "MacOS", "BambuStudio")
        program = Path(k).resolve()
        if program.is_file():
            for zdroje in (program.parent / "resources", program.parent.parent / "resources",
                           program.parent.parent / "Resources"):
                if (zdroje / "profiles" / "BBL").is_dir():
                    return program, zdroje
    raise ChybaSliceru(
        "Nenašel jsem Bambu Studio. Nainstalujte ho, nebo do data/nastaveni.json "
        "doplňte do položky studio celou cestu k bambu-studio.exe (na Macu k BambuStudio.app)."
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


def slicuj(program, slozka, nazev, stroj, proces, filamenty, dily, podlozka, model_id, vez=None, hlidac=None):
    """Naslicuje díly a vrátí souhrn. Zapisuje jen do dané složky.

    filamenty: [{"profil": úplný profil, "barva": "#RRGGBB"}]
    dily: [{"stl": bajty, "objekt": číslo od 1, "filament": číslo od 1, "malba": [text pro každý trojúhelník] nebo None}]
    Díly se stejným číslem objektu tvoří jeden model. Souřadnice jsou v mm na podložce.
    """
    slozka = Path(slozka).resolve()
    if len(filamenty) > 1 and vez:
        proces = dict(proces, enable_prime_tower="1", wipe_tower_x=[f"{vez[0]:.2f}"], wipe_tower_y=[f"{vez[1]:.2f}"])
    _zapis(slozka / "stroj.json", stroj)
    _zapis(slozka / "proces.json", proces)
    for i, f in enumerate(filamenty):
        _zapis(slozka / f"filament{i}.json", f["profil"])
    objekty = []
    for i, d in enumerate(dily):
        cesta = slozka / f"d{i:04}.stl"
        cesta.write_bytes(d["stl"])
        objekty.append({
            "path": str(cesta), "count": 1, "filaments": [d["filament"]], "assemble_index": [d["objekt"]],
            "pos_x": [0.0], "pos_y": [0.0], "pos_z": [0.0],
        })
    _zapis(slozka / "sestava.json", {"plates": [{"plate_name": nazev, "need_arrange": False, "objects": objekty}]})
    vystup = slozka / "vystup"
    shutil.rmtree(vystup, ignore_errors=True)
    vystup.mkdir()
    nacti = [
        "--load-settings", f"{slozka / 'stroj.json'};{slozka / 'proces.json'}",
        "--load-filaments", ";".join(str(slozka / f"filament{i}.json") for i in range(len(filamenty))),
        "--filament-colour", ";".join(f["barva"] for f in filamenty),
        "--curr-bed-type", podlozka,
        "--orient", "0", "--arrange", "0", "--ensure-on-bed",
        "--load-assemble-list", str(slozka / "sestava.json"),
    ]
    vysledek = ["--export-3mf", f"{nazev}.gcode.3mf"]
    if any(d.get("malba") for d in dily):
        # Seznam dílů malované barvy nepřenese. Nejdřív se proto uloží projekt,
        # malba se do něj doplní a teprve pak se slicuje.
        _spust(program, slozka, [*nacti, "--export-3mf", "projekt.3mf"], vystup / "projekt.3mf", hlidac)
        projekt = slozka / "projekt.3mf"
        _dopln_malbu(vystup / "projekt.3mf", projekt, dily)
        (vystup / "projekt.3mf").unlink()
        prikaz = ["--slice", "1", *vysledek, str(projekt)]
    else:
        prikaz = [*nacti, "--slice", "0", *vysledek]
    soubor = vystup / f"{nazev}.gcode.3mf"
    zprava = _spust(program, slozka, prikaz, soubor, hlidac)
    gcode = vystup / "plate_1.gcode"
    if not gcode.is_file():
        raise ChybaSliceru(f"Bambu Studio nevytvořilo G-code. Podrobnosti jsou v {slozka / 'log.txt'}.")
    _dopln_model(soubor, model_id)
    for d in slozka.glob("d*.stl"):
        d.unlink()
    return {"soubor": soubor, "gcode": gcode, "souhrn": souhrn(gcode, zprava)}


def _zapis(cesta, data):
    cesta.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _spust(program, slozka, volby, ocekavany, hlidac=None):
    """Spustí Bambu Studio, počká a vrátí jeho result.json. hlidac(proces) smí běh zrušit výjimkou."""
    vystup = slozka / "vystup"
    prikaz = [str(program), "--debug", "2", "--outputdir", str(vystup), *volby]
    okno = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
    if hlidac:
        hlidac(None)
    with open(slozka / "log.txt", "ab") as log:
        proc = subprocess.Popen(prikaz, cwd=slozka, stdout=log, stderr=log, stdin=subprocess.DEVNULL, **okno)
        try:
            if hlidac:
                hlidac(proc)
            kod = proc.wait(LIMIT_SEKUND)
        except subprocess.TimeoutExpired:
            raise ChybaSliceru("Slicování trvalo déle než 30 minut, zastavil jsem ho.")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    zprava = {}
    try:
        zprava = json.loads((vystup / "result.json").read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        pass
    if kod != 0 or zprava.get("return_code", 0) != 0 or not ocekavany.is_file():
        text = zprava.get("error_string") or f"Bambu Studio skončilo s kódem {kod}."
        if zprava.get("return_code") == -101:
            raise ChybaSliceru("Čisticí věž je moc blízko modelu, nebo se modely dotýkají. Posuň je dál od sebe.")
        raise ChybaSliceru(f"{text} Podrobnosti jsou v {slozka / 'log.txt'}.")
    return zprava


_TROJUHELNIK = re.compile(r'<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/>')
_VRCHOL = re.compile(r'<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/>')


def _dopln_malbu(vstup, cil, dily):
    """Doplní do projektu 3MF malované barvy. Trojúhelníky se párují pořadím a tvar se kontroluje."""
    with zipfile.ZipFile(vstup) as z, zipfile.ZipFile(cil, "w", zipfile.ZIP_DEFLATED) as novy:
        nastaveni = ET.fromstring(z.read("Metadata/model_settings.config"))
        koren = ET.fromstring(z.read("3D/3dmodel.model"))
        kde = {}  # (objekt, díl) -> soubor uvnitř 3MF
        for o in koren.iter(_NS + "object"):
            for c in o.iter(_NS + "component"):
                cesta = next((v for k, v in c.attrib.items() if k.endswith("}path")), "/3D/3dmodel.model")
                kde[o.get("id"), c.get("objectid")] = cesta.lstrip("/")
        upravy = {}
        for o in nastaveni.iter("object"):
            for p in o.iter("part"):
                zdroj = next((m.get("value") for m in p.iter("metadata") if m.get("key") == "source_file"), "")
                m = re.fullmatch(r"d(\d+)\.stl", zdroj.replace("\\", "/").rsplit("/", 1)[-1])
                if m and dily[int(m[1])].get("malba"):
                    upravy.setdefault(kde.get((o.get("id"), p.get("id"))), {})[p.get("id")] = dily[int(m[1])]
        if sum(len(u) for u in upravy.values()) != sum(1 for d in dily if d.get("malba")):
            raise ChybaSliceru("Malované barvy se nepodařilo přiřadit k dílům.")
        for polozka in z.infolist():
            data = z.read(polozka)
            if polozka.filename in upravy:
                text = data.decode("utf-8")
                for pid, dil in upravy[polozka.filename].items():
                    m = re.search(rf'<object id="{re.escape(pid)}"[^>]*>.*?</object>', text, re.S)
                    if not m:
                        raise ChybaSliceru("Malované barvy se nepodařilo přiřadit k dílům.")
                    text = text[: m.start()] + _obarvi(m[0], dil) + text[m.end():]
                data = text.encode("utf-8")
            novy.writestr(polozka, data)


def _obarvi(xml, dil):
    malba, stl = dil["malba"], dil["stl"]
    vrcholy = [tuple(map(float, v)) for v in _VRCHOL.findall(xml)]
    pocet = len(_TROJUHELNIK.findall(xml))
    if pocet != len(malba):
        raise ChybaSliceru("Bambu Studio model opravilo a malované barvy by neseděly. Oprav model v Bambu Studiu.")
    poradi = iter(range(pocet))
    krok = max(1, pocet // 2000)

    def nahrad(m):
        i = next(poradi)
        if i % krok == 0:
            a, b, c = (vrcholy[int(x)] for x in m.groups())
            s = struct.unpack_from("<9f", stl, 84 + 50 * i + 12)
            for k in range(3):
                if abs((b[k] - a[k]) - (s[3 + k] - s[k])) > 0.01 or abs((c[k] - a[k]) - (s[6 + k] - s[k])) > 0.01:
                    raise ChybaSliceru("Malované barvy nesedí na tvar modelu, slicování jsem zastavil.")
        return m[0][:-2] + f' paint_color="{malba[i]}"/>' if malba[i] else m[0]

    return _TROJUHELNIK.sub(nahrad, xml)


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


def souhrn(gcode, zprava=None):
    with open(gcode, encoding="utf-8", errors="replace") as f:
        hlava = f.read(4000)

    def najdi(vzor):
        m = re.search(vzor, hlava)
        return m.group(1).strip() if m else None

    deska = ((zprava or {}).get("sliced_plates") or [{}])[0]
    filamenty = {
        int(f["id"]): {"celkem": round(f.get("total_used_g", 0), 2), "model": round(f.get("main_used_g", 0), 2)}
        for f in deska.get("filaments") or []
    }
    return {
        "vymen": deska.get("filament_change_times", 0),
        "filamenty": filamenty,
        "cas": najdi(r"total estimated time: ([^\n;]+)"),
        "gramy": _soucet(najdi(r"total filament weight \[g\] : ([^\n]+)")),
        "metry": round(_soucet(najdi(r"total filament length \[mm\] : ([^\n]+)")) / 1000, 2),
        "vrstev": int(najdi(r"total layer number: (\d+)") or 0),
    }


def _soucet(text):
    return round(sum(float(x) for x in re.findall(r"[\d.]+", text or "")), 2)


def nahled(gcode):
    """Převede G-code na úsečky. Vrchol = 4x uint16: x, y, z (v 1/200 mm) a typ dráhy + 32 * filament."""
    body = array("H")
    zacatky, vysky = [], []
    x = y = 0.0
    zi = 0
    typ = None
    filament = 0
    platny = False
    orezano = False

    def usek(x0, y0, x1, y1):
        body.extend((
            _u(x0), _u(y0), zi, typ + 32 * filament,
            _u(x1), _u(y1), zi, typ + 32 * filament,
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
            if m := _VYMENA.match(radek):
                if int(m[1]) < MAX_FILAMENTU:
                    filament = int(m[1])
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
