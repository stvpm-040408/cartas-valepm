/* Interfaz de Órbita de afecto: el cielo, las cartas, el panel y el editor. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DEFAULT_COLOR = '#d9b38c';
  const MOTION_KEY = 'orbita:movimiento';

  const state = {
    cards: [],
    selected: -1,
    user: null,
    role: null,
    loaded: false,
    composing: null, // 'new' | 'edit' | null
    view: 'details', // 'details' | 'composer' | 'index'
    busy: false,
  };
  let knownIds = null; // para avisar cuando la otra cuenta agrega una carta
  let seenIds = null; // cartas de la otra cuenta ya abiertas en este dispositivo
  const nodes = new Map();
  const handlers = {};
  let renderer3d = null;
  let removeTimer = null;
  let previewUrl = null;
  let motionOn = localStorage.getItem(MOTION_KEY) !== 'off';
  const fallbackView = { panX: 0, panY: 0, zoom: 1, drag: null };

  /* ---------- Utilidades ---------- */
  const keyOf = (card, index) => String(card.id ?? `local-${index}`);
  const isStar = (card) => card?.body_type === 'star';
  const safeColor = (value) => (/^#[0-9a-f]{6}$/i.test(value || '') ? value : DEFAULT_COLOR);
  const canEdit = (card) => !!card && !card.demo && !!state.user && (state.role === 'admin' || card.author_id === state.user.id);
  const drawerIsOpen = () => $('cardPanel').classList.contains('open');
  const hoverDevice = matchMedia('(hover: hover)');

  /* ---------- Zonas del cielo ----------
     El cielo se reparte solo y se nota desde pocas cartas: la mitad más nueva (de 4 a 12 cartas)
     orbita cerca de Saturno; del resto, la mitad más nueva forma el cinturón (hasta 48) y las más
     antiguas se agrupan en constelaciones de hasta 8 (nunca de 1 o 2 estrellas sueltas).
     Solo depende del número de cartas, así que es igual en todos los dispositivos. */
  const NEAR_LIMIT = 12;
  const BELT_LIMIT = 48;
  const CONSTELLATION_SIZE = 8;
  function zoneLayout(total) {
    if (total <= 4) return { near: total, belt: 0, constellation: 0 };
    const near = Math.min(NEAR_LIMIT, Math.max(4, Math.ceil(total / 2)));
    const rest = total - near;
    let belt = Math.min(BELT_LIMIT, Math.ceil(rest / 2));
    let constellation = rest - belt;
    const loose = constellation % CONSTELLATION_SIZE;
    if (constellation < 3) { belt += constellation; constellation = 0; }
    else if (constellation > CONSTELLATION_SIZE && loose < 3 && loose > 0) { belt += loose; constellation -= loose; }
    return { near, belt, constellation };
  }
  /* ---------- Vista de ejemplo (?ejemplo o ?ejemplo=200) ----------
     Agrega cartas inventadas, solo en esta pantalla, para ver cómo se reparte un cielo lleno.
     No se guardan, no se pueden editar ni borrar y no cuentan como nuevas. */
  const DEMO_COUNT = (() => {
    try {
      const value = new URLSearchParams(location.search).get('ejemplo');
      if (value === null) return 0;
      const n = Math.round(Number(value));
      return Math.min(400, Math.max(30, Number.isFinite(n) && n > 0 ? n : 150));
    } catch { return 0; }
  })();
  const DEMO_NAMES = ['Primer café', 'Tu risa', 'Domingo lento', 'La lluvia', 'Nuestro viaje', 'Una canción', 'Abrazo largo', 'Buenas noches', 'El mar', 'Atardecer', 'Tu voz', 'Paseo', 'Película', 'Promesa', 'Un sueño', 'Cumpleaños', 'Flores', 'Cena juntos', 'Mensaje', 'Te pienso'];
  const DEMO_TAGS = ['Recuerdo', 'Gracias', 'Deseo', 'Música', 'Viaje', 'Hogar', 'Noche', 'Promesa'];
  const DEMO_COLORS = ['#d9b38c', '#a9c4e8', '#e8a9b5', '#b8d8a8', '#e8d3a9', '#c3a9e8', '#e8c1a9', '#9fd0d0'];
  function withDemo(real) {
    if (!DEMO_COUNT) return real;
    const first = real.length ? Date.parse(real[0].created_at) : NaN;
    const base = (Number.isFinite(first) ? first : Date.now()) - 86400000;
    const fake = [];
    for (let i = 0; i < DEMO_COUNT; i++) {
      const round = Math.floor(i / DEMO_NAMES.length);
      fake.push({
        id: `ejemplo-${i}`,
        demo: true,
        name: `${DEMO_NAMES[i % DEMO_NAMES.length]}${round ? ` ${round + 1}` : ''}`,
        note: 'Carta de ejemplo para ver cómo se reparte el cielo cuando hay muchas cartas. No está guardada.',
        tag: DEMO_TAGS[i % DEMO_TAGS.length],
        color: DEMO_COLORS[(i * 5) % DEMO_COLORS.length],
        body_type: i % 3 === 0 ? 'star' : 'moon',
        created_at: new Date(base - (DEMO_COUNT - 1 - i) * 86400000).toISOString(),
        author_id: null,
        image_path: null,
      });
    }
    return fake.concat(real);
  }

  function zoneOf(index) {
    const layout = zoneLayout(state.cards.length);
    if (index < layout.constellation) return { zone: 'constellation', group: Math.floor(index / CONSTELLATION_SIZE), slot: index % CONSTELLATION_SIZE };
    if (index < layout.constellation + layout.belt) return { zone: 'belt', group: 0, slot: 0 };
    return { zone: 'near', group: 0, slot: 0 };
  }
  function roman(value) {
    const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let out = '';
    for (const [n, letters] of table) while (value >= n) { out += letters; value -= n; }
    return out;
  }
  function zoneName(z) {
    if (z.zone === 'near') return 'Cerca de Saturno';
    if (z.zone === 'belt') return 'Cinturón de cartas';
    return `Constelación ${roman(z.group + 1)}`;
  }

  function say(id, text, bad = false) {
    const node = $(id);
    node.textContent = text || '';
    node.classList.toggle('error', !!bad);
  }

  function formatDate(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return 'EN ÓRBITA';
    return date.toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '').toUpperCase();
  }

  /* ---------- Cuerpos celestes (botones sobre el cielo) ---------- */
  /* ---------- Cartas nuevas sin abrir ---------- */
  const seenStorageKey = () => `orbita:leidas:${state.user?.id}`;
  function loadSeen() {
    try {
      const raw = state.user ? localStorage.getItem(seenStorageKey()) : null;
      seenIds = raw ? new Set(JSON.parse(raw)) : null;
    } catch {
      seenIds = null;
    }
  }
  function saveSeen() {
    try { localStorage.setItem(seenStorageKey(), JSON.stringify([...seenIds].slice(-600))); } catch { /* sin almacenamiento */ }
  }
  function isUnread(card) {
    return !!(seenIds && state.user && card?.id && !card.demo && card.author_id !== state.user.id && !seenIds.has(String(card.id)));
  }
  function markSeen(card) {
    if (!isUnread(card)) return;
    seenIds.add(String(card.id));
    saveSeen();
  }

  function renderBodies() {
    const host = $('moons');
    const seen = new Set();
    state.cards.forEach((card, index) => {
      const key = keyOf(card, index);
      seen.add(key);
      let el = nodes.get(key);
      if (!el) {
        el = document.createElement('button');
        el.type = 'button';
        el.dataset.key = key;
        const orb = document.createElement('span');
        orb.className = 'orb';
        orb.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'celestial-name';
        el.append(orb, label);
        el.addEventListener('click', () => {
          const at = state.cards.findIndex((c, i) => keyOf(c, i) === key);
          if (at >= 0) select(at);
        });
        nodes.set(key, el);
        host.appendChild(el);
      }
      const selected = index === state.selected;
      const unread = isUnread(card);
      el.className = `celestial-card ${isStar(card) ? 'type-star' : 'type-moon'}${selected ? ' selected' : ''}${unread ? ' unread' : ''}`;
      el.style.setProperty('--body', safeColor(card.color));
      const zone = zoneOf(index);
      if (el.dataset.zone !== zone.zone) el.dataset.zone = zone.zone;
      el.setAttribute('aria-label', `${isStar(card) ? 'Abrir estrella' : 'Abrir luna'}: ${card.name} · ${zoneName(zone)}${unread ? ' (nueva, sin abrir)' : ''}`);
      if (selected) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
      el.querySelector('.celestial-name').textContent = card.name;
    });
    for (const [key, el] of nodes) {
      if (!seen.has(key)) {
        el.remove();
        nodes.delete(key);
      }
    }
    $('count').textContent = String(state.cards.length).padStart(2, '0');
    const unreadCount = state.cards.filter(isUnread).length;
    $('openIndex').classList.toggle('has-unread', unreadCount > 0);
    $('openIndex').setAttribute('aria-label', unreadCount ? `Ver todas las cartas (${unreadCount} sin abrir)` : 'Ver todas las cartas');
    $('emptySky').hidden = !(state.user && state.loaded && state.cards.length === 0);
    if (renderer3d) {
      renderer3d.setBodies(state.cards.map((card, index) => ({
        ...zoneOf(index),
        key: keyOf(card, index),
        type: isStar(card) ? 'star' : 'moon',
        color: safeColor(card.color),
        name: card.name,
        selected: index === state.selected,
        unread: isUnread(card),
        el: nodes.get(keyOf(card, index)),
      })));
    } else {
      layoutFallback();
    }
  }

  // Disposición 2D (solo si el navegador no puede mostrar el Saturno 3D).
  function layoutFallback() {
    const layer = $('moons');
    const w = layer.clientWidth;
    const h = layer.clientHeight;
    const cx = w / 2;
    const cy = h * 0.56;
    state.cards.forEach((card, index) => {
      const el = nodes.get(keyOf(card, index));
      if (!el) return;
      const rank = state.cards.length - 1 - index; // las más nuevas, en el anillo de adentro
      const ring = Math.floor(rank / 16);
      const angle = (rank % 16) * 2.399963 + ring * 0.31;
      const base = Math.min(w * 0.31, h * 0.45);
      const radius = base + ring * Math.max(105, base * 0.58);
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius * 0.58;
      el.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
      el.style.zIndex = String(50 + Math.round(Math.sin(angle) * 10));
      el.style.setProperty('--size', `${index === state.selected ? 25 : Math.max(10, 16 + (index % 3) * 3 - ring * 2)}px`);
    });
    applyFallbackView();
  }

  function applyFallbackView() {
    const layer = $('moons');
    layer.style.transform = renderer3d ? '' : `translate3d(${fallbackView.panX}px,${fallbackView.panY}px,0) scale(${fallbackView.zoom})`;
  }

  /* ---------- Panel de la carta ---------- */
  function openDrawer() {
    $('cardPanel').classList.add('open');
    $('cardPanel').setAttribute('aria-hidden', 'false');
    document.body.classList.add('drawer-open');
    renderer3d?.setDrawerOpen(true);
  }

  function showView(view) {
    state.view = view;
    $('cardDetails').hidden = view !== 'details';
    $('cardComposer').hidden = view !== 'composer';
    $('cardIndex').hidden = view !== 'index';
    $('adminTools').hidden = !(view === 'index' && state.role === 'admin');
    $('cardPanel').setAttribute('aria-label', view === 'index' ? 'Índice de cartas' : view === 'composer' ? 'Editor de carta' : 'Carta seleccionada');
  }

  function closeDrawer() {
    $('cardPanel').classList.remove('open');
    $('cardPanel').setAttribute('aria-hidden', 'true');
    document.body.classList.remove('drawer-open');
    state.composing = null;
    disarmRemove();
    renderer3d?.setDrawerOpen(false);
  }

  function ownerText(card) {
    if (card.demo) return 'Carta de ejemplo';
    const isOwner = card.author_id === state.user?.id;
    if (isOwner) return 'Tu carta';
    return state.role === 'admin' ? 'Carta de ella' : 'Carta de Samuel';
  }

  function permissionText(card) {
    if (card.demo) return 'Esta carta es de la vista de ejemplo: solo se ve en esta pantalla y no está guardada.';
    if (state.role === 'admin') return 'Como administradora, puedes editar cualquier carta de la órbita.';
    if (card.author_id === state.user?.id) return 'Puedes editar esta carta cuando quieras. Los cambios aparecen para las dos.';
    return 'Puedes leer esta carta y crear las tuyas. Solo la persona administradora puede editarla.';
  }

  function fillDetails(card) {
    const color = safeColor(card.color);
    $('letterSeal').style.setProperty('--seal', color);
    $('sealGlyph').textContent = isStar(card) ? '✦' : '';
    $('sealGlyph').classList.toggle('glyph-moon', !isStar(card));
    const at = state.cards.indexOf(card);
    $('letterPosition').textContent = `${at + 1} de ${state.cards.length}`;
    $('prevCard').disabled = state.cards.length < 2;
    $('nextCard').disabled = state.cards.length < 2;
    $('kind').textContent = `${isStar(card) ? 'ESTRELLA' : 'LUNA'} · ${at >= 0 ? zoneName(zoneOf(at)).toUpperCase() : 'CARTA'}`;
    $('panelEyebrow').textContent = isStar(card) ? 'ESTRELLA ENCONTRADA' : 'LUNA ENCONTRADA';
    $('viewName').textContent = card.name;
    $('viewNote').textContent = card.note;
    $('viewTag').textContent = card.tag || 'Recuerdo';
    $('viewDate').textContent = formatDate(card.created_at);
    $('ownerBadge').textContent = ownerText(card);
    $('permissionHint').textContent = permissionText(card);
    $('editSelected').hidden = !canEdit(card);
    const img = $('cardArtwork');
    if (card.image_url) {
      if (img.getAttribute('src') !== card.image_url) img.src = card.image_url;
      img.hidden = false;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
    }
  }

  function showDetails() {
    const card = state.cards[state.selected];
    if (!card) return closeDrawer();
    state.composing = null;
    disarmRemove();
    fillDetails(card);
    showView('details');
    openDrawer();
    $('cardPanel').querySelector('.drawer-body').scrollTop = 0;
  }

  function select(index, { focus = true } = {}) {
    if (!state.cards[index]) return;
    state.selected = index;
    markSeen(state.cards[index]);
    showDetails();
    renderBodies();
    if (focus) renderer3d?.focus(keyOf(state.cards[index], index));
  }

  function step(delta) {
    const total = state.cards.length;
    if (!total) return;
    const from = state.selected < 0 ? 0 : state.selected;
    select((from + delta + total) % total);
  }

  /* ---------- Índice de cartas ---------- */
  const normalize = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  function renderIndex() {
    const query = normalize($('indexSearch').value.trim());
    const list = $('indexList');
    list.textContent = '';
    let shown = 0;
    // Agrupar por zona del cielo; dentro de cada zona, las más nuevas primero.
    const groups = new Map();
    state.cards.forEach((card, index) => {
      const haystack = normalize(`${card.name} ${card.note} ${card.tag}`);
      if (query && !haystack.includes(query)) return;
      const zone = zoneOf(index);
      const id = zone.zone === 'constellation' ? `c${zone.group}` : zone.zone;
      if (!groups.has(id)) groups.set(id, { zone, items: [] });
      groups.get(id).items.push(index);
    });
    const rank = (group) => (group.zone.zone === 'near' ? 1e9 : group.zone.zone === 'belt' ? 1e8 : group.zone.group);
    const showHeaders = zoneLayout(state.cards.length).near < state.cards.length;
    [...groups.values()].sort((a, b) => rank(b) - rank(a)).forEach((group) => {
      if (showHeaders) {
        const header = document.createElement('li');
        header.className = 'index-group';
        const title = document.createElement('span');
        title.textContent = zoneName(group.zone);
        const count = document.createElement('small');
        count.textContent = `${group.items.length} ${group.items.length === 1 ? 'carta' : 'cartas'}`;
        header.append(title, count);
        list.appendChild(header);
      }
      for (const index of group.items.slice().reverse()) {
        const card = state.cards[index];
        shown++;
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `index-item${index === state.selected ? ' current' : ''}`;
        button.style.setProperty('--body', safeColor(card.color));
        const glyph = document.createElement('span');
        glyph.className = `index-glyph ${isStar(card) ? 'type-star' : 'type-moon'}`;
        glyph.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.className = 'index-text';
        const name = document.createElement('strong');
        name.textContent = card.name;
        const meta = document.createElement('small');
        meta.textContent = `${card.tag || 'Recuerdo'} · ${ownerText(card)} · ${formatDate(card.created_at)}`;
        text.append(name, meta);
        button.append(glyph, text);
        if (isUnread(card)) {
          const badge = document.createElement('span');
          badge.className = 'index-new';
          badge.textContent = 'Nueva';
          button.appendChild(badge);
        }
        button.addEventListener('click', () => select(index));
        item.appendChild(button);
        list.appendChild(item);
      }
    });
    $('indexEmpty').hidden = shown > 0 || !state.cards.length;
    if (!state.cards.length) {
      $('indexEmpty').hidden = false;
      $('indexEmpty').textContent = 'Todavía no hay cartas en el cielo.';
    } else {
      $('indexEmpty').textContent = 'No hay cartas con ese texto.';
    }
  }

  function openIndex() {
    state.composing = null;
    disarmRemove();
    $('indexSearch').value = '';
    renderIndex();
    showView('index');
    $('panelEyebrow').textContent = 'ÍNDICE DE CARTAS';
    openDrawer();
    $('cardPanel').querySelector('.drawer-body').scrollTop = 0;
    if (hoverDevice.matches) requestAnimationFrame(() => $('indexSearch').focus({ preventScroll: true }));
  }

  /* ---------- Avisos ---------- */
  function toast(text, action) {
    const stack = $('toasts');
    const node = document.createElement('div');
    node.className = 'toast';
    const label = document.createElement('span');
    label.textContent = text;
    node.appendChild(label);
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.addEventListener('click', () => { action.run(); dismiss(); });
      node.appendChild(button);
    }
    const dismiss = () => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 400);
    };
    stack.appendChild(node);
    while (stack.children.length > 3) stack.firstElementChild.remove();
    setTimeout(dismiss, 8000);
  }

  /* ---------- Editor ---------- */
  function setBodyType(type) {
    $('bodyType').value = type === 'star' ? 'star' : 'moon';
    document.querySelectorAll('.type-choice').forEach((button) => {
      const active = button.dataset.bodyType === $('bodyType').value;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function setPreview(src) {
    const preview = $('imagePreview');
    if (src) {
      preview.src = src;
      preview.hidden = false;
    } else {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
  }

  function releasePreviewUrl() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }

  function updateNoteCount() {
    $('noteCount').textContent = String($('note').value.length);
  }

  function updateFileName() {
    const file = $('cardImage').files[0];
    const card = state.composing === 'edit' ? state.cards[state.selected] : null;
    const keeping = !!card?.image_path && !$('removeImage').checked;
    $('cardImageName').textContent = file ? file.name : keeping ? 'Foto actual guardada' : 'Ninguna foto elegida';
    $('cardImageButton').textContent = file || keeping ? 'Cambiar foto' : 'Elegir foto';
    $('cardImagePick').classList.toggle('has-file', !!file);
  }

  function clearComposer() {
    $('name').value = '';
    $('note').value = '';
    $('tag').value = '';
    $('color').value = DEFAULT_COLOR;
    setBodyType('moon');
    $('cardImage').value = '';
    $('removeImage').checked = false;
    $('removeImageRow').hidden = true;
    releasePreviewUrl();
    setPreview(null);
    updateNoteCount();
    updateFileName();
    say('actionMessage', '');
  }

  function openComposer(mode) {
    const card = mode === 'edit' ? state.cards[state.selected] : null;
    if (mode === 'edit' && !canEdit(card)) return;
    clearComposer();
    state.composing = mode;
    if (card) {
      $('name').value = card.name;
      $('note').value = card.note;
      $('tag').value = card.tag || '';
      $('color').value = safeColor(card.color);
      setBodyType(card.body_type);
      $('removeImageRow').hidden = !card.image_path;
      setPreview(card.image_url || null);
      updateNoteCount();
    }
    updateFileName();
    $('composerHeading').textContent = mode === 'new' ? 'Crear una carta nueva' : 'Editar esta carta';
    $('panelEyebrow').textContent = mode === 'new' ? 'NUEVA CARTA' : 'EDITANDO CARTA';
    $('add').hidden = mode !== 'new';
    $('update').hidden = mode !== 'edit';
    $('remove').hidden = mode !== 'edit';
    showView('composer');
    openDrawer();
    $('cardPanel').querySelector('.drawer-body').scrollTop = 0;
    if (hoverDevice.matches) requestAnimationFrame(() => $('name').focus({ preventScroll: true }));
  }

  function readDraft() {
    const name = $('name').value.trim();
    const note = $('note').value.trim();
    const tag = $('tag').value.trim();
    if (!name || !note) throw new Error('Escribe un nombre y un mensaje para tu carta.');
    if (name.length > 60) throw new Error('El nombre puede tener hasta 60 caracteres.');
    if (note.length > 1200) throw new Error('El mensaje puede tener hasta 1200 caracteres.');
    return { name, note, tag: (tag || 'Recuerdo').slice(0, 24), color: safeColor($('color').value), body_type: $('bodyType').value === 'star' ? 'star' : 'moon' };
  }

  function setBusy(busy) {
    state.busy = busy;
    ['add', 'update', 'remove', 'cancelComposer'].forEach((id) => { $(id).disabled = busy; });
    $('cardComposer').setAttribute('aria-busy', String(busy));
  }

  async function save(mode) {
    if (state.busy) return;
    let content;
    try {
      content = readDraft();
    } catch (error) {
      say('actionMessage', error.message, true);
      return;
    }
    const file = $('cardImage').files[0] || null;
    const removeImage = $('removeImage').checked;
    const editing = mode === 'edit' ? state.cards[state.selected] : null;
    if (mode === 'edit' && !editing) return;
    setBusy(true);
    say('actionMessage', mode === 'new' ? 'Guardando tu carta en la órbita…' : 'Guardando los cambios…');
    try {
      const id = mode === 'new'
        ? await handlers.create(content, file)
        : await handlers.update(editing, content, { file, removeImage });
      state.composing = null;
      clearComposer();
      const at = state.cards.findIndex((card) => card.id === id);
      if (at >= 0) select(at);
      else closeDrawer();
    } catch (error) {
      say('actionMessage', error?.message || 'No se pudo guardar la carta.', true);
    } finally {
      setBusy(false);
    }
  }

  function disarmRemove() {
    clearTimeout(removeTimer);
    removeTimer = null;
    $('remove').classList.remove('armed');
    $('remove').textContent = 'Quitar del cielo';
  }

  async function removeSelected() {
    const card = state.cards[state.selected];
    if (!card || card.demo || state.busy) return;
    if (!removeTimer) {
      $('remove').classList.add('armed');
      $('remove').textContent = 'Toca otra vez para quitarla para siempre';
      removeTimer = setTimeout(disarmRemove, 4500);
      return;
    }
    disarmRemove();
    setBusy(true);
    say('actionMessage', 'Retirando la carta del cielo…');
    try {
      await handlers.remove(card);
      clearComposer();
      closeDrawer();
    } catch (error) {
      say('actionMessage', error?.message || 'No se pudo retirar la carta.', true);
    } finally {
      setBusy(false);
    }
  }

  /* ---------- API usada por auth.js y por el Saturno 3D ---------- */
  function setCards(list) {
    const previous = state.cards[state.selected];
    const previousKey = previous ? keyOf(previous, state.selected) : null;
    state.cards = withDemo(Array.isArray(list) ? list : []);
    const ids = new Set(state.cards.map((card) => card.id));
    if (knownIds && state.user) {
      const arrivals = state.cards.filter((card) => card.id && !card.demo && !knownIds.has(card.id) && card.author_id !== state.user.id);
      arrivals.forEach((card) => {
        toast(`${isStar(card) ? '✦ Nueva estrella' : '☾ Nueva luna'} en el cielo: «${card.name}»`, {
          label: 'Abrir',
          run: () => {
            const at = state.cards.findIndex((c) => c.id === card.id);
            if (at >= 0 && !state.composing) select(at);
          },
        });
      });
    }
    knownIds = ids;
    if (state.user && !seenIds) {
      // Primera vez en este dispositivo: lo que ya existía cuenta como leído.
      seenIds = new Set(state.cards.filter((card) => card.id && !card.demo).map((card) => String(card.id)));
      saveSeen();
    }
    state.loaded = true;
    state.selected = previousKey ? state.cards.findIndex((card, index) => keyOf(card, index) === previousKey) : -1;

    if (previousKey && state.selected < 0) {
      // La carta abierta ya no existe (la retiró la otra cuenta).
      if (state.composing === 'edit') {
        clearComposer();
        closeDrawer();
        setStatus('ESA CARTA FUE RETIRADA DEL CIELO', 'warn');
      } else if (!state.composing && drawerIsOpen()) {
        closeDrawer();
      }
    } else if (state.selected >= 0 && drawerIsOpen() && state.view === 'details') {
      // Actualiza el texto sin tocar un borrador que se esté escribiendo.
      fillDetails(state.cards[state.selected]);
    }
    if (drawerIsOpen() && state.view === 'index') renderIndex();
    renderBodies();
  }

  function setSession(session) {
    const previousUser = state.user?.id;
    state.user = session?.user || null;
    state.role = session?.role || null;
    if (state.user?.id !== previousUser) loadSeen();
    const signedIn = !!state.user;
    document.body.classList.toggle('signed-in', signedIn);
    $('signedEmail').textContent = state.user?.email || '';
    $('roleLabel').textContent = state.role === 'admin' ? 'ADMINISTRACIÓN' : signedIn ? 'CUENTA COMPARTIDA' : '';
    $('adminTools').hidden = !(state.view === 'index' && state.role === 'admin');
    $('partnerPreview').hidden = state.role !== 'admin';
    renderer3d?.setShowcase(!signedIn);
    if (!signedIn) {
      state.cards = [];
      state.selected = -1;
      state.loaded = false;
      knownIds = null;
      $('toasts').textContent = '';
      clearComposer();
      closeDrawer();
      $('partnerModal').hidden = true;
      renderBodies();
      setStatus('CONECTANDO CON LA ÓRBITA', 'busy');
    }
  }

  function setStatus(text, tone = 'ok') {
    const node = $('local');
    node.textContent = text;
    node.dataset.tone = tone;
  }

  function attachRenderer(api) {
    renderer3d = api;
    document.body.classList.add('three-ready');
    $('moons').style.transform = '';
    api.setMotion(motionOn);
    api.setDrawerOpen(drawerIsOpen());
    api.setShowcase(!state.user);
    renderBodies();
  }

  function detachRenderer() {
    renderer3d = null;
    document.body.classList.remove('three-ready');
    renderBodies();
  }

  /* ---------- Eventos ---------- */
  $('newCard').addEventListener('click', () => openComposer('new'));
  $('emptyNew').addEventListener('click', () => openComposer('new'));
  $('editSelected').addEventListener('click', () => openComposer('edit'));
  $('add').addEventListener('click', () => save('new'));
  $('update').addEventListener('click', () => save('edit'));
  $('remove').addEventListener('click', removeSelected);
  $('cancelComposer').addEventListener('click', () => {
    if (state.composing === 'edit' && state.cards[state.selected]) {
      clearComposer();
      showDetails();
    } else {
      clearComposer();
      closeDrawer();
    }
  });
  $('openIndex').addEventListener('click', () => {
    if (drawerIsOpen() && state.view === 'index') closeDrawer();
    else openIndex();
  });
  $('indexSearch').addEventListener('input', renderIndex);
  $('prevCard').addEventListener('click', () => step(-1));
  $('nextCard').addEventListener('click', () => step(1));
  $('closePanel').addEventListener('click', closeDrawer);
  $('closePanelAction').addEventListener('click', closeDrawer);
  $('note').addEventListener('input', updateNoteCount);
  document.querySelectorAll('.type-choice').forEach((button) => button.addEventListener('click', () => setBodyType(button.dataset.bodyType)));

  $('cardImage').addEventListener('change', () => {
    releasePreviewUrl();
    const file = $('cardImage').files[0];
    if (file) {
      previewUrl = URL.createObjectURL(file);
      setPreview(previewUrl);
      $('removeImage').checked = false;
    } else {
      const card = state.composing === 'edit' ? state.cards[state.selected] : null;
      setPreview(card?.image_url || null);
    }
    updateFileName();
  });
  $('removeImage').addEventListener('change', () => {
    if ($('removeImage').checked) {
      $('cardImage').value = '';
      releasePreviewUrl();
      setPreview(null);
    } else {
      const card = state.cards[state.selected];
      setPreview(card?.image_url || null);
    }
    updateFileName();
  });
  $('cardArtwork').addEventListener('error', () => { $('cardArtwork').hidden = true; });

  const closePreview = () => { $('partnerModal').hidden = true; };
  $('partnerPreview').addEventListener('click', () => {
    $('partnerModal').hidden = false;
    $('closePreview').focus();
  });
  $('closePreview').addEventListener('click', closePreview);
  $('closePreviewAction').addEventListener('click', closePreview);
  $('partnerModal').addEventListener('click', (event) => { if (event.target === $('partnerModal')) closePreview(); });

  document.addEventListener('keydown', (event) => {
    if (!state.user) return;
    const typing = event.target.closest?.('input, textarea, [contenteditable]');
    if (event.key === 'Escape') {
      if (!$('partnerModal').hidden) closePreview();
      else if (drawerIsOpen() && !state.busy) closeDrawer();
      return;
    }
    if (typing || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && drawerIsOpen() && state.view === 'details') {
      event.preventDefault();
      step(event.key === 'ArrowRight' ? 1 : -1);
    }
  });

  // Controles del cielo
  $('zoomIn').addEventListener('click', () => {
    if (renderer3d) renderer3d.zoomBy(0.78);
    else { fallbackView.zoom = Math.min(2, fallbackView.zoom + 0.15); applyFallbackView(); }
  });
  $('zoomOut').addEventListener('click', () => {
    if (renderer3d) renderer3d.zoomBy(1.28);
    else { fallbackView.zoom = Math.max(0.45, fallbackView.zoom - 0.15); applyFallbackView(); }
  });
  $('recenter').addEventListener('click', () => {
    if (renderer3d) renderer3d.recenter();
    else { fallbackView.panX = 0; fallbackView.panY = 0; fallbackView.zoom = 1; applyFallbackView(); }
  });

  $('overview').addEventListener('click', () => {
    if (renderer3d) renderer3d.overview();
    else { fallbackView.panX = 0; fallbackView.panY = 0; fallbackView.zoom = 0.45; applyFallbackView(); }
  });

  function syncMotionButton() {
    const button = $('toggleMotion');
    button.setAttribute('aria-pressed', String(!motionOn));
    button.setAttribute('aria-label', motionOn ? 'Pausar el movimiento de las órbitas' : 'Reanudar el movimiento de las órbitas');
    button.title = motionOn ? 'Pausar órbitas' : 'Reanudar órbitas';
    button.textContent = motionOn ? '❚❚' : '▶';
  }
  $('toggleMotion').addEventListener('click', () => {
    motionOn = !motionOn;
    localStorage.setItem(MOTION_KEY, motionOn ? 'on' : 'off');
    renderer3d?.setMotion(motionOn);
    syncMotionButton();
  });
  syncMotionButton();

  // Arrastre del cielo en modo 2D (sin WebGL). En 3D lo maneja el Saturno.
  const scene = $('scene');
  scene.addEventListener('pointerdown', (event) => {
    if (renderer3d || event.button !== 0 || event.target.closest('button')) return;
    fallbackView.drag = { x: event.clientX - fallbackView.panX, y: event.clientY - fallbackView.panY };
    scene.classList.add('dragging');
    scene.setPointerCapture(event.pointerId);
    document.body.classList.add('sky-interacted');
  });
  scene.addEventListener('pointermove', (event) => {
    if (!fallbackView.drag || renderer3d) return;
    fallbackView.panX = event.clientX - fallbackView.drag.x;
    fallbackView.panY = event.clientY - fallbackView.drag.y;
    applyFallbackView();
  });
  const endDrag = () => { fallbackView.drag = null; scene.classList.remove('dragging'); };
  scene.addEventListener('pointerup', endDrag);
  scene.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', () => { if (!renderer3d) layoutFallback(); });

  if (DEMO_COUNT) {
    $('demoCount').textContent = String(DEMO_COUNT);
    $('demoBanner').hidden = false;
  }

  window.OrbitUI = {
    handlers,
    setCards,
    setSession,
    setStatus,
    toast,
    attachRenderer,
    detachRenderer,
    getState: () => state,
  };

  renderBodies();
})();
