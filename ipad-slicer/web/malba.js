// Malované barvy v 3MF. Každý trojúhelník má text v šestnáctkové soustavě, čtený od konce.
// Kóduje strom dělení: spodní 2 bity = počet dělených stran, horní 2 bity = stav nebo zvláštní strana.
// Stav 0 = filament dílu, stav n = filament číslo n.

function* cisla(text) { for (let i = text.length - 1; i >= 0; i--) yield parseInt(text[i], 16); }

function stav(kod, it) {
  if (kod >> 2 < 3) return kod >> 2;
  let s = 3, n = it.next().value;
  while (n === 15) { s += 15; n = it.next().value; }
  return s + (n || 0);
}

// Zavolá ven(ax,ay,az,bx,by,bz,cx,cy,cz, stav) pro každý barevný kousek trojúhelníku.
export function rozloz(text, body, ven) {
  const it = cisla(text);
  const pul = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
  (function uzel(v) {
    const { value: kod, done } = it.next();
    if (done) return ven(v, 0);
    const deli = kod & 3;
    if (!deli) return ven(v, stav(kod, it));
    const z = kod >> 2, [a, b, c] = [v[z % 3], v[(z + 1) % 3], v[(z + 2) % 3]];
    let deti;
    if (deli === 1) { const m = pul(b, c); deti = [[a, b, m], [m, c, a]]; }
    else if (deli === 2) { const m = pul(a, b), n = pul(c, a); deti = [[a, m, n], [m, b, n], [b, c, n]]; }
    else { const k = pul(a, b), l = pul(b, c), m = pul(c, a); deti = [[a, k, m], [k, b, l], [l, c, m], [k, l, m]]; }
    for (let i = deti.length - 1; i >= 0; i--) uzel(deti[i]);
  })(body);
}

// Přečísluje filamenty: mapa(starý stav) -> nový stav.
export function precisluj(text, mapa) {
  const it = cisla(text);
  let ven = '';
  const pis = n => { ven = n.toString(16).toUpperCase() + ven; };
  for (let k = it.next(); !k.done; k = it.next()) {
    if (k.value & 3) { pis(k.value); continue; }
    let s = stav(k.value, it);
    if (s) s = mapa(s);
    if (s < 3) pis(s << 2);
    else { pis(12); for (s -= 3; s >= 15; s -= 15) pis(15); pis(s); }
  }
  return ven;
}
