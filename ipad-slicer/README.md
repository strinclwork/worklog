# Slicer P2S pro iPad

Slicer pro Bambu Lab P2S, který se ovládá z prohlížeče iPadu. Výpočet dělá Bambu Studio na počítači s Windows.

    iPad (Safari)  ->  počítač: server.py + Bambu Studio  ->  P2S

Počítač musí být zapnutý a nesmí usnout.

## Instalace na počítači

1. Nainstaluj [Bambu Studio](https://bambulab.com/en/download/studio) a [Python](https://www.python.org/downloads/) 3.10 nebo novější.
2. Zkopíruj složku `ipad-slicer` na disk, třeba do `C:\ipad-slicer`.
3. Spusť `start.bat`. Poprvé si stáhne dva balíčky.
4. Když se zeptá Windows Firewall, povol přístup v **privátních** sítích.
5. V okně se ukáže adresa a PIN. Okno nech otevřené.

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

## Co neumí

- Vícebarevný tisk. Z 3MF se bere jen tvar, barvy a nastavení ne.
- STEP. Převeď ho na STL nebo 3MF.
- Malování podpěr, švů a výšku vrstev po částech.

## Když něco nejde

| Projev | Řešení |
|---|---|
| Nenašel jsem Bambu Studio | Do `data/nastaveni.json` doplň `"studio": "C:\\cesta\\bambu-studio.exe"` |
| iPad se nepřipojí | Stejná Wi-Fi, firewall, počítač neusnul |
| Tiskárna povel odmítla | Zapnout Developer Mode |
| Povel odešel, tiskárna nezačala | Zkontroluj displej. V `data/nastaveni.json` jde změnit `url_tisku`, například na `file:///sdcard/{soubor}` nebo `file:///media/usb0/{soubor}` |
| Čekám na první hlášení | Překlep v sériovém čísle |

Přístupový kód a PIN jsou uložené v `data/nastaveni.json` jako čitelný text. Soubor nikomu neposílej.

3D zobrazení: three.js, licence MIT (`web/three-LICENSE.txt`).
