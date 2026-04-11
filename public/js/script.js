document.addEventListener('DOMContentLoaded', () => {

  // modal
  const modal = document.querySelector('.modal');
  document.querySelectorAll('.toggle_modal').forEach(button => {
    button.addEventListener('click', function () {
      if (!modal) return;
      modal.classList.toggle('modal_active');
      restoreDefaultModal();

      if (!modal.classList.contains('modal_active')) {
        return;
      }
    });
  });

  // закрытие по клику вне окна
  if (modal) {
    modal.addEventListener('click', function (e) {
      if (e.target === modal) {
        modal.classList.remove('modal_active');
        restoreDefaultModal();
      }
    });
  }

  // menu_uslugi
  const catalogPunct = document.querySelector('.nav_item_genre');
  const catalogMenuList = document.querySelector('.radiowaves_list');

  let hideTimeout;

  // Проверка: мобильное устройство
  const isMobile = window.matchMedia('(hover: none)').matches;

  function showMenu() {
    clearTimeout(hideTimeout);
    catalogMenuList.classList.add('menu_uslugi_active');
  }

  function hideMenu() {
    hideTimeout = setTimeout(() => {
      if (
        !catalogPunct.matches(':hover') &&
        !catalogMenuList.matches(':hover')
      ) {
        catalogMenuList.classList.remove('menu_uslugi_active');
      }
    }, 300);
  }

  // Десктоп
  if (isMobile) {
    catalogPunct.addEventListener('click', (e) => {
      const isOpen = catalogMenuList.classList.contains('menu_uslugi_active');

      // если меню закрыто → просто открываем и НЕ даём перейти по ссылке
      if (!isOpen) {
        e.preventDefault();
        e.stopPropagation();
        catalogMenuList.classList.add('menu_uslugi_active');
      }
      // если уже открыто → даём ссылке работать (или можно закрывать)
    });

    document.addEventListener('click', (e) => {
      if (
        !catalogPunct.contains(e.target) &&
        !catalogMenuList.contains(e.target)
      ) {
        catalogMenuList.classList.remove('menu_uslugi_active');
      }
    });
  }

  catalogPunct.addEventListener('mouseenter', showMenu);
  catalogPunct.addEventListener('mouseleave', hideMenu);
  catalogMenuList.addEventListener('mouseenter', () => clearTimeout(hideTimeout));
  catalogMenuList.addEventListener('mouseleave', hideMenu);

  const logoSvg = document.querySelector('.logo svg');
  const LOGO_GRAD_ID = 'radio-logo-fill';
  const HEX_IN_GRAD = /#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;

  function applyLogoFill(color) {
    const path = logoSvg && logoSvg.querySelector('path');
    if (!logoSvg || !path || !color) return;

    if (/linear-gradient\s*\(/i.test(color)) {
      const stops = color.match(HEX_IN_GRAD);
      if (!stops || stops.length < 2) {
        path.style.fill = stops && stops[0] ? stops[0] : '';
        return;
      }
      const c0 = stops[0];
      const c1 = stops[1];
      let x1 = '0';
      let y1 = '0';
      let x2 = '0';
      let y2 = '0';
      if (/to\s+top|to\s+0deg|180deg/i.test(color)) {
        x1 = '0';
        y1 = '1';
        x2 = '0';
        y2 = '0';
      } else if (/to\s+bottom|to\s+180deg|0deg/i.test(color)) {
        x1 = '0';
        y1 = '0';
        x2 = '0';
        y2 = '1';
      } else if (/to\s+right|to\s+90deg|270deg/i.test(color)) {
        x1 = '0';
        y1 = '0';
        x2 = '1';
        y2 = '0';
      } else if (/to\s+left|to\s+270deg|90deg/i.test(color)) {
        x1 = '1';
        y1 = '0';
        x2 = '0';
        y2 = '0';
      } else {
        /* как в CSS to top по умолчанию */
        x1 = '0';
        y1 = '1';
        x2 = '0';
        y2 = '0';
      }
      let defs = logoSvg.querySelector('defs');
      if (!defs) {
        defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
        logoSvg.insertBefore(defs, logoSvg.firstChild);
      }
      let grad = defs.querySelector(`#${LOGO_GRAD_ID}`);
      if (!grad) {
        grad = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
        grad.setAttribute('id', LOGO_GRAD_ID);
        defs.appendChild(grad);
      }
      grad.setAttribute('gradientUnits', 'objectBoundingBox');
      grad.setAttribute('x1', x1);
      grad.setAttribute('y1', y1);
      grad.setAttribute('x2', x2);
      grad.setAttribute('y2', y2);
      grad.replaceChildren();
      const s0 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      s0.setAttribute('offset', '0%');
      s0.setAttribute('stop-color', c0);
      const s1 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      s1.setAttribute('offset', '100%');
      s1.setAttribute('stop-color', c1);
      grad.appendChild(s0);
      grad.appendChild(s1);
      path.style.fill = `url(#${LOGO_GRAD_ID})`;
    } else {
      path.style.fill = color;
    }
  }

  function clearLogoFill() {
    if (!logoSvg) return;
    const path = logoSvg.querySelector('path');
    if (path) path.style.removeProperty('fill');
    logoSvg.style.removeProperty('fill');
  }

  /** Совпадение slug волны с data-name пункта — как в radio.switchToBySlug. */
  function findMenuItemForWaveSlug(waveSlug) {
    if (!waveSlug) return null;
    const items = document.querySelectorAll('.menu_item');
    for (const el of items) {
      const name = el.getAttribute('data-name');
      if (!name) continue;
      if (
        waveSlug === name ||
        waveSlug.startsWith(name + '-') ||
        waveSlug.endsWith('-' + name)
      ) {
        return el;
      }
    }
    return null;
  }

  /**
   * Цвет логотипа и активный .menu_item — в ногу с текущей волной (как выбор в radio).
   * Вызывается из main.js при старте и из radio.switchTo при любом переключении.
   */
  window.applyRadioMenuTheme = function (waveSlug) {
    document.querySelectorAll('.menu_item').forEach((item) => {
      item.classList.remove('menu_item_active');
    });
    const item = findMenuItemForWaveSlug(waveSlug);
    if (item && logoSvg) {
      item.classList.add('menu_item_active');
      const color = item.getAttribute('data-color');
      if (color) applyLogoFill(color);
    } else {
      clearLogoFill();
    }
  };

  // Переключение волны по клику на .menu_item (data-name = slug волны)
  document.querySelectorAll('.menu_item').forEach((el) => {
    el.addEventListener('click', function() {
      const slug = this.getAttribute('data-name');
      if (!slug) return;
      if (typeof window.radioSwitchBySlug === 'function') {
        window.radioSwitchBySlug(slug);
      }
    });
  });

});