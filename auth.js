/* Shared accounts and letters for Orbita de amor. */
(() => {
  const PROJECT_URL = 'https://fzfqsxryczvvvjkdqxdn.supabase.co';
  const PUBLISHABLE_KEY = 'sb_publishable_Tkpa7az8S1zl0wkfEEFwZA_XptxOR6n';
  const client = window.supabase.createClient(PROJECT_URL, PUBLISHABLE_KEY);
  const $ = (id) => document.getElementById(id);
  let user = null;
  let role = null;
  let channel = null;
  let busy = false;

  function message(target, text, bad = false) {
    const node = $(target);
    node.textContent = text || '';
    node.classList.toggle('error', bad);
  }

  function setMode(mode) {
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
    $('authPassword').placeholder = recovery ? 'Nueva contraseña (mínimo 10 caracteres)' : signup ? 'Crea una contraseña (mínimo 10 caracteres)' : 'Tu contraseña';
    $('authPassword').autocomplete = signup || recovery ? 'new-password' : 'current-password';
    $('authMode').value = mode;
    message('authMessage', '');
  }

  async function loadCards() {
    const { data, error } = await client.from('orbit_cards').select('*').order('created_at', { ascending: true });
    if (error) throw error;
    cards = data || [];
    if (!cards.length && role === 'admin') {
      const starterCards = [
        { name: 'Mi universo', note: 'Cada estrella me recuerda que, entre tantos mundos, siempre elegiría el tuyo.', tag: 'Cerca de ti', color: '#d9b38c', body_type: 'moon' },
        { name: 'Mi lugar seguro', note: 'Contigo hasta el silencio se siente como hogar.', tag: 'Hogar', color: '#d4a4a0', body_type: 'star' },
        { name: 'Nuestro infinito', note: 'Si el universo se expande, que nos encuentre de la mano.', tag: 'Infinito', color: '#a9bfd1', body_type: 'moon' },
        { name: 'Un deseo', note: 'Que la vida nos regale muchos cielos para mirar juntos.', tag: 'Deseo', color: '#c7b6dd', body_type: 'star' },
      ].map((card) => ({ ...card, author_id: user.id }));
      const { error: insertError } = await client.from('orbit_cards').insert(starterCards);
      if (insertError) throw insertError;
      const result = await client.from('orbit_cards').select('*').order('created_at', { ascending: true });
      if (result.error) throw result.error;
      cards = result.data || [];
    }
    const withImages = await Promise.all(cards.map(async (card) => {
      if (!card.image_path) return card;
      const { data } = await client.storage.from('orbit-letters').createSignedUrl(card.image_path, 3600);
      return { ...card, image_url: data?.signedUrl || '' };
    }));
    cards = withImages;
    if (cards.length) {
      const keepPanelOpen = $('cardPanel').classList.contains('open');
      show(Math.min(Math.max(selected, 0), cards.length - 1), keepPanelOpen);
    }
    else { selected = -1; draw(); clearComposer(); }
    refreshPermissions();
  }

  function clearComposer() {
    $('name').value = '';
    $('note').value = '';
    $('tag').value = '';
    $('color').value = '#d9b38c';
    $('bodyType').value = 'moon';
    document.querySelectorAll('.type-choice').forEach((button) => button.classList.toggle('active', button.dataset.bodyType === 'moon'));
    $('cardImage').value = '';
    $('imagePreview').hidden = true;
    $('cardArtwork').hidden = true;
  }

  function refreshPermissions() {
    const card = cards[selected];
    const canEdit = !!card && (role === 'admin' || card.author_id === user?.id);
    $('update').hidden = !canEdit;
    $('remove').hidden = !canEdit;
    $('editSelected').hidden = !canEdit;
    $('add').hidden = selected >= 0;
    $('adminTools').hidden = role !== 'admin';
    $('signedEmail').textContent = user?.email || '';
    $('roleLabel').textContent = role === 'admin' ? 'ADMINISTRACIÓN' : 'CUENTA COMPARTIDA';
    if (card) {
      const isOwner = card.author_id === user?.id;
      $('ownerBadge').textContent = isOwner ? 'Tu carta' : role === 'admin' ? 'Carta de la otra cuenta' : 'Carta de Samuel';
      $('permissionHint').textContent = role === 'admin'
        ? 'Como administradora, puedes editar cualquier carta de la órbita.'
        : isOwner ? 'Puedes editar esta carta cuando quieras. Los cambios aparecen para las dos.' : 'Puedes leer esta carta y crear las tuyas. Solo la persona administradora puede editarla.';
    }
    $('local').textContent = 'SINCRONIZADO EN LA ÓRBITA';
  }

  async function uploadImage(file) {
    if (!file) return null;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) throw new Error('Elige una imagen JPG, PNG, WebP o GIF.');
    if (file.size > 8 * 1024 * 1024) throw new Error('La imagen debe pesar menos de 8 MB.');
    const extension = file.name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    const { error } = await client.storage.from('orbit-letters').upload(path, file, { upsert: false, contentType: file.type });
    if (error) throw error;
    return path;
  }

  function draft() {
    const name = $('name').value.trim();
    const note = $('note').value.trim();
    if (!name || !note) throw new Error('Escribe un nombre y un mensaje para tu carta.');
    return { name, note, tag: $('tag').value.trim() || 'Recuerdo', color: $('color').value, body_type: $('bodyType').value === 'star' ? 'star' : 'moon' };
  }

  async function addCard() {
    let imagePath = null;
    try {
      const content = draft();
      $('add').disabled = true;
      message('actionMessage', 'Guardando tu carta en la órbita…');
      imagePath = await uploadImage($('cardImage').files[0]);
      const { data: inserted, error } = await client.from('orbit_cards').insert({ ...content, author_id: user.id, image_path: imagePath }).select('id').single();
      if (error) throw error;
      const newId = inserted.id;
      await loadCards();
      selected = cards.findIndex((card) => card.id === newId);
      if (selected < 0) selected = cards.length - 1;
      show(selected);
      clearComposer();
      $('cardDetails').hidden = false;
      $('cardComposer').hidden = true;
      $('local').textContent = 'CARTA AÑADIDA PARA LAS DOS';
    } catch (error) {
      if (imagePath) await client.storage.from('orbit-letters').remove([imagePath]);
      message('actionMessage', error.message || 'No se pudo guardar la carta.', true);
    } finally { $('add').disabled = false; }
  }

  async function updateCard() {
    const current = cards[selected];
    if (!current) return;
    let newImagePath = null;
    try {
      const content = draft();
      if ($('cardImage').files[0]) newImagePath = await uploadImage($('cardImage').files[0]);
      const { error } = await client.from('orbit_cards').update({ ...content, image_path: newImagePath || current.image_path }).eq('id', current.id);
      if (error) throw error;
      if (newImagePath && current.image_path) await client.storage.from('orbit-letters').remove([current.image_path]);
      await loadCards();
      $('local').textContent = 'CAMBIOS GUARDADOS PARA LAS DOS';
    } catch (error) {
      if (newImagePath) await client.storage.from('orbit-letters').remove([newImagePath]);
      message('actionMessage', error.message || 'No se pudo actualizar la carta.', true);
    }
  }

  async function removeCard() {
    const current = cards[selected];
    if (!current) return;
    try {
      const { error } = await client.from('orbit_cards').delete().eq('id', current.id);
      if (error) throw error;
      if (current.image_path) await client.storage.from('orbit-letters').remove([current.image_path]);
      selected = Math.max(0, selected - 1);
      await loadCards();
      $('local').textContent = 'CARTA RETIRADA DEL CIELO';
    } catch (error) { message('actionMessage', error.message || 'No se pudo retirar la carta.', true); }
  }

  async function openWorkspace(session) {
    user = session.user;
    const { data, error } = await client.rpc('orbit_member_role');
    if (error || !data) {
      await client.auth.signOut();
      document.body.classList.remove('signed-in');
      $('authGate').hidden = false;
      setMode('login');
      message('authMessage', 'Ese correo todavía no tiene acceso. Pídele a la persona administradora que lo habilite.', true);
      return;
    }
    role = data;
    document.body.classList.add('signed-in');
    $('authGate').hidden = true;
    $('adminTools').hidden = role !== 'admin';
    $('cardPanel').classList.remove('open');
    $('signedEmail').textContent = user.email || '';
    $('roleLabel').textContent = role === 'admin' ? 'ADMINISTRACIÓN' : 'CUENTA COMPARTIDA';
    selected = 0;
    if (channel) await client.removeChannel(channel);
    channel = client.channel('orbit-shared-cards')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orbit_cards' }, () => loadCards().catch((e) => message('actionMessage', e.message, true)))
      .subscribe();
    try { await loadCards(); }
    catch (e) { message('actionMessage', 'No se pudieron cargar las cartas: ' + e.message, true); }
  }

  $('add').onclick = null;
  $('update').onclick = null;
  $('remove').onclick = null;
  $('authSwitch').addEventListener('click', () => setMode($('authMode').value === 'login' ? 'signup' : 'login'));
  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    $('authSubmit').disabled = true;
    message('authMessage', 'Conectando…');
    const email = $('authEmail').value.trim().toLowerCase();
    const password = $('authPassword').value;
    try {
      if ($('authMode').value === 'recovery') {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        setMode('login');
        $('authPassword').value = '';
        message('authMessage', 'Contraseña actualizada. Ya puedes iniciar sesión.');
      } else if ($('authMode').value === 'signup') {
        const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (data.session) await openWorkspace(data.session);
        else message('authMessage', 'Revisa tu correo y confirma la cuenta. Después vuelve aquí para iniciar sesión.');
      } else {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        await openWorkspace(data.session);
      }
    } catch (error) { message('authMessage', error.message || 'No fue posible completar el acceso.', true); }
    finally { busy = false; $('authSubmit').disabled = false; }
  });
  $('forgotPassword').addEventListener('click', async () => {
    const email = $('authEmail').value.trim().toLowerCase();
    if (!email) return message('authMessage', 'Escribe tu correo y vuelve a tocar “Cambiar contraseña”.', true);
    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    message('authMessage', error ? error.message : 'Si hay una cuenta para ese correo, recibirás un enlace para cambiar la contraseña.', !!error);
  });
  $('signOut').addEventListener('click', async () => {
    if (channel) await client.removeChannel(channel);
    await client.auth.signOut();
    role = null; user = null; cards = []; selected = -1; draw();
    document.body.classList.remove('signed-in');
    $('authGate').hidden = false;
    setMode('login');
  });
  $('add').addEventListener('click', (event) => { event.preventDefault(); addCard(); });
  $('update').addEventListener('click', (event) => { event.preventDefault(); updateCard(); });
  $('remove').addEventListener('click', (event) => { event.preventDefault(); removeCard(); });
  $('inviteForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('inviteEmail').value.trim().toLowerCase();
    const { error } = await client.rpc('orbit_invite_partner', { target_email: email });
    if (error) message('inviteMessage', error.message || 'No se pudo habilitar ese correo.', true);
    else { $('inviteEmail').value = ''; message('inviteMessage', 'Correo habilitado. Ahora esa persona puede crear su cuenta con su propio correo y contraseña.'); }
  });
  $('cardImage').addEventListener('change', () => {
    const file = $('cardImage').files[0];
    if (!file) { $('imagePreview').hidden = true; return; }
    $('imagePreview').src = URL.createObjectURL(file);
    $('imagePreview').hidden = false;
  });

  window.onCardShown = (index) => { refreshPermissions(); const card = cards[index]; $('cardArtwork').hidden = !card?.image_url; $('cardArtwork').src = card?.image_url || ''; };
  window.addEventListener('resize', () => { if (cards.length) position(); });
  let recoveryMode = false;
  client.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      recoveryMode = true;
      document.body.classList.remove('signed-in');
      $('authGate').hidden = false;
      setMode('recovery');
    }
  });
  const initialMode = new URLSearchParams(location.search).get('modo') === 'registro' ? 'signup' : 'login';
  setMode(initialMode);
  client.auth.getSession().then(({ data }) => {
    if (initialMode === 'signup') {
      document.body.classList.remove('signed-in');
      $('authGate').hidden = false;
    } else if (data.session && !recoveryMode) openWorkspace(data.session);
    else if (!data.session) { document.body.classList.remove('signed-in'); $('authGate').hidden = false; }
  });
})();
