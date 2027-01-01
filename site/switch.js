// The switch between rain, temperature, wind and sky: radio buttons under a pill that slides, can be dragged, and changes color on the way.
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** box: the fieldset, with one label for each choice and #thumb, which holds a .scene for each. then(value) is called after a choice,
 * passing(value) whenever the pill comes nearest to another one, also while it is dragged. */
export function layerSwitch(box, then, passing) {
  const thumb = box.querySelector('#thumb'), inputs = [...box.querySelectorAll('input')], scenes = [...thumb.querySelectorAll('.scene')], last = inputs.length - 1;
  let at = 0, drag = null;
  // The same scenes, faint, each behind its own choice, so that all of them go on moving
  const rest = document.createElement('div'); rest.id = 'rest'; rest.setAttribute('aria-hidden', 'true');
  rest.append(...scenes.map((s) => s.cloneNode(true))); box.prepend(rest);
  const near = () => Math.round(at);
  /** Put the pill at 0 ... last, or anywhere between. Every scene lies over the one before it, so that one color turns into the next. */
  const put = (x) => {
    at = x; thumb.style.transform = `translateX(${x * 100}%)`;
    scenes.forEach((s, k) => { s.style.opacity = k ? Math.max(0, Math.min(1, x - k + 1)) : 1; });
    const { value } = inputs[near()]; if (box.dataset.near !== value) { box.dataset.near = value; passing(value); }
  };
  const go = (k, quiet) => {
    const far = Math.abs(k - at); put(k);
    if (!quiet && far > 0.05 && !calm.matches) thumb.firstElementChild.animate([{ scale: '1 1' }, { scale: `${1 + 0.1 * Math.min(2, far)} .84`, offset: 0.35 }, { scale: '.97 1.04', offset: 0.75 }, { scale: '1 1' }], { duration: 520, easing: 'ease-out' });
  };
  const choose = (k) => { go(k); if (inputs[k].checked && inputs[k].value === box.dataset.on) return; inputs[k].checked = true; box.dataset.on = inputs[k].value; then(inputs[k].value); };
  box.addEventListener('change', () => choose(inputs.findIndex((i) => i.checked)));

  box.addEventListener('pointerdown', (e) => { if (!e.button) drag = { x: e.clientX, at, on: false }; });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.on) { if (Math.abs(dx) < 6) return; drag.on = true; box.setPointerCapture(e.pointerId); box.classList.add('held'); }
    let x = drag.at + dx / thumb.offsetWidth; const open = (k) => !inputs[k].disabled;
    x = Math.max(0, Math.min(last, x)); while (!open(Math.round(x))) x = Math.round(x) - 0.51;
    put(x);
  });
  const drop = (e) => {
    const held = drag?.on; drag = null; if (!held) return;
    box.classList.remove('held'); box.dataset.dropped = '1'; setTimeout(() => delete box.dataset.dropped); // the click that follows is not a choice
    if (e.type === 'pointerup') choose(near()); else go(inputs.findIndex((i) => i.checked));
  };
  box.addEventListener('pointerup', drop); box.addEventListener('pointercancel', drop);
  box.addEventListener('click', (e) => { if (box.dataset.dropped) e.preventDefault(); }, true);

  return {
    /** Show a choice that was made elsewhere. */
    set(value, quiet = true) { const k = Math.max(0, inputs.findIndex((i) => i.value === value)); inputs[k].checked = true; box.dataset.on = inputs[k].value; go(k, quiet); },
    /** Which of them can be had. */
    allow(can) { for (const i of inputs) { i.disabled = !can(i.value); i.parentNode.title = i.disabled ? 'Not in the newest forecast' : ''; } },
  };
}
