// 设置界面的下拉框, 照离线端 DropDownBox: 点开后在下面展开一列, 高度最多 8 行。原生 <select> 只留作表单状态 (不弹系统选择器)。
// 列表里跳过 hidden 的选项; 外面改了 select 的值后派发 'sync' 事件, 按钮文字跟着变。
export function settingsSelectLayer(panel) {
  let active = null; const observers = [];
  function close(focus = false) {
    if (!active) return; const { button, popup } = active; active = null; popup.remove(); button.setAttribute('aria-expanded', 'false'); button.removeAttribute('aria-activedescendant');
    document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', resize); window.removeEventListener('scroll', scroll, true); window.visualViewport?.removeEventListener('resize', resize);
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }
  function outside(e) { if (active && !active.popup.contains(e.target) && !active.button.contains(e.target)) close(); }
  function resize() { close(); }
  function scroll(e) { if (active && !active.popup.contains(e.target)) close(); }
  function mark(at) {   // at = 列表里的第几行
    if (!active) return; active.at = Math.max(0, Math.min(active.options.length - 1, at)); active.options.forEach((b, i) => b.classList.toggle('is-active', i === active.at));
    active.button.setAttribute('aria-activedescendant', active.options[active.at].id); active.options[active.at].scrollIntoView({ block: 'nearest' });
  }
  function choose(index) { if (!active) return; const { select } = active; if (select.disabled) return; close(true); select.selectedIndex = index; select.dispatchEvent(new Event('change', { bubbles: true })); }
  function key(e) {
    if (!active) return false; if (e.key === 'Tab') { close(); return false; } if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(e.key)) return false;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape') close(true); else if (e.key === 'Enter' || e.key === ' ') choose(active.index[active.at]); else mark(e.key === 'Home' ? 0 : e.key === 'End' ? active.options.length - 1 : active.at + (e.key === 'ArrowDown' ? 1 : -1));
    return true;
  }
  function open(select, button) {
    if (active?.select === select) { close(); return; } close(); if (select.disabled) return;
    const popup = document.createElement('div'); popup.className = 'pref-select-popup'; popup.id = button.id + '-list'; popup.setAttribute('role', 'listbox'); popup.setAttribute('aria-label', button.getAttribute('aria-label')); button.setAttribute('aria-controls', popup.id); button.setAttribute('aria-expanded', 'true');
    const index = [], options = []; [...select.options].forEach((o, i) => {
      if (o.hidden) return; const b = document.createElement('button'); b.type = 'button'; b.id = popup.id + '-' + i; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === select.selectedIndex)); b.tabIndex = -1; b.textContent = o.text; b.dataset.value = o.value; b.onclick = () => choose(i); popup.append(b); options.push(b); index.push(i);
    });
    panel.append(popup); active = { select, button, popup, options, index, at: 0 };
    const r = button.getBoundingClientRect(), v = window.visualViewport, lowX = v?.offsetLeft || 0, lowY = v?.offsetTop || 0, wide = v?.width || innerWidth, high = v?.height || innerHeight, pad = 8, row = options[0]?.offsetHeight || 30;
    const width = Math.min(Math.max(r.width, 160), wide - pad * 2), below = lowY + high - r.bottom - pad, above = r.top - lowY - pad, desired = Math.min(options.length, 8) * (row + 2) + 4, up = below < Math.min(desired, row * 3) && above > below, height = Math.min(desired, Math.max(row, up ? above : below));
    Object.assign(popup.style, { left: Math.max(lowX + pad, Math.min(r.left, lowX + wide - width - pad)) + 'px', top: (up ? r.top - height : r.bottom) + 'px', width: width + 'px', maxHeight: height + 'px' });
    mark(Math.max(0, index.indexOf(select.selectedIndex))); document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', resize); window.addEventListener('scroll', scroll, true); window.visualViewport?.addEventListener('resize', resize);
  }
  function enhance(select, label) {
    const wrap = document.createElement('div'); wrap.className = 'pref-choice'; select.replaceWith(wrap); wrap.append(select); select.classList.add('pref-native-select'); select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
    const button = document.createElement('button'); button.type = 'button'; button.className = 'pref-select-button'; button.id = select.id + '-button'; button.dataset.prefSelect = select.id.replace(/^pref-/, ''); button.setAttribute('aria-haspopup', 'listbox'); button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-label', select.getAttribute('aria-label') || label.textContent); label.htmlFor = button.id; wrap.append(button);
    const sync = () => { button.textContent = select.options[select.selectedIndex]?.text || ''; button.disabled = select.disabled; }; sync(); select.addEventListener('change', sync); select.addEventListener('sync', sync);
    const observer = new MutationObserver(sync); observer.observe(select, { attributes: true, attributeFilter: ['disabled'] }); observers.push(() => { observer.disconnect(); select.removeEventListener('change', sync); select.removeEventListener('sync', sync); });
    button.onclick = () => open(select, button); button.onkeydown = e => { if (!active && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); open(select, button); if (e.key === 'End') mark(active.options.length - 1); } };
  }
  function reset() { close(); for (const stop of observers.splice(0)) stop(); }
  return { enhance, close, key, reset, dispose: reset };
}
