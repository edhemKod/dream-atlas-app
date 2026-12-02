// Floors inside a place: storeys up (1..10) and levels down (-1..-10). The ground floor (0) is the place itself.
// Shared by the place panel on the 2D map and the selected marker in the all-layers view.

export const floorTag = level => (level > 0 ? `+${level}` : String(level));
export const floorText = (level, name) => {
  if (level === null || level === undefined) return 'The whole place';
  const base = level === 0 ? 'Ground floor' : level > 0 ? `Floor ${level}` : `Level ${level}`;
  return name ? `${base} · ${name}` : base;
};

// <option>s for picking a floor of a place (whole place, ground, then its floors from the top down).
export function floorOptions(p, selected, esc) {
  const list = [...(p.floors ?? [])].sort((a, b) => b.level - a.level);
  const opt = (v, label) => `<option value="${v}" ${String(selected ?? '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  return opt('', 'The whole place') + list.filter(f => f.level > 0).map(f => opt(f.level, floorText(f.level, f.name))).join('')
    + opt(0, 'Ground floor') + list.filter(f => f.level < 0).map(f => opt(f.level, floorText(f.level, f.name))).join('');
}

export function floorsHtml(p, esc) {
  const list = [...(p.floors ?? [])].sort((a, b) => b.level - a.level);
  const top = list.length ? list[0].level : 0, bottom = list.length ? list[list.length - 1].level : 0;
  const row = f => `<div class="fl-row" data-level="${f.level}"><span class="fl-tag ${f.level > 0 ? 'up' : 'down'}">${floorTag(f.level)}</span>
      <input class="txt sm" data-fname value="${esc(f.name ?? '')}" placeholder="${f.level > 0 ? (f.level === top ? 'e.g. Roof, Attic' : 'e.g. Offices') : (f.level === -1 ? 'e.g. Basement' : 'e.g. Garage, Catacombs')}">
      <button class="icon-btn" data-fdel aria-label="Remove floor ${floorTag(f.level)}" title="Remove this floor">×</button></div>`;
  return `<div class="floors"><span class="field-label">Floors</span>
    ${list.filter(f => f.level > 0).map(row).join('')}
    <div class="fl-row ground"><span class="fl-tag">0</span><span class="fl-ground">Ground floor: the place itself</span></div>
    ${list.filter(f => f.level < 0).map(row).join('')}
    <div class="row-btns" style="margin-top:6px"><button class="btn sm" data-fadd="up" ${top >= 10 ? 'disabled' : ''}>+ Floor above</button><button class="btn sm" data-fadd="down" ${bottom <= -10 ? 'disabled' : ''}>+ Level below</button></div>
    ${list.length ? '' : '<div class="hint">A building you go up or down in? Add its floors and basements; dreams and tunnels can then point at one floor.</div>'}</div>`;
}

export function bindFloors(el, p, { api, safe, after, toast }) {
  const box = el.querySelector('.floors');
  if (!box) return;
  const current = () => (p.floors ?? []).map(f => ({ ...f }));
  const save = async floors => { if (await safe(() => api('saveFloors', p.id, floors))) await after(); };
  box.querySelectorAll('[data-fadd]').forEach(b => b.addEventListener('click', () => {
    const fl = current(), levels = fl.map(f => f.level);
    const level = b.dataset.fadd === 'up' ? Math.max(0, ...levels) + 1 : Math.min(0, ...levels) - 1;
    if (level > 10 || level < -10) { toast?.('Up to 10 floors up and 10 levels down.'); return; }
    save([...fl, { level, name: null }]);
  }));
  box.querySelectorAll('.fl-row[data-level]').forEach(row => {
    const level = +row.dataset.level;
    const inp = row.querySelector('[data-fname]');
    inp.addEventListener('change', () => save(current().map(f => (f.level === level ? { ...f, name: inp.value } : f))));
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
    row.querySelector('[data-fdel]').addEventListener('click', () => save(current().filter(f => f.level !== level)));
  });
}
