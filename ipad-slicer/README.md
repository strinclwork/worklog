# Slicer P2S pro iPad

Slicer pro Bambu Lab P2S, který se ovládá z prohlížeče iPadu. Výpočet dělá Bambu Studio na počítači s Windows nebo na Macu.

    iPad (Safari)  ->  počítač: server.py + Bambu Studio  ->  P2S

Počítač musí být zapnutý a nesmí usnout.

## Instalace na Windows

1. Nainstaluj [Bambu Studio](https://bambulab.com/en/download/studio) a [Python](https://www.python.org/downloads/) 3.10 nebo novější.
2. Zkopíruj složku `ipad-slicer` na disk, třeba do `C:\ipad-slicer`.
3. Spusť `start.bat`. Poprvé si stáhne dva balíčky.
4. Když se zeptá Windows Firewall, povol přístup v **privátních** sítích.
5. V okně se ukáže adresa a PIN. Okno nech otevřené.

## Instalace na Macu

Stačí i starší Mac s Intelem. Bambu Lab uvádí macOS 11.7 nebo novější.

1. Nainstaluj [Bambu Studio](https://bambulab.com/en/download/studio) do složky Aplikace a jednou ho otevři, ať ho macOS povolí.
2. Nainstaluj [Python](https://www.python.org/downloads/macos/) 3.10 nebo novější.
3. Složku `ipad-slicer` dej do své domovské složky, ne do Stažených souborů.
4. Klepni na `start.command` pravým tlačítkem a dej **Otevřít**. Příště už stačí poklepat.
5. Když se macOS zeptá na příchozí připojení pro Python, dej **Povolit**.
6. Nech Mac v nabíječce s otevřeným víkem. Se zavřeným víkem usne.

## iPad

1. Potřebuješ iPadOS 16.4 nebo novější.
2. Otevři v Safari adresu z okna, třeba `http://192.168.1.20:8765`, a zadej PIN.
3. Sdílet > Přidat na plochu. Appka se pak otevírá na celou obrazovku.

Teď už jde slicovat a prohlížet vrstvy. Na tiskárně se nic nemění.

## Připojení tiskárny

**Než začneš:** tisk z téhle appky potřebuje LAN Only a Developer Mode. Tím přestane fungovat Bambu Handy a cloud. Jde to kdykoli vrátit.

1. Na displeji P2S zapni v nastavení sítě **LAN Only** a potom **Developer Mode**.
2. V tiskárně musí být USB disk nebo karta.
3. V appce otevři **Nastavení** a vyplň IP adresu, sériové číslo a přístupový kód z displeje.
4. Slicuj malý díl a dej **Vytisknout**. Zatím se jen ukáže povel, nic se neodešle.
5. Až budeš u tiskárny, zapni v Nastavení **Povolit skutečné odesílání tisku** a první díl spusť pod dohledem.

Appka tisk nespustí, když tiskárna není volná, má jinou trysku, cívka má jiný materiál, soubor nedorazil celý nebo jsi nepotvrdil prázdnou podložku.

## Na dálku

1. Nainstaluj [Tailscale](https://tailscale.com/download) na počítač i iPad a přihlas se stejným účtem.
2. V Safari otevři `http://100.x.x.x:8765` (adresu počítače ukáže Tailscale).

Na routeru nic neotvírej. Appka nesmí být dostupná z internetu.

## STEP

Soubory `.step` a `.stp` se převádějí přímo v iPadu. Sestava zůstane rozdělená na díly, takže každý může mít jiný filament. Barvy se načtou, jen když v souboru jsou.

## Vícebarevný tisk

1. **Načíst z AMS** doplní do seznamu materiály a barvy z tiskárny. Bez tiskárny přidej filament ručně.
2. Klepni na model a dole vyber číslo filamentu. U modelu z více dílů zapni **Jen vybraný díl** a klepni na díl. **Rozdělit** udělá z dílů samostatné modely.
3. Průhledný kvádr je čisticí věž. Když překáží, posuň ji prstem. Její velikost je odhad, přesnou ukáže náhled vrstev.
4. Slicuj a podívej se na řádek **Z toho odpad a věž**. U malých dílů může být odpad větší než samotný díl. Tisk víc kusů najednou ho rozpočítá.
5. Před tiskem zkontroluj, která cívka patří ke kterému filamentu. Appka navrhne stejný materiál a nejbližší barvu.

Z 3MF se načtou i barvy dílů a malované barvy. Malování přímo v appce není. Z vnější cívky jde tisknout jen jedna barva.

## Co neumí

- Malování barev, podpěr a švů. Podpěry a švy namalované v 3MF se ignorují.
- Nastavení kvality z 3MF a různou výšku vrstev. Platí to, co je vybrané v appce.
- Barvy z OBJ.

## Když něco nejde

| Projev | Řešení |
|---|---|
| Nenašel jsem Bambu Studio | Do `data/nastaveni.json` doplň `"studio": "C:\\cesta\\bambu-studio.exe"`, na Macu `"studio": "/cesta/BambuStudio.app"` |
| iPad se nepřipojí | Stejná Wi-Fi, firewall, počítač neusnul |
| Mac píše, že `start.command` nejde spustit | V Terminálu: `chmod +x ~/ipad-slicer/start.command` |
| Tiskárna povel odmítla | Zapnout Developer Mode |
| Povel odešel, tiskárna nezačala | Zkontroluj displej. V `data/nastaveni.json` jde změnit `url_tisku`, například na `file:///sdcard/{soubor}` nebo `file:///media/usb0/{soubor}` |
| Čisticí věž je moc blízko | Posuň věž nebo model, případně dej Rozmístit |
| Čekám na první hlášení | Překlep v sériovém čísle |

Přístupový kód a PIN jsou uložené v `data/nastaveni.json` jako čitelný text. Soubor nikomu neposílej.

3D zobrazení: three.js, licence MIT (`web/three-LICENSE.txt`). Čtení STEP: occt-import-js a Open CASCADE, licence LGPL-2.1 (`web/occt/`).
