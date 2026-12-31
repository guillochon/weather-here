// Address search with suggestions, from Photon (photon.komoot.io, OpenStreetMap data).
// Nothing is sent until something is typed, and then only the text.
const API = 'https://photon.komoot.io/api/?limit=12&lang=en&bbox=-135,21,-60,53'; // the box holds the RRFS area

/** One Photon answer -> {name, more, lat, lon}. */
export function describe(f) {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  const road = p.street && [p.housenumber, p.street].filter(Boolean).join(' ');
  const name = [p.name, road].filter((x, k, a) => x && a.indexOf(x) === k).join(', ') || p.city || p.county || p.state || 'Unnamed place';
  const town = p.city || p.district || p.county;
  const more = [town, [p.state, p.postcode].filter(Boolean).join(' '), p.countrycode === 'US' ? '' : p.country].filter((x) => x && x !== p.name).join(', ');
  // Many shops and offices can share one address; once is enough here.
  return { name, more, lat, lon, key: p.housenumber && road ? `${road}|${town}` : `${name}|${more}` };
}

export async function find(text, signal) {
  const r = await fetch(`${API}&q=${encodeURIComponent(text)}`, { signal, credentials: 'omit' });
  if (!r.ok) throw new Error(`address search: ${r.status}`);
  const seen = new Set();
  return (await r.json()).features.map(describe).filter((d) => !seen.has(d.key) && seen.add(d.key)).slice(0, 6);
}

/** Wire an input and a list into a combobox. onpick gets the chosen place, onfail an error. */
export function addressBox(input, list, onpick, onfail) {
  let found = [], foundFor = '', active = -1, timer = 0, control = null;
  const text = () => input.value.trim();
  const close = () => { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const stop = () => { clearTimeout(timer); control?.abort(); control = null; };
  const mark = (k) => {
    active = k; [...list.children].forEach((li, i) => li.setAttribute('aria-selected', i === k));
    if (k >= 0) { input.setAttribute('aria-activedescendant', list.children[k].id); list.children[k].scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  };
  const pick = (d) => { stop(); close(); input.value = [d.name, d.more].filter(Boolean).join(', '); foundFor = ''; box.pending = false; onpick(d); };
  const show = () => {
    list.replaceChildren(...found.map((d, k) => {
      const li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('small');
      li.id = `place-${k}`; li.role = 'option'; a.textContent = d.name; b.textContent = d.more; li.append(a, b);
      li.onpointerdown = (e) => e.preventDefault(); // keeps the focus in the field
      li.onclick = () => pick(d);
      return li;
    }));
    if (!found.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Nothing found'; list.append(li); }
    list.hidden = false; input.setAttribute('aria-expanded', 'true'); active = -1;
  };
  const look = async () => {
    stop(); const q = text(), mine = control = new AbortController();
    const out = await find(q, AbortSignal.any ? AbortSignal.any([mine.signal, AbortSignal.timeout(12e3)]) : mine.signal);
    if (mine !== control) throw new DOMException('replaced', 'AbortError');
    found = out; foundFor = q;
  };
  const failed = (e) => { if (e.name !== 'AbortError') { close(); onfail(e); } };
  input.addEventListener('input', () => {
    stop(); box.pending = !!text();
    if (text().length < 3) { close(); return; }
    timer = setTimeout(() => look().then(show).catch(failed), 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (list.hidden || !found.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); mark((active + 1) % found.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); mark((active <= 0 ? found.length : active) - 1); }
  });
  input.addEventListener('blur', close);
  const box = {
    pending: false, // something is typed that is not on show yet
    clear() { stop(); close(); input.value = ''; box.pending = false; },
    /** Enter, or the Show button: the marked suggestion, or the best one. */
    async submit() {
      const k = active;
      try { if (foundFor !== text() || !found.length) await look(); if (found.length) pick(found[Math.max(0, k)]); else show(); } catch (e) { failed(e); }
    },
  };
  return box;
}
