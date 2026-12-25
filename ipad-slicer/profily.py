"""Načítání systémových profilů Bambu Studia (tiskárna, kvalita, filament).

Profily na sebe odkazují (inherits, include). Příkazová řádka Bambu Studia
tyto odkazy sama nerozbalí, proto z nich zde skládáme úplný profil.
"""
import json
from pathlib import Path

DRUHY = ("machine", "process", "filament")


class ChybaProfilu(Exception):
    pass


class Profily:
    def __init__(self, slozka_bbl, model="Bambu Lab P2S"):
        self.slozka = Path(slozka_bbl)
        self.model = model
        self._surove = {d: {} for d in DRUHY}
        for druh in DRUHY:
            for cesta in (self.slozka / druh).rglob("*.json"):
                try:
                    data = json.loads(cesta.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if isinstance(data, dict) and data.get("name"):
                    self._surove[druh][data["name"]] = data
        if not self.trysky():
            raise ChybaProfilu(f"Ve složce {self.slozka} nejsou profily pro {model}.")

    def slozeny(self, druh, nazev, _cesta=()):
        """Úplný profil: předek -> vložené šablony -> vlastní hodnoty."""
        if nazev in _cesta:
            raise ChybaProfilu(f"Profil {nazev} odkazuje sám na sebe.")
        zdroj = self._surove[druh].get(nazev)
        if zdroj is None:
            raise ChybaProfilu(f"Profil {nazev!r} neexistuje.")
        cesta = _cesta + (nazev,)
        vysledek = {}
        if zdroj.get("inherits"):
            vysledek.update(self.slozeny(druh, zdroj["inherits"], cesta))
        vlozene = zdroj.get("include") or []
        if isinstance(vlozene, str):
            vlozene = [vlozene]
        for jmeno in vlozene:
            sablona = self.slozeny(druh, jmeno, cesta)
            vysledek.update({k: v for k, v in sablona.items() if k not in _POPISNE})
        vysledek.update(zdroj)
        vysledek.pop("include", None)
        vysledek.pop("vlastni", None)
        if not zdroj.get("vlastni"):
            vysledek.pop("inherits", None)  # u vlastního profilu odkaz na systémový zůstává
        return vysledek

    def _volitelne(self, druh):
        return [n for n, d in self._surove[druh].items() if d.get("instantiation") == "true"]

    def trysky(self):
        """Seznam (průměr, název profilu tiskárny)."""
        nalez = [
            (d["printer_variant"], n)
            for n, d in self._surove["machine"].items()
            if d.get("printer_model") == self.model and d.get("printer_variant")
        ]
        return sorted(nalez)

    def popis_filamentu(self, nazev):
        f = self.slozeny("filament", nazev)
        return {"nazev": nazev, "kod": f.get("filament_id") or "", "typ": (f.get("filament_type") or ["?"])[0]}

    def nabidka(self, tiskarna):
        """Kvality a filamenty, které Bambu pro danou trysku povoluje."""
        ven = {}
        for druh in ("process", "filament"):
            polozky = []
            for nazev in self._volitelne(druh):
                data = self._surove[druh][nazev]
                if data.get("vlastni"):
                    try:
                        data = self.slozeny(druh, nazev)
                    except ChybaProfilu:
                        continue  # předek patří jiné tiskárně nebo starší verzi
                if tiskarna in (data.get("compatible_printers") or []):
                    polozky.append(nazev)
            ven[druh] = sorted(polozky)
        stroj = self.slozeny("machine", tiskarna)
        ven["vychozi_process"] = stroj.get("default_print_profile")
        vych = stroj.get("default_filament_profile") or [None]
        ven["vychozi_filament"] = vych[0]
        return ven


_POPISNE = {"name", "type", "from", "instantiation", "inherits", "include", "setting_id", "filament_id", "description"}


def pridej_vlastni(profily, slozka_uzivatelu):
    """Přidá vlastní profily kvality a filamentu uložené v Bambu Studiu."""
    slozka_uzivatelu = Path(slozka_uzivatelu)
    if not slozka_uzivatelu.is_dir():
        return
    for druh in ("process", "filament"):
        for cesta in slozka_uzivatelu.glob(f"*/{druh}/**/*.json"):
            try:
                data = json.loads(cesta.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or not data.get("name") or data["name"] in profily._surove[druh]:
                continue
            data.update({"type": druh, "from": "User", "instantiation": "true", "vlastni": True})
            profily._surove[druh][data["name"]] = data
