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
    myName: null,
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
  let suppressClickKey = null;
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

  // La persona administradora puede fijar el espacio de una carta (o moverla a mano);
  // las demás se reparten solas con zoneLayout, de la más antigua a la más nueva.
  const PLACE_ZONES = ['near', 'belt', 'constellation'];
  const pinnedZone = (card) => (card?.placement && PLACE_ZONES.includes(card.placement.zone) ? card.placement.zone : null);
  const isFreeStar = (card) => pinnedZone(card) === 'constellation' && Array.isArray(card.placement.pos);
  let zoneMemo = { cards: null, list: [] };
  function zoneList() {
    if (zoneMemo.cards === state.cards) return zoneMemo.list;
    const cards = state.cards;
    const automatic = [];
    cards.forEach((card, index) => { if (!pinnedZone(card)) automatic.push(index); });
    const layout = zoneLayout(automatic.length);
    const autoZone = new Array(cards.length);
    automatic.forEach((cardIndex, k) => {
      autoZone[cardIndex] = k < layout.constellation ? 'constellation' : k < layout.constellation + layout.belt ? 'belt' : 'near';
    });
    let inGroups = 0;
    const list = cards.map((card, index) => {
      const zone = pinnedZone(card) || autoZone[index];
      if (zone !== 'constellation') return { zone, group: 0, slot: 0 };
      // Una estrella puesta a mano en el cielo lejano no se une a ninguna constelación.
      if (isFreeStar(card)) return { zone, group: -1, slot: 0 };
      const at = inGroups++;
      return { zone, group: Math.floor(at / CONSTELLATION_SIZE), slot: at % CONSTELLATION_SIZE };
    });
    zoneMemo = { cards, list };
    return list;
  }
  function zoneOf(index) {
    return zoneList()[index] || { zone: 'near', group: 0, slot: 0 };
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
    if (z.group < 0) return 'Cielo lejano';
    return `Constelación ${roman(z.group + 1)}`;
  }

  function say(id, text, bad = false) {
    const node = $(id);
    node.textContent = text || '';
    node.classList.toggle('error', !!bad);
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  function toDateInput(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  // Cambia el día y conserva la hora original (para no desordenar cartas del mismo día).
  function withDay(original, day) {
    const [y, m, d] = String(day).split('-').map(Number);
    if (!y || !m || !d) return null;
    const base = new Date(original);
    const out = Number.isNaN(base.getTime()) ? new Date() : base;
    out.setFullYear(y, m - 1, d);
    return out.toISOString();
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
          // Al soltar una carta arrastrada no se abre.
          if (suppressClickKey === key) { suppressClickKey = null; return; }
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
        placement: card.placement || null,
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
    if (view !== state.view) stopVideos();
    state.view = view;
    $('cardDetails').hidden = view !== 'details';
    $('cardComposer').hidden = view !== 'composer';
    $('cardIndex').hidden = view !== 'index';
    $('adminPanel').hidden = view !== 'admin';
    $('cardPanel').setAttribute('aria-label', view === 'index' ? 'Índice de cartas' : view === 'admin' ? 'Panel de administración' : view === 'composer' ? 'Editor de carta' : 'Carta seleccionada');
  }

  function stopVideos() {
    ['cardVideo', 'videoPreview'].forEach((id) => { const video = $(id); if (video && !video.paused) video.pause(); });
  }

  function closeDrawer() {
    stopVideos();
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
    const name = card.author_name || (isOwner ? state.myName : '');
    if (name) return `Escrita por ${name}${isOwner ? ' (tú)' : ''}`;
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
    const video = $('cardVideo');
    const showVideo = !!card.image_url && !!card.is_video;
    const showImage = !!card.image_url && !card.is_video;
    if (showImage) {
      if (img.getAttribute('src') !== card.image_url) img.src = card.image_url;
      img.hidden = false;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
    }
    if (showVideo) {
      if (video.getAttribute('src') !== card.image_url) { video.pause(); video.src = card.image_url; }
      video.hidden = false;
    } else if (video.getAttribute('src')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
    } else {
      video.hidden = true;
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
    const showHeaders = zoneList().some((z) => z.zone !== 'near');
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

  function setPreview(src, isVideo = false) {
    const preview = $('imagePreview');
    const video = $('videoPreview');
    if (src && !isVideo) {
      preview.src = src;
      preview.hidden = false;
    } else {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    if (src && isVideo) {
      if (video.getAttribute('src') !== src) video.src = src;
      video.hidden = false;
    } else {
      video.pause();
      if (video.getAttribute('src')) { video.removeAttribute('src'); video.load(); }
      video.hidden = true;
    }
  }
  const isVideoFile = (file) => !!file && (String(file.type).startsWith('video/') || /\.(mp4|m4v|mov|webm)$/i.test(file.name || ''));
  const MAX_VIDEO_MB = 50;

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
    const kept = card?.is_video ? 'Video actual guardado' : 'Foto actual guardada';
    $('cardImageName').textContent = file ? file.name : keeping ? kept : 'Nada elegido';
    $('cardImageButton').textContent = file || keeping ? 'Cambiar foto o video' : 'Elegir foto o video';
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
      setPreview(card.image_url || null, !!card.is_video);
      updateNoteCount();
    }
    updateFileName();
    // La firma solo aparece al escribir una carta propia.
    const signs = !card || card.author_id === state.user?.id;
    $('signField').hidden = !signs;
    $('signName').value = signs ? (state.myName || '') : '';
    const admin = state.role === 'admin';
    $('adminFields').hidden = !admin;
    if (admin) {
      $('placeZone').value = pinnedZone(card) || 'auto';
      $('cardDate').value = toDateInput(card ? card.created_at : new Date());
    }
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
    if (state.role === 'admin') {
      // Solo se envía lo que cambió, para no tocar lo que no hace falta.
      const zone = $('placeZone').value;
      if (zone !== (pinnedZone(editing) || 'auto')) content.placement = zone === 'auto' ? null : { zone };
      const day = $('cardDate').value;
      if (day && day !== toDateInput(editing ? editing.created_at : new Date())) {
        const when = withDay(editing ? editing.created_at : new Date().toISOString(), day);
        if (when) content.created_at = when;
      }
    }
    const signName = $('signField').hidden ? '' : $('signName').value.replace(/\s+/g, ' ').trim();
    if (!$('signField').hidden && !signName && !state.myName) {
      say('actionMessage', 'Escribe tu nombre para firmar la carta.', true);
      return;
    }
    setBusy(true);
    say('actionMessage', isVideoFile(file)
      ? `Subiendo el video (${Math.max(1, Math.round(file.size / 1048576))} MB)… puede tardar un poco, no cierres la página.`
      : mode === 'new' ? 'Guardando tu carta en la órbita…' : 'Guardando los cambios…');
    try {
      if (signName && signName !== state.myName) {
        try {
          await handlers.setName(signName);
          state.myName = signName.slice(0, 40);
        } catch (error) {
          toast(error?.message || 'No se pudo guardar tu nombre; la carta se guarda igual.');
        }
      }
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


  /* ---------- Panel de administración (solo la cuenta administradora) ---------- */
  let adminTab = 'cards';
  const ZONE_LABELS = { auto: 'Automático', near: 'Cerca de Saturno', belt: 'Cinturón de cartas', constellation: 'Constelaciones' };
  const ADMIN_LIMIT = 120;

  function openAdmin(tab = adminTab) {
    if (state.role !== 'admin') return;
    state.composing = null;
    disarmRemove();
    setMoveMode(false);
    showView('admin');
    $('panelEyebrow').textContent = 'ADMINISTRACIÓN';
    switchAdminTab(tab);
    openDrawer();
    $('cardPanel').querySelector('.drawer-body').scrollTop = 0;
  }

  function switchAdminTab(tab) {
    adminTab = tab;
    $('tabCards').classList.toggle('active', tab === 'cards');
    $('tabAccounts').classList.toggle('active', tab === 'accounts');
    $('tabCards').setAttribute('aria-selected', String(tab === 'cards'));
    $('tabAccounts').setAttribute('aria-selected', String(tab === 'accounts'));
    $('adminCardsPane').hidden = tab !== 'cards';
    $('adminAccountsPane').hidden = tab !== 'accounts';
    if (tab === 'cards') renderAdminCards();
    else loadMembers();
  }

  function zoneSelect(card) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Espacio de «${card.name}»`);
    const current = pinnedZone(card) || 'auto';
    for (const [value, label] of Object.entries(ZONE_LABELS)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value === 'auto' ? 'Automático' : label;
      select.appendChild(option);
    }
    if (current === 'constellation' && isFreeStar(card)) {
      const option = document.createElement('option');
      option.value = 'free';
      option.textContent = 'Cielo lejano (movida a mano)';
      select.appendChild(option);
      select.value = 'free';
    } else {
      select.value = current;
    }
    return select;
  }

  async function adminPatch(card, fields, done) {
    say('adminMessage', 'Guardando…');
    try {
      await handlers.patch(card, fields);
      say('adminMessage', done);
    } catch (error) {
      say('adminMessage', error?.message || 'No se pudo guardar el cambio.', true);
      renderAdminCards();
    }
  }

  function renderAdminCards() {
    const list = $('adminCards');
    const scroll = $('cardPanel').querySelector('.drawer-body').scrollTop;
    const query = normalize($('adminSearch').value.trim());
    list.textContent = '';
    const matches = [];
    for (let index = state.cards.length - 1; index >= 0; index--) {
      const card = state.cards[index];
      if (card.demo) continue;
      if (query && !normalize(`${card.name} ${card.note} ${card.tag}`).includes(query)) continue;
      matches.push(index);
    }
    for (const index of matches.slice(0, ADMIN_LIMIT)) {
      const card = state.cards[index];
      const item = document.createElement('li');
      item.className = 'admin-item';
      item.dataset.id = String(card.id);
      const head = document.createElement('div');
      head.className = 'admin-item-head';
      const glyph = document.createElement('span');
      glyph.className = `index-glyph ${isStar(card) ? 'type-star' : 'type-moon'}`;
      glyph.style.setProperty('--body', safeColor(card.color));
      glyph.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'index-text';
      const name = document.createElement('strong');
      name.textContent = card.name;
      const meta = document.createElement('small');
      meta.textContent = `${zoneName(zoneOf(index))} · ${ownerText(card)}`;
      text.append(name, meta);
      head.append(glyph, text);

      const controls = document.createElement('div');
      controls.className = 'admin-item-controls';
      const zone = zoneSelect(card);
      zone.addEventListener('change', () => {
        if (zone.value === 'free') return;
        const placement = zone.value === 'auto' ? null : { zone: zone.value };
        adminPatch(card, { placement }, `«${card.name}» ahora está en: ${ZONE_LABELS[zone.value]}.`);
      });
      const date = document.createElement('input');
      date.type = 'date';
      date.value = toDateInput(card.created_at);
      date.setAttribute('aria-label', `Fecha de «${card.name}»`);
      date.addEventListener('change', () => {
        const when = withDay(card.created_at, date.value);
        if (when) adminPatch(card, { created_at: when }, `Fecha de «${card.name}» cambiada a ${formatDate(when)}.`);
      });
      const actions = document.createElement('div');
      actions.className = 'admin-item-actions';
      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'mini-button';
      view.textContent = 'Ver';
      view.addEventListener('click', () => select(state.cards.indexOf(card)));
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'mini-button';
      edit.textContent = 'Editar';
      edit.addEventListener('click', () => {
        state.selected = state.cards.indexOf(card);
        openComposer('edit');
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'mini-button danger';
      remove.textContent = 'Borrar';
      let armed = null;
      remove.addEventListener('click', async () => {
        if (!armed) {
          remove.textContent = '¿Seguro? Toca otra vez';
          remove.classList.add('armed');
          armed = setTimeout(() => { armed = null; remove.textContent = 'Borrar'; remove.classList.remove('armed'); }, 4000);
          return;
        }
        clearTimeout(armed);
        remove.disabled = true;
        say('adminMessage', `Quitando «${card.name}» del cielo…`);
        try {
          await handlers.remove(card);
          say('adminMessage', `«${card.name}» se quitó del cielo.`);
        } catch (error) {
          remove.disabled = false;
          say('adminMessage', error?.message || 'No se pudo borrar la carta.', true);
        }
      });
      actions.append(view, edit, remove);
      controls.append(zone, date, actions);
      item.append(head, controls);
      list.appendChild(item);
    }
    const hidden = matches.length - Math.min(matches.length, ADMIN_LIMIT);
    $('adminMore').hidden = matches.length > 0 && !hidden;
    $('adminMore').textContent = !matches.length
      ? (query ? 'No hay cartas con ese texto.' : 'Todavía no hay cartas.')
      : `Se muestran las ${ADMIN_LIMIT} más nuevas. Busca por nombre para encontrar las otras ${hidden}.`;
    $('cardPanel').querySelector('.drawer-body').scrollTop = scroll;
  }

  const ROLE_LABELS = { admin: 'Administración', partner: 'Cuenta de ella' };
  const STATUS_LABELS = { activa: 'Activa', 'sin confirmar': 'Falta confirmar su correo', pendiente: 'Habilitada · aún no crea su cuenta' };

  async function loadMembers() {
    const list = $('adminMembers');
    say('membersMessage', 'Cargando cuentas…');
    try {
      const members = await handlers.members();
      list.textContent = '';
      for (const member of members) {
        const item = document.createElement('li');
        item.className = 'admin-item member-item';
        const text = document.createElement('span');
        text.className = 'index-text';
        const email = document.createElement('strong');
        email.textContent = member.email;
        const meta = document.createElement('small');
        meta.textContent = `${ROLE_LABELS[member.role] || member.role} · ${STATUS_LABELS[member.status] || member.status}`;
        text.append(email, meta);
        item.appendChild(text);
        if (member.role === 'partner') {
          const revoke = document.createElement('button');
          revoke.type = 'button';
          revoke.className = 'mini-button danger';
          revoke.textContent = 'Quitar acceso';
          let armed = null;
          revoke.addEventListener('click', async () => {
            if (!armed) {
              revoke.textContent = '¿Seguro? Toca otra vez';
              revoke.classList.add('armed');
              armed = setTimeout(() => { armed = null; revoke.textContent = 'Quitar acceso'; revoke.classList.remove('armed'); }, 4000);
              return;
            }
            clearTimeout(armed);
            revoke.disabled = true;
            try {
              await handlers.revoke(member.email);
              await loadMembers();
              say('membersMessage', `${member.email} ya no puede entrar. Sus cartas siguen en el cielo.`);
            } catch (error) {
              revoke.disabled = false;
              say('membersMessage', error?.message || 'No se pudo quitar ese acceso.', true);
            }
          });
          item.appendChild(revoke);
        }
        list.appendChild(item);
      }
      say('membersMessage', members.length ? '' : 'Todavía no hay cuentas.');
    } catch (error) {
      say('membersMessage', error?.message || 'No se pudieron cargar las cuentas.', true);
    }
  }

  async function inviteEmail(event) {
    event.preventDefault();
    const email = $('inviteEmail').value.trim().toLowerCase();
    if (!email) return;
    $('inviteSubmit').disabled = true;
    say('inviteMessage', 'Habilitando…');
    try {
      await handlers.invite(email);
      $('inviteEmail').value = '';
      say('inviteMessage', 'Correo habilitado. Si esa persona ya tenía cuenta, ya puede entrar; si no, puede crearla con su correo.');
      loadMembers();
    } catch (error) {
      say('inviteMessage', error?.message || 'No se pudo habilitar ese correo.', true);
    } finally {
      $('inviteSubmit').disabled = false;
    }
  }

  /* ---------- Mover cartas a mano (solo administración, en el cielo 3D) ---------- */
  state.moveMode = false;
  const ZONE_DROP = { near: 'CERCA DE SATURNO', belt: 'CINTURÓN DE CARTAS', constellation: 'CIELO LEJANO' };
  let drag = null;

  function syncMoveButton() {
    $('moveMode').hidden = !(state.role === 'admin' && renderer3d);
  }

  function setMoveMode(on) {
    on = !!on && state.role === 'admin' && !!renderer3d;
    if (on === state.moveMode) return;
    state.moveMode = on;
    if (on && drawerIsOpen()) closeDrawer();
    document.body.classList.toggle('move-mode', on);
    $('moveMode').setAttribute('aria-pressed', String(on));
    $('moveBanner').hidden = !on;
    $('dragZone').hidden = true;
    renderer3d?.setMoveMode(on);
  }

  function cardByKey(key) {
    const at = state.cards.findIndex((c, i) => keyOf(c, i) === key);
    return at >= 0 ? state.cards[at] : null;
  }

  function startCardDrag(event) {
    if (!state.moveMode || !renderer3d || event.button > 0) return;
    const el = event.target.closest?.('.celestial-card');
    if (!el) return;
    drag = { key: el.dataset.key, el, x: event.clientX, y: event.clientY, moving: false, pointer: event.pointerId };
    try { el.setPointerCapture(event.pointerId); } catch { /* sin captura */ }
  }

  function moveCardDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      const card = cardByKey(drag.key);
      if (!card || card.demo) {
        toast('Las cartas de ejemplo no se pueden mover.');
        drag = null;
        return;
      }
      drag.moving = renderer3d.beginDrag(drag.key);
      if (!drag.moving) { drag = null; return; }
      drag.el.classList.add('dragging');
    }
    event.preventDefault();
    const info = renderer3d.dragTo(event.clientX, event.clientY);
    const label = $('dragZone');
    if (info) {
      label.textContent = ZONE_DROP[info.zone] || '';
      label.style.transform = `translate(${Math.round(event.clientX + 16)}px, ${Math.round(event.clientY - 34)}px)`;
      label.hidden = false;
    }
  }

  async function endCardDrag(event) {
    if (!drag || (event && event.pointerId !== drag.pointer)) return;
    const { key, el, moving } = drag;
    drag = null;
    $('dragZone').hidden = true;
    el.classList.remove('dragging');
    if (!moving) return;
    if (event?.type === 'pointercancel') {
      renderer3d?.endDrag();
      renderer3d?.releaseDrag(key);
      return;
    }
    suppressClickKey = key;
    setTimeout(() => { if (suppressClickKey === key) suppressClickKey = null; }, 400);
    const placement = renderer3d?.endDrag();
    const card = cardByKey(key);
    if (!placement || !card) { renderer3d?.releaseDrag(key); return; }
    try {
      await handlers.patch(card, { placement });
      toast(`«${card.name}» se quedó en: ${ZONE_DROP[placement.zone].toLowerCase()}.`);
    } catch (error) {
      renderer3d?.releaseDrag(key);
      toast(error?.message || 'No se pudo guardar el lugar de la carta.');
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
    if (drawerIsOpen() && state.view === 'admin' && adminTab === 'cards') renderAdminCards();
    renderBodies();
  }

  function syncAccountName() {
    const email = state.user?.email || '';
    $('signedEmail').textContent = state.myName || email;
    $('signedEmail').title = state.myName ? `${state.myName} · ${email}` : email;
  }

  // Nombre con el que firma esta cuenta.
  function setProfile(name) {
    const next = name || null;
    if (next === state.myName) return;
    state.myName = next;
    syncAccountName();
  }

  function setSession(session) {
    const previousUser = state.user?.id;
    state.user = session?.user || null;
    state.role = session?.role || null;
    if (state.user?.id !== previousUser) loadSeen();
    const signedIn = !!state.user;
    document.body.classList.toggle('signed-in', signedIn);
    if (state.user?.id !== previousUser) state.myName = null;
    syncAccountName();
    $('roleLabel').textContent = state.role === 'admin' ? 'ADMINISTRACIÓN' : signedIn ? 'CUENTA COMPARTIDA' : '';
    $('partnerPreview').hidden = state.role !== 'admin';
    $('openAdmin').hidden = state.role !== 'admin';
    syncMoveButton();
    if (state.role !== 'admin') {
      setMoveMode(false);
      if (state.view === 'admin') closeDrawer();
    }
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
    syncMoveButton();
    document.body.classList.add('three-ready');
    $('moons').style.transform = '';
    api.setMotion(motionOn);
    api.setDrawerOpen(drawerIsOpen());
    api.setShowcase(!state.user);
    renderBodies();
  }

  function detachRenderer() {
    setMoveMode(false);
    renderer3d = null;
    syncMoveButton();
    document.body.classList.remove('three-ready');
    renderBodies();
  }

  /* ---------- Eventos ---------- */
  $('newCard').addEventListener('click', () => openComposer('new'));
  $('openAdmin').addEventListener('click', () => openAdmin());
  $('tabCards').addEventListener('click', () => switchAdminTab('cards'));
  $('tabAccounts').addEventListener('click', () => switchAdminTab('accounts'));
  $('adminSearch').addEventListener('input', renderAdminCards);
  $('inviteForm').addEventListener('submit', inviteEmail);
  $('moveMode').addEventListener('click', () => setMoveMode(!state.moveMode));
  $('moveDone').addEventListener('click', () => setMoveMode(false));
  $('moons').addEventListener('pointerdown', startCardDrag);
  $('moons').addEventListener('pointermove', moveCardDrag);
  $('moons').addEventListener('pointerup', endCardDrag);
  $('moons').addEventListener('pointercancel', endCardDrag);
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
    say('actionMessage', '');
    if (file) {
      previewUrl = URL.createObjectURL(file);
      setPreview(previewUrl, isVideoFile(file));
      $('removeImage').checked = false;
      if (isVideoFile(file) && file.size > MAX_VIDEO_MB * 1048576) {
        say('actionMessage', `Ese video pesa ${(file.size / 1048576).toFixed(0)} MB y el máximo es ${MAX_VIDEO_MB} MB. Prueba con uno más corto.`, true);
      }
    } else {
      const card = state.composing === 'edit' ? state.cards[state.selected] : null;
      setPreview(card?.image_url || null, !!card?.is_video);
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
      setPreview(card?.image_url || null, !!card?.is_video);
    }
    updateFileName();
  });
  $('cardArtwork').addEventListener('error', () => { $('cardArtwork').hidden = true; });
  $('cardVideo').addEventListener('error', () => { if ($('cardVideo').getAttribute('src')) $('cardVideo').hidden = true; });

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
      if (state.moveMode) setMoveMode(false);
      else if (!$('partnerModal').hidden) closePreview();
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
    setProfile,
    setStatus,
    toast,
    attachRenderer,
    detachRenderer,
    getState: () => state,
  };

  renderBodies();
})();
