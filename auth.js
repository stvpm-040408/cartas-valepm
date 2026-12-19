/* Cuentas y cartas compartidas de Órbita de afecto (Supabase). */
(() => {
  'use strict';

  const PROJECT_URL = 'https://fzfqsxryczvvvjkdqxdn.supabase.co';
  const PUBLISHABLE_KEY = 'sb_publishable_Tkpa7az8S1zl0wkfEEFwZA_XptxOR6n';
  const BUCKET = 'orbit-letters';
  const SIGNED_URL_SECONDS = 6 * 60 * 60;
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  const MAX_INPUT_BYTES = 40 * 1024 * 1024;
  // Videos: hasta 50 MB (el máximo por archivo del plan gratuito de Supabase).
  const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
  const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
  const VIDEO_BY_EXTENSION = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
  const isVideoPath = (path) => /\.(mp4|mov|webm)$/i.test(String(path || ''));
  const $ = (id) => document.getElementById(id);
  const ui = window.OrbitUI;

  // Lee los datos del enlace de correo antes de que Supabase limpie la dirección.
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const queryParams = new URLSearchParams(location.search);
  const arrivedForRecovery = hashParams.get('type') === 'recovery' || queryParams.get('type') === 'recovery';
  const redirectErrorCode = hashParams.get('error_code') || queryParams.get('error_code');
  const redirectError = hashParams.get('error_description') || queryParams.get('error_description');
  const initialMode = queryParams.get('modo') === 'registro' ? 'signup' : 'login';

  let client = null;
  let user = null;
  let role = null;
  let channel = null;
  let mode = 'login';
  let busy = false;
  let opening = null;
  let loadSeq = 0;
  let latestLoad = Promise.resolve();
  let reloadTimer = null;
  let refreshTimer = null;
  let hiddenAt = 0;
  let realtimeLost = false;
  const signedUrls = new Map();

  /* ---------- Mensajes ---------- */
  const SETUP_TEXT = 'La lista de cuentas necesita un paso opcional en Supabase (archivo supabase/admin.sql). Todo lo demás ya funciona solo, y “Habilitar acceso” también.';

  function message(text, bad = false) {
    const node = $('authMessage');
    node.textContent = text || '';
    node.classList.toggle('error', !!bad);
  }

  function friendly(error, fallback) {
    const raw = String(error?.message || error || '').trim();
    const text = raw.toLowerCase();
    if (!raw) return fallback;
    if (text.includes('invalid login credentials')) return 'Correo o contraseña incorrectos.';
    if (text.includes('email not confirmed')) return 'Tu correo todavía no está confirmado. Toca “Reenviar correo de confirmación”, abre el enlace que te llega (mira también en spam) y vuelve a entrar.';
    if (text.includes('user already registered')) return 'Ese correo ya tiene una cuenta. Inicia sesión o cambia tu contraseña.';
    if (text.includes('password should be') || text.includes('password is too short')) return 'La contraseña es muy corta: usa al menos 10 caracteres.';
    if (text.includes('should be different')) return 'La contraseña nueva debe ser distinta a la anterior.';
    if (text.includes('rate limit') || text.includes('for security purposes') || text.includes('too many')) return 'Demasiados intentos seguidos. Espera un minuto y vuelve a intentarlo.';
    if (text.includes('failed to fetch') || text.includes('networkerror') || text.includes('network request failed') || text.includes('load failed')) return 'No hay conexión con la órbita. Revisa tu internet e inténtalo de nuevo.';
    if (text.includes('jwt expired') || text.includes('session') && text.includes('missing')) return 'Tu sesión expiró. Vuelve a iniciar sesión.';
    if ((text.includes('orbit_admin_members') || text.includes('orbit_revoke_partner')) && (text.includes('schema cache') || text.includes('could not find') || text.includes('does not exist'))) return SETUP_TEXT;
    if (text.includes('row-level security') || text.includes('permission denied')) return 'No tienes permiso para hacer eso.';
    if (text.includes('payload too large') || text.includes('exceeded the maximum')) return 'El archivo es demasiado grande. Prueba con una foto de menos de 8 MB o un video de menos de 50 MB.';
    if (text.includes('invalid email') || text.includes('unable to validate email')) return 'Escribe un correo válido.';
    return raw || fallback;
  }

  function linkErrorText(code) {
    if (code === 'otp_expired') return 'Ese enlace ya venció o ya se usó. Pide uno nuevo con “Cambiar contraseña”.';
    return redirectError ? `El enlace no funcionó: ${redirectError}` : 'El enlace no funcionó. Pide uno nuevo.';
  }

  /* ---------- Pantalla de acceso ---------- */
  function showGate() {
    $('authGate').hidden = false;
    document.body.classList.remove('booting');
  }

  function hideGate() {
    $('authGate').hidden = true;
    document.body.classList.remove('booting');
  }

  function setMode(next) {
    mode = next;
    const signup = mode === 'signup';
    const recovery = mode === 'recovery';
    $('authTitle').textContent = recovery ? 'Elige una contraseña nueva' : signup ? 'Crea tu acceso' : 'Un espacio de dos';
    $('authCopy').textContent = recovery
      ? 'Escribe la nueva contraseña para volver a entrar a nuestra órbita.'
      : signup
        ? 'Usa el correo que habilitó la persona administradora y crea tu propia contraseña.'
        : 'Entra con tu correo y contraseña para ver y crear cartas juntos.';
    $('authSubmit').textContent = recovery ? 'Guardar contraseña nueva' : signup ? 'Crear mi cuenta' : 'Entrar a nuestra órbita';
    $('authSwitch').textContent = signup ? 'Ya tengo cuenta · Iniciar sesión' : 'Crear una cuenta';
    $('authSwitch').hidden = recovery;
    $('forgotPassword').hidden = signup || recovery;
    $('authEmail').hidden = recovery;
    $('authEmail').required = !recovery;
    const password = $('authPassword');
    password.placeholder = recovery ? 'Nueva contraseña (mínimo 10 caracteres)' : signup ? 'Crea una contraseña (mínimo 10 caracteres)' : 'Tu contraseña';
    password.autocomplete = signup || recovery ? 'new-password' : 'current-password';
    if (signup || recovery) password.minLength = 10;
    else password.removeAttribute('minlength');
    message('');
    showResend(null);
  }

  // Si el correo no está confirmado, se puede pedir otro enlace desde aquí mismo.
  let resendEmail = null;
  function showResend(email) {
    resendEmail = email || null;
    $('resendConfirm').hidden = !resendEmail;
  }

  function setFormDisabled(disabled) {
    ['authSubmit', 'authSwitch', 'forgotPassword'].forEach((id) => { $(id).disabled = disabled; });
  }

  /* ---------- Imágenes ---------- */
  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo leer esa imagen.')); };
      img.src = url;
    });
  }

  // Reduce las fotos grandes del celular antes de subirlas (más rápido y sin pasar de 8 MB).
  async function prepareImage(file) {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) throw new Error('Elige una imagen JPG, PNG, WebP o GIF.');
    if (file.size > MAX_INPUT_BYTES) throw new Error('Esa imagen es demasiado pesada. Elige una de menos de 40 MB.');
    if (file.type === 'image/gif' || file.size <= 1.5 * 1024 * 1024) {
      if (file.size > MAX_IMAGE_BYTES) throw new Error('La imagen debe pesar menos de 8 MB.');
      return file;
    }
    try {
      const img = await loadImage(file);
      const scale = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const toBlob = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      let blob = file.type === 'image/jpeg' ? null : await toBlob('image/webp', 0.86);
      if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.86);
      if (blob && blob.size < file.size) {
        const extension = blob.type === 'image/webp' ? 'webp' : 'jpg';
        return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'foto'}.${extension}`, { type: blob.type });
      }
    } catch (error) {
      console.warn('[Órbita] No se pudo optimizar la imagen; se sube la original.', error);
    }
    if (file.size > MAX_IMAGE_BYTES) throw new Error('La imagen debe pesar menos de 8 MB.');
    return file;
  }

  // Tipo real del video (algunos celulares no lo dicen; se toma de la extensión).
  function videoType(file) {
    if (VIDEO_TYPES[file.type]) return file.type;
    const extension = String(file.name || '').split('.').pop().toLowerCase();
    if ((!file.type || file.type === 'application/octet-stream' || file.type.startsWith('video/')) && VIDEO_BY_EXTENSION[extension]) return VIDEO_BY_EXTENSION[extension];
    return null;
  }
  const looksLikeVideo = (file) => !!file && (String(file.type).startsWith('video/') || /\.(mp4|m4v|mov|webm)$/i.test(String(file.name || '')));

  function videoSetupText() {
    return role === 'admin'
      ? 'Para subir videos falta un ajuste en Supabase (se hace una sola vez). Mira las instrucciones que te dejé y vuelve a intentarlo.'
      : 'Los videos todavía no están activados. Pídele a la persona administradora que los active.';
  }

  async function uploadVideo(file) {
    const type = videoType(file);
    if (!type) throw new Error('Ese formato de video no se puede subir. Usa un video MP4, MOV o WebM.');
    if (file.size > MAX_VIDEO_BYTES) throw new Error(`Ese video pesa ${(file.size / 1048576).toFixed(0)} MB y el máximo es 50 MB. Prueba con uno más corto.`);
    const path = `${user.id}/${newId()}.${VIDEO_TYPES[type]}`;
    const { error } = await client.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: type, cacheControl: '3600' });
    if (error) {
      const text = String(error.message || error.error || '').toLowerCase();
      const status = String(error.statusCode || error.status || '');
      if (text.includes('mime type') || text.includes('exceeded the maximum') || text.includes('payload too large') || status === '413' || status === '415') throw new Error(videoSetupText());
      throw new Error(friendly(error, 'No se pudo subir el video.'));
    }
    return path;
  }

  async function uploadImage(file) {
    if (!file) return null;
    if (looksLikeVideo(file)) return uploadVideo(file);
    const ready = await prepareImage(file);
    const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[ready.type] || 'jpg';
    const path = `${user.id}/${newId()}.${extension}`;
    const { error } = await client.storage.from(BUCKET).upload(path, ready, { upsert: false, contentType: ready.type, cacheControl: '3600' });
    if (error) throw new Error(friendly(error, 'No se pudo subir la imagen.'));
    return path;
  }

  async function removeImages(paths) {
    const list = paths.filter(Boolean);
    if (!list.length) return;
    try {
      await client.storage.from(BUCKET).remove(list);
      list.forEach((path) => signedUrls.delete(path));
    } catch (error) {
      console.warn('[Órbita] No se pudo borrar una imagen antigua.', error);
    }
  }

  async function withImages(cards) {
    const now = Date.now();
    const needed = [...new Set(cards.map((card) => card.image_path).filter((path) => path && !(signedUrls.get(path)?.expires > now + 15 * 60 * 1000)))];
    // En tandas de 200 para que muchas fotos no hagan una petición demasiado grande.
    for (let i = 0; i < needed.length; i += 200) {
      const { data, error } = await client.storage.from(BUCKET).createSignedUrls(needed.slice(i, i + 200), SIGNED_URL_SECONDS);
      if (error) console.warn('[Órbita] No se pudieron preparar las imágenes.', error);
      (data || []).forEach((item) => {
        if (item?.signedUrl && item.path) signedUrls.set(item.path, { url: item.signedUrl, expires: now + SIGNED_URL_SECONDS * 1000 });
      });
    }
    return cards.map((card) => ({ ...card, image_url: card.image_path ? signedUrls.get(card.image_path)?.url || '' : '', is_video: isVideoPath(card.image_path) }));
  }

  /* ---------- Lugar de cada carta (elegido o movido por administración) ----------
     Se guarda en una fila de ajuste de la misma tabla orbit_cards (etiqueta "orbita:lugar"), con las
     reglas que ya existen: administración puede crearla y cambiarla y las dos la leen. Así funciona
     solo, sin pegar nada en Supabase, y le llega a la otra cuenta en tiempo real. Estas filas nunca
     se muestran como cartas. */
  const PLACE_TAG = 'orbita:lugar';
  const PROFILE_TAG = 'orbita:perfil';
  let placeRows = new Map(); // id de la carta -> { rowId, placement }
  let profileRows = new Map(); // id de la cuenta -> { rowId, name, row }
  let profileTried = null; // cuenta a la que ya se le creó su nombre en esta visita

  // Nombre con el que firma cada cuenta la primera vez (después cada quien lo cambia al escribir).
  const KNOWN_NAMES = { 'samuelt5387@gmail.com': 'Samuel', 'perezmartinezvaleria068@gmail.com': 'Valeria' };
  function defaultName(email) {
    const address = String(email || '').toLowerCase();
    if (KNOWN_NAMES[address]) return KNOWN_NAMES[address];
    const word = address.split('@')[0].replace(/[\d._+-]+/g, ' ').trim().split(/\s+/)[0] || 'Alguien';
    return (word.charAt(0).toUpperCase() + word.slice(1)).slice(0, 40);
  }
  const cleanName = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 40);

  function parseProfileRow(row) {
    try {
      const name = cleanName(JSON.parse(row.note)?.name);
      if (name) return name;
    } catch { /* fila dañada: se ignora */ }
    return null;
  }

  function parsePlaceRow(row) {
    try {
      const data = JSON.parse(row.note);
      if (data && (typeof data.card === 'string' || typeof data.card === 'number') && data.place && typeof data.place === 'object') {
        return { cardId: String(data.card), placement: data.place };
      }
    } catch { /* fila de ajuste dañada: se ignora */ }
    return null;
  }

  // Separa las cartas de las filas de ajuste y aplica a cada carta su lugar guardado.
  function splitPlaceRows(rows) {
    const cards = [];
    const places = new Map();
    const stale = [];
    const names = new Map();
    const staleOwn = [];
    for (const row of rows) {
      if (row.tag === PROFILE_TAG) {
        // Nombre de la cuenta que escribió la fila (las reglas solo dejan crear filas a nombre propio).
        const name = parseProfileRow(row);
        const key = String(row.author_id);
        const previous = names.get(key);
        if (!name) { staleOwn.push(row); continue; }
        if (!previous) names.set(key, { rowId: row.id, name, row });
        else {
          const newer = String(row.updated_at || '') > String(previous.row.updated_at || '');
          staleOwn.push(newer ? previous.row : row);
          if (newer) names.set(key, { rowId: row.id, name, row });
        }
        continue;
      }
      if (row.tag !== PLACE_TAG) { cards.push(row); continue; }
      const parsed = parsePlaceRow(row);
      if (!parsed) { stale.push(row); continue; }
      const previous = places.get(parsed.cardId);
      if (!previous) places.set(parsed.cardId, { rowId: row.id, placement: parsed.placement, row });
      else {
        // Si quedaron dos para la misma carta, vale la más reciente.
        const newer = String(row.updated_at || '') > String(previous.row.updated_at || '');
        stale.push(newer ? previous.row : row);
        if (newer) places.set(parsed.cardId, { rowId: row.id, placement: parsed.placement, row });
      }
    }
    const ids = new Set(cards.map((card) => String(card.id)));
    for (const [cardId, entry] of places) {
      if (!ids.has(cardId)) { stale.push(entry.row); places.delete(cardId); }
    }
    for (const card of cards) {
      card.placement = places.get(String(card.id))?.placement || null;
      card.author_name = names.get(String(card.author_id))?.name || null;
    }
    placeRows = places;
    profileRows = names;
    ui.setProfile?.(names.get(String(user?.id))?.name || null);
    // Cada cuenta limpia sus propios nombres repetidos.
    staleOwn.forEach((row) => {
      if (row.author_id === user?.id) client.from('orbit_cards').delete().eq('id', row.id).then(() => {}, () => {});
    });
    // La cuenta administradora limpia ajustes viejos (de cartas que ya no existen).
    if (role === 'admin' && stale.length) {
      stale.forEach((row) => {
        if (row.author_id === user?.id) client.from('orbit_cards').delete().eq('id', row.id).then(() => {}, () => {});
      });
    }
    return cards;
  }

  async function savePlacement(cardId, placement) {
    const key = String(cardId);
    const existing = placeRows.get(key);
    if (!placement) {
      if (!existing) return;
      const { error } = await client.from('orbit_cards').delete().eq('id', existing.rowId).select('id');
      if (error) throw new Error(friendly(error, 'No se pudo devolver la carta al reparto automático.'));
      placeRows.delete(key);
      return;
    }
    const note = JSON.stringify({ card: key, place: placement });
    if (existing) {
      const { data, error } = await client.from('orbit_cards').update({ note, updated_at: new Date().toISOString() }).eq('id', existing.rowId).select('id');
      if (error) throw new Error(friendly(error, 'No se pudo guardar el lugar de la carta.'));
      if (data?.length) { placeRows.set(key, { ...existing, placement }); return; }
      // La fila ya no existía: se crea de nuevo.
    }
    const { data, error } = await client.from('orbit_cards').insert({
      author_id: user.id,
      name: 'Ajuste del cielo',
      note,
      tag: PLACE_TAG,
      color: '#000000',
      body_type: 'star',
      image_path: null,
    }).select('id').single();
    if (error) throw new Error(friendly(error, 'No se pudo guardar el lugar de la carta.'));
    placeRows.set(key, { rowId: data.id, placement, row: { id: data.id, author_id: user.id } });
  }

  async function saveName(value) {
    const name = cleanName(value);
    if (!name) throw new Error('Escribe tu nombre para firmar tus cartas.');
    const key = String(user.id);
    const existing = profileRows.get(key);
    const note = JSON.stringify({ name });
    if (existing) {
      const { data, error } = await client.from('orbit_cards').update({ note, updated_at: new Date().toISOString() }).eq('id', existing.rowId).select('id');
      if (error) throw new Error(friendly(error, 'No se pudo guardar tu nombre.'));
      if (data?.length) { profileRows.set(key, { ...existing, name }); return; }
    }
    const { data, error } = await client.from('orbit_cards').insert({
      author_id: user.id,
      name: 'Perfil',
      note,
      tag: PROFILE_TAG,
      color: '#000000',
      body_type: 'star',
      image_path: null,
    }).select('id').single();
    if (error) throw new Error(friendly(error, 'No se pudo guardar tu nombre.'));
    profileRows.set(key, { rowId: data.id, name, row: { id: data.id, author_id: user.id } });
  }

  // La primera vez que una cuenta entra, se guarda su nombre para que la otra persona lo vea en sus cartas.
  async function ensureProfile() {
    if (!user || !role || profileTried === user.id || profileRows.has(String(user.id))) return;
    if (new URLSearchParams(location.search).has('ejemplo')) return; // la vista de ejemplo no guarda nada
    profileTried = user.id;
    try {
      await saveName(defaultName(user.email));
      await reload();
    } catch { /* se intentará en la próxima visita */ }
  }

  /* ---------- Cartas ---------- */
  function reload() {
    if (!user) return Promise.resolve();
    const seq = ++loadSeq;
    const run = (async () => {
      // Supabase entrega hasta 1000 filas por petición: se piden por páginas para no perder cartas.
      const PAGE = 1000;
      let rows = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client.from('orbit_cards').select('*')
          .order('created_at', { ascending: true }).order('id', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        rows = rows.concat(data || []);
        if (!data || data.length < PAGE) break;
      }
      const cards = await withImages(splitPlaceRows(rows));
      if (seq === loadSeq && user) {
        ui.setCards(cards);
        if (!profileRows.has(String(user.id))) setTimeout(ensureProfile, 0);
      }
    })();
    latestLoad = run;
    // Si llega una carga más nueva, espera a esa para que la lista quede al día.
    return run.then(() => (seq === loadSeq ? undefined : latestLoad));
  }

  function scheduleReload(delay = 250) {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reload().catch((error) => ui.setStatus(`NO SE PUDO ACTUALIZAR · ${friendly(error, '').toUpperCase()}`.slice(0, 90), 'warn'));
    }, delay);
  }

  function ensureRows(data, text) {
    if (!data || !data.length) throw new Error(text);
  }

  ui.handlers.create = async (input, file) => {
    const { placement, ...content } = input;
    const path = await uploadImage(file);
    const { data, error } = await client.from('orbit_cards').insert({ ...content, author_id: user.id, image_path: path }).select('id').single();
    if (error) {
      await removeImages([path]);
      throw new Error(friendly(error, 'No se pudo guardar la carta.'));
    }
    if (placement && role === 'admin') {
      try { await savePlacement(data.id, placement); } catch (placeError) { ui.toast?.(placeError.message); }
    }
    try { await reload(); } catch { scheduleReload(1000); }
    ui.setStatus('CARTA AÑADIDA PARA LAS DOS', 'ok');
    return data.id;
  };

  ui.handlers.update = async (card, input, { file, removeImage }) => {
    const { placement, ...content } = input;
    const newPath = file ? await uploadImage(file) : null;
    const imagePath = newPath || (removeImage ? null : card.image_path || null);
    const { data, error } = await client
      .from('orbit_cards')
      .update({ ...content, image_path: imagePath, updated_at: new Date().toISOString() })
      .eq('id', card.id)
      .select('id');
    if (error || !data?.length) {
      await removeImages([newPath]);
      if (error) throw new Error(friendly(error, 'No se pudo actualizar la carta.'));
      ensureRows(data, 'No se pudo guardar: puede que ya no exista o que no tengas permiso para editarla.');
    }
    if (card.image_path && card.image_path !== imagePath) await removeImages([card.image_path]);
    if ('placement' in input && role === 'admin') await savePlacement(card.id, placement);
    try { await reload(); } catch { scheduleReload(1000); }
    ui.setStatus('CAMBIOS GUARDADOS PARA LAS DOS', 'ok');
    return card.id;
  };

  ui.handlers.remove = async (card) => {
    const { data, error } = await client.from('orbit_cards').delete().eq('id', card.id).select('id');
    if (error) throw new Error(friendly(error, 'No se pudo retirar la carta.'));
    ensureRows(data, 'No se pudo retirar: puede que ya no exista o que no tengas permiso.');
    await removeImages([card.image_path]);
    if (role === 'admin') await savePlacement(card.id, null).catch(() => {});
    try { await reload(); } catch { scheduleReload(1000); }
    ui.setStatus('CARTA RETIRADA DEL CIELO', 'ok');
  };

  // Nombre con el que firma la cuenta (aparece en todas sus cartas, para las dos).
  ui.handlers.setName = async (value) => {
    if (!user || !role) return;
    await saveName(value);
    try { await reload(); } catch { scheduleReload(1000); }
  };

  // Herramientas de administración: lugar y fecha de una carta, y cuentas.
  ui.handlers.patch = async (card, fields) => {
    if ('created_at' in fields) {
      const { data, error } = await client.from('orbit_cards').update({ created_at: fields.created_at }).eq('id', card.id).select('id');
      if (error) throw new Error(friendly(error, 'No se pudo guardar el cambio.'));
      ensureRows(data, 'No se pudo guardar: puede que la carta ya no exista o que no tengas permiso.');
    }
    if ('placement' in fields) await savePlacement(card.id, fields.placement);
    try { await reload(); } catch { scheduleReload(1000); }
    ui.setStatus('CAMBIO GUARDADO PARA LAS DOS', 'ok');
  };

  ui.handlers.members = async () => {
    const { data, error } = await client.rpc('orbit_admin_members');
    if (error) throw new Error(friendly(error, 'No se pudieron cargar las cuentas.'));
    return Array.isArray(data) ? data : [];
  };

  ui.handlers.invite = async (email) => {
    const { error } = await client.rpc('orbit_invite_partner', { target_email: email });
    if (error) throw new Error(friendly(error, 'No se pudo habilitar ese correo.'));
  };

  ui.handlers.revoke = async (email) => {
    const { error } = await client.rpc('orbit_revoke_partner', { target_email: email });
    if (error) throw new Error(friendly(error, 'No se pudo quitar ese acceso.'));
  };

  /* ---------- Sesión ---------- */
  async function subscribe() {
    if (channel) await client.removeChannel(channel);
    realtimeLost = false;
    channel = client
      .channel('orbit-shared-cards')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orbit_cards' }, () => scheduleReload())
      .subscribe((status) => {
        if (!user) return;
        if (status === 'SUBSCRIBED') {
          ui.setStatus('SINCRONIZADO EN LA ÓRBITA', 'ok');
          if (realtimeLost) scheduleReload(0);
          realtimeLost = false;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          realtimeLost = true;
          ui.setStatus('RECONECTANDO CON LA ÓRBITA…', 'warn');
        }
      });
  }

  function startTimers() {
    clearInterval(refreshTimer);
    // Renueva las fotos y recupera cambios perdidos aunque la página quede abierta horas.
    refreshTimer = setInterval(() => scheduleReload(0), 20 * 60 * 1000);
  }

  function stopTimers() {
    clearInterval(refreshTimer);
    clearTimeout(reloadTimer);
    refreshTimer = null;
    reloadTimer = null;
  }

  function openWorkspace(session) {
    if (!session?.user) return Promise.resolve();
    if (user && role && user.id === session.user.id) return Promise.resolve();
    if (opening) return opening;
    opening = (async () => {
      ui.setStatus('CONECTANDO CON LA ÓRBITA', 'busy');
      const { data, error } = await client.rpc('orbit_member_role');
      if (error) {
        showGate();
        setMode('login');
        message(friendly(error, 'No se pudo comprobar tu acceso. Inténtalo de nuevo.'), true);
        return;
      }
      if (!data) {
        await client.auth.signOut({ scope: 'local' }).catch(() => {});
        showGate();
        setMode('login');
        message('Ese correo todavía no tiene acceso. Pídele a la persona administradora que lo habilite.', true);
        return;
      }
      user = session.user;
      role = data;
      ui.setSession({ user, role });
      hideGate();
      await subscribe();
      startTimers();
      try {
        await reload();
      } catch (loadError) {
        ui.setStatus('NO SE PUDIERON CARGAR LAS CARTAS', 'warn');
        console.warn('[Órbita] Error al cargar las cartas.', loadError);
        scheduleReload(3000);
      }
    })().finally(() => { opening = null; });
    return opening;
  }

  async function closeWorkspace(note, bad = false) {
    const oldChannel = channel;
    channel = null;
    user = null;
    role = null;
    stopTimers();
    ui.setSession(null);
    if (oldChannel) client.removeChannel(oldChannel).catch(() => {});
    showGate();
    setMode('login');
    if (note) message(note, bad);
  }

  function enterRecovery() {
    if (user) {
      const oldChannel = channel;
      channel = null;
      user = null;
      role = null;
      stopTimers();
      ui.setSession(null);
      if (oldChannel) client.removeChannel(oldChannel).catch(() => {});
    }
    showGate();
    setMode('recovery');
    $('authPassword').value = '';
    setTimeout(() => $('authPassword').focus(), 50);
  }

  /* ---------- Arranque ---------- */
  setMode(initialMode);

  if (!window.supabase?.createClient) {
    showGate();
    setFormDisabled(true);
    message('No se pudo cargar la conexión segura. Revisa tu internet y recarga la página.', true);
    ui.setStatus('SIN CONEXIÓN', 'warn');
    return;
  }

  client = window.supabase.createClient(PROJECT_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  client.auth.onAuthStateChange((event, session) => {
    // Diferido: Supabase recomienda no llamar a su API dentro de este aviso.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') enterRecovery();
      else if (event === 'SIGNED_OUT' && user) closeWorkspace('Tu sesión terminó. Vuelve a entrar cuando quieras.');
      else if (event === 'SIGNED_IN' && session && !user && mode !== 'recovery' && !busy && !document.body.classList.contains('booting')) openWorkspace(session);
    }, 0);
  });

  client.auth.getSession().then(({ data }) => {
    const session = data?.session;
    if (redirectErrorCode || redirectError) {
      showGate();
      message(linkErrorText(redirectErrorCode), true);
      if (session && initialMode !== 'signup') openWorkspace(session);
      return;
    }
    if (arrivedForRecovery) {
      if (session) enterRecovery();
      else { showGate(); message('Ese enlace ya no es válido. Pide uno nuevo con “Cambiar contraseña”.', true); }
      return;
    }
    if (initialMode === 'signup' || !session) {
      showGate();
      return;
    }
    openWorkspace(session).then(() => { if (!user) showGate(); });
  }).catch((error) => {
    showGate();
    message(friendly(error, 'No se pudo conectar. Recarga la página.'), true);
  });

  /* ---------- Formularios ---------- */
  $('authSwitch').addEventListener('click', () => setMode(mode === 'login' ? 'signup' : 'login'));

  $('togglePassword').addEventListener('click', () => {
    const input = $('authPassword');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('togglePassword').textContent = show ? 'Ocultar' : 'Ver';
    $('togglePassword').setAttribute('aria-pressed', String(show));
  });

  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    setFormDisabled(true);
    message('Conectando…');
    showResend(null);
    const email = $('authEmail').value.trim().toLowerCase();
    const password = $('authPassword').value;
    try {
      if (mode === 'recovery') {
        if (password.length < 10) throw new Error('Usa al menos 10 caracteres para la contraseña nueva.');
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        $('authPassword').value = '';
        const { data } = await client.auth.getSession();
        setMode('login');
        if (data.session) {
          message('Contraseña actualizada. Entrando…');
          await openWorkspace(data.session);
        } else {
          message('Contraseña actualizada. Ya puedes iniciar sesión.');
        }
      } else if (mode === 'signup') {
        const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new Error('User already registered');
        }
        if (data.session) await openWorkspace(data.session);
        else message('Revisa tu correo y confirma la cuenta (mira también en spam). Después vuelve aquí para iniciar sesión.');
      } else {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        await openWorkspace(data.session);
        if (user) $('authPassword').value = '';
      }
    } catch (error) {
      message(friendly(error, 'No fue posible completar el acceso.'), true);
      if (mode === 'login' && /email not confirmed/i.test(String(error?.message || error))) showResend(email);
    } finally {
      busy = false;
      setFormDisabled(false);
    }
  });

  $('forgotPassword').addEventListener('click', async () => {
    const email = $('authEmail').value.trim().toLowerCase();
    if (!email) {
      message('Escribe tu correo arriba y vuelve a tocar “Cambiar contraseña”.', true);
      $('authEmail').focus();
      return;
    }
    $('forgotPassword').disabled = true;
    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    message(error ? friendly(error, 'No se pudo enviar el correo.') : 'Si hay una cuenta para ese correo, recibirás un enlace para cambiar la contraseña.', !!error);
    setTimeout(() => { $('forgotPassword').disabled = false; }, 20000);
  });

  $('resendConfirm').addEventListener('click', async () => {
    const email = resendEmail || $('authEmail').value.trim().toLowerCase();
    if (!email) return;
    $('resendConfirm').disabled = true;
    const { error } = await client.auth.resend({ type: 'signup', email, options: { emailRedirectTo: location.origin + location.pathname } });
    message(error
      ? friendly(error, 'No se pudo enviar el correo. Espera un minuto y vuelve a intentarlo.')
      : 'Listo: te enviamos un correo nuevo. Abre el enlace (mira también en spam) y después entra con tu contraseña. Solo se hace una vez.', !!error);
    setTimeout(() => { $('resendConfirm').disabled = false; }, 60000);
  });

  $('signOut').addEventListener('click', async () => {
    const oldChannel = channel;
    channel = null;
    user = null;
    role = null;
    stopTimers();
    ui.setSession(null);
    if (oldChannel) client.removeChannel(oldChannel).catch(() => {});
    await client.auth.signOut({ scope: 'local' }).catch(() => {});
    showGate();
    setMode('login');
  });

  /* ---------- Mantener todo al día ---------- */
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (user && hiddenAt && Date.now() - hiddenAt > 60 * 1000) scheduleReload(0);
  });
  window.addEventListener('online', () => { if (user) scheduleReload(0); });
  window.addEventListener('offline', () => { if (user) ui.setStatus('SIN INTERNET · LOS CAMBIOS SE VERÁN AL VOLVER', 'warn'); });
})();
