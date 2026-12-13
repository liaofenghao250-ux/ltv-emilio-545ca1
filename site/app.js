'use strict';

/* La TV de Emilio — web instalable.
   Abre los enlaces de la lista en la app oficial de AceStream.
   Sin servidor, sin cuentas, sin analítica. */

const LS = {
  favs: 'latv.favs.v1',
  last: 'latv.last.v1',
  lastSignal: 'latv.lastSignal.v1',
  setup: 'latv.setup.v1',
  data: 'latv.data.v1',
};

const PLAY_STORE = 'https://play.google.com/store/apps/details?id=org.acestream.node';
const isAndroid = /Android/i.test(navigator.userAgent);

const state = {
  data: null,
  channels: [],
  categories: [],
  catMap: new Map(),
  cat: 'all',
  favs: new Set(),
  last: null,
  lastSignal: {},
  channel: null,
  deferredPrompt: null,
  launchTimer: 0,
  toastTimer: 0,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* modo privado */ }
}

function readFlag(key) {
  try { return localStorage.getItem(key) === '1'; } catch (_) { return false; }
}

function writeFlag(key, value) {
  try { localStorage.setItem(key, value ? '1' : '0'); } catch (_) { /* modo privado */ }
}

function catLabel(key) {
  return state.catMap.get(key) || key;
}

function signalText(signal, index) {
  return signal.label || `Señal ${index + 1}`;
}

function sourceRank(channel) {
  return channel.source === 'elcano' ? 0 : 1;
}

function channelMeta(channel) {
  const count = channel.signals.length;
  if (count > 1) return `${catLabel(channel.category)} · ${count} señales`;
  const signal = channel.signals[0];
  const language = signal?.label && !/^Señal \d+$/.test(signal.label) ? signal.label : '';
  return `${catLabel(channel.category)} · ${language || '1 señal'}`;
}

function initials(name) {
  const words = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return (words.slice(0, 2).map((word) => word[0]).join('') || 'TV').toUpperCase();
}

function logoNode(channel, large = false, id = '') {
  const box = el('span', `logo${large ? ' logo-lg' : ''} cat-${channel.category}`);
  if (id) box.id = id;
  const initial = el('span', 'initial', initials(channel.name));
  // Con logo real no se muestra la inicial detrás; si la imagen falla, vuelve.
  initial.hidden = Boolean(channel.logo);
  box.append(initial);
  if (channel.logo) {
    box.classList.add(channel.logoBg === 'light' ? 'logo-light' : 'logo-dark');
    const img = document.createElement('img');
    img.src = channel.logo;
    img.alt = '';
    img.loading = 'eager';
    img.decoding = 'async';
    img.width = large ? 60 : 54;
    img.height = large ? 60 : 54;
    img.style.opacity = '0';
    img.style.transition = 'opacity .15s ease';
    const show = () => {
      img.style.opacity = '1';
      initial.hidden = true;
    };
    const fail = () => {
      img.remove();
      initial.hidden = false;
    };
    img.addEventListener('load', show, { once: true });
    img.addEventListener('error', fail, { once: true });
    if (img.complete) {
      if (img.naturalWidth > 0) show();
      else fail();
    }
    box.append(img);
  }
  return box;
}

function clampIndex(channel, index) {
  const value = Number(index);
  if (!Number.isInteger(value) || value < 0 || value >= channel.signals.length) return 0;
  return value;
}

function primaryIndex(channel) {
  return clampIndex(channel, state.lastSignal[channel.id]);
}

function totalSignals() {
  return state.data?.counts?.signals
    ?? state.channels.reduce((sum, channel) => sum + channel.signals.length, 0);
}

/* ---------- Datos ---------- */

async function loadData() {
  let data = null;
  try {
    const response = await fetch('data/channels.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
    writeJSON(LS.data, data);
  } catch (_) {
    data = readJSON(LS.data, null);
    if (!data) {
      showFatal('No se pudo cargar la lista. Revisa la conexión y vuelve a intentarlo.');
      return;
    }
  }

  if (!data || !Array.isArray(data.channels)) {
    showFatal('La lista está vacía o dañada.');
    return;
  }

  state.data = data;
  state.channels = data.channels;
  state.categories = Array.isArray(data.categories) ? data.categories : [];
  state.catMap = new Map(state.categories.map((category) => [category.key, category.label]));

  const channelIds = new Set(state.channels.map((channel) => channel.id));
  const storedFavs = readJSON(LS.favs, []);
  state.favs = new Set((Array.isArray(storedFavs) ? storedFavs : []).filter((id) => channelIds.has(id)));

  const storedLastSignal = readJSON(LS.lastSignal, {});
  state.lastSignal = storedLastSignal && typeof storedLastSignal === 'object' && !Array.isArray(storedLastSignal)
    ? storedLastSignal
    : {};

  const storedLast = readJSON(LS.last, null);
  state.last = storedLast && typeof storedLast === 'object' && channelIds.has(storedLast.id)
    ? storedLast
    : null;

  writeJSON(LS.favs, Array.from(state.favs));
  if (!state.last) {
    try { localStorage.removeItem(LS.last); } catch (_) { /* modo privado */ }
  }

  renderAll();
  registerServiceWorker();
}

function showFatal(message) {
  $('#status').textContent = 'Sin lista';
  $('#count').textContent = '';
  $('#grid').hidden = true;
  $('#empty').hidden = false;
  $('#empty').textContent = message;
  $('#reloadBtn').hidden = false;
}

/* ---------- Categorías ---------- */

function renderCategories() {
  const nav = $('#categories');
  const left = nav.scrollLeft;
  nav.replaceChildren();

  const items = [
    { key: 'all', label: 'Todos' },
    { key: 'fav', label: 'Favoritos' },
    ...state.categories,
  ];

  for (const item of items) {
    const button = el('button', 'chip', item.label);
    button.type = 'button';
    button.dataset.key = item.key;
    button.setAttribute('aria-pressed', String(state.cat === item.key));
    if (state.cat === item.key) button.classList.add('active');
    button.addEventListener('click', () => {
      state.cat = item.key;
      renderCategories();
      renderGrid();
    });
    nav.append(button);
  }

  nav.scrollLeft = left;
}

/* ---------- Lista ---------- */

function filteredChannels() {
  let list = state.channels;
  if (state.cat === 'fav') {
    list = list.filter((channel) => state.favs.has(channel.id));
  } else if (state.cat !== 'all') {
    list = list.filter((channel) => channel.category === state.cat);
  }
  // "Todos" conserva el orden de la lista (categorías y luego nombre);
  // las categorías y favoritos se ordenan con los canales de siempre primero.
  if (state.cat === 'all') return [...list];
  return [...list].sort((a, b) =>
    sourceRank(a) - sourceRank(b)
    || a.name.localeCompare(b.name, 'es', { sensitivity: 'base', numeric: true }));
}

function cardNode(channel) {
  const favorite = state.favs.has(channel.id);
  const card = el('article', 'card');
  card.dataset.id = channel.id;

  const open = el('button', 'card-open');
  open.type = 'button';
  open.setAttribute('aria-label', `Abrir ${channel.name}`);
  open.append(logoNode(channel));
  open.append(el('span', 'card-name', channel.name));
  open.append(el('span', 'card-meta', channelMeta(channel)));
  open.addEventListener('click', () => openChannel(channel));

  const star = el('button', 'star', favorite ? '★' : '☆');
  star.type = 'button';
  star.setAttribute('aria-pressed', String(favorite));
  star.setAttribute('aria-label', favorite
    ? `Quitar ${channel.name} de favoritos`
    : `Añadir ${channel.name} a favoritos`);
  star.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleFavorite(channel.id);
  });

  card.append(open, star);
  return card;
}

function renderGrid() {
  const grid = $('#grid');
  const empty = $('#empty');
  const list = filteredChannels();

  $('#reloadBtn').hidden = true;
  grid.replaceChildren();

  if (!list.length) {
    grid.hidden = true;
    empty.hidden = false;
    if (state.cat === 'fav') {
      empty.textContent = 'No tienes favoritos todavía. Toca la estrella de un canal para guardarlo aquí.';
    } else if (state.cat === 'all') {
      empty.textContent = 'No hay canales en la lista.';
    } else {
      empty.textContent = `No hay canales en ${catLabel(state.cat)}.`;
    }
  } else {
    grid.hidden = false;
    empty.hidden = true;
    const fragment = document.createDocumentFragment();
    for (const channel of list) fragment.append(cardNode(channel));
    grid.append(fragment);
  }

  if (state.cat === 'all') {
    $('#count').textContent = `${state.channels.length} canales · ${totalSignals()} señales`;
  } else if (state.cat === 'fav') {
    $('#count').textContent = `${list.length} ${list.length === 1 ? 'favorito' : 'favoritos'}`;
  } else {
    $('#count').textContent = `${list.length} ${list.length === 1 ? 'canal' : 'canales'} de ${catLabel(state.cat)}`;
  }
}

/* ---------- Seguir viendo ---------- */

function renderContinue() {
  const section = $('#continueSection');
  if (!state.last) {
    section.hidden = true;
    return;
  }

  const channel = state.channels.find((item) => item.id === state.last.id);
  if (!channel) {
    state.last = null;
    section.hidden = true;
    return;
  }

  const index = clampIndex(channel, state.last.index);
  const signal = channel.signals[index];
  $('#continueName').textContent = channel.name;
  $('#continueMeta').textContent = [
    catLabel(channel.category),
    signal ? signalText(signal, index) : '',
    signal?.quality || '',
  ].filter(Boolean).join(' · ');
  const button = $('#continueBtn');
  if (isAndroid) {
    button.href = '#';
    button.onclick = (event) => {
      event.preventDefault();
      launch(channel, index);
    };
  } else if (signal) {
    button.href = `acestream://${signal.hash}`;
    button.onclick = () => rememberLast(channel, index);
  } else {
    button.href = '#';
    button.onclick = (event) => event.preventDefault();
  }
  section.hidden = false;
}

/* ---------- Favoritos ---------- */

function updateDialogFavorite(channel) {
  const button = $('#dlgFav');
  if (!channel) return;
  const favorite = state.favs.has(channel.id);
  button.textContent = favorite ? '★ Quitar de favoritos' : '☆ Añadir a favoritos';
  button.setAttribute('aria-pressed', String(favorite));
}

function toggleFavorite(id) {
  const channel = state.channels.find((item) => item.id === id);
  if (!channel) return;

  if (state.favs.has(id)) {
    state.favs.delete(id);
    toast(`«${channel.name}» fuera de favoritos`);
  } else {
    state.favs.add(id);
    toast(`«${channel.name}» en favoritos`);
  }

  writeJSON(LS.favs, Array.from(state.favs));
  renderGrid();
  if (state.channel?.id === id) updateDialogFavorite(channel);
}

async function copyStreamLink() {
  if (!state.channel) return;
  const index = primaryIndex(state.channel);
  const signal = state.channel.signals[index];
  if (!signal) return;
  const url = `http://127.0.0.1:6878/ace/manifest.m3u8?id=${signal.hash}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Enlace copiado. Pégalo en VLC o Celluloid.');
  } catch (_) {
    window.prompt('Copia este enlace en VLC o Celluloid:', url);
  }
}

/* ---------- Hoja de canal ---------- */

function openChannel(channel) {
  if ($('#channelDialog').open) return;
  state.channel = channel;

  $('#dlgName').textContent = channel.name;
  $('#dlgMeta').textContent = channelMeta(channel);

  const oldLogo = $('#dlgLogo');
  oldLogo.replaceWith(logoNode(channel, true, 'dlgLogo'));

  $('#dlgHint').textContent = channel.signals.length > 1
    ? 'Si no se ve, toca otra señal.'
    : 'Solo hay una señal para este canal.';

  const primary = primaryIndex(channel);
  const primarySignal = channel.signals[primary];
  $('#dlgPlay').onclick = () => launch(channel, primary);
  $('#dlgOpen').href = primarySignal ? `acestream://${primarySignal.hash}` : '#';
  updateDialogFavorite(channel);
  renderSignals(channel);

  const dialog = $('#channelDialog');
  dialog.showModal();
  const body = $('.sheet-body', dialog);
  if (body) body.scrollTop = 0;
}

function renderSignals(channel) {
  const wrap = $('#dlgSignals');
  wrap.replaceChildren();
  const primary = primaryIndex(channel);

  channel.signals.forEach((signal, index) => {
    const row = isAndroid ? el('button', 'signal') : el('a', 'signal');
    if (isAndroid) {
      row.type = 'button';
      row.addEventListener('click', () => launch(channel, index));
    } else {
      row.href = `acestream://${signal.hash}`;
      row.addEventListener('click', () => {
        rememberLast(channel, index);
        window.setTimeout(() => {
          const dialog = $('#channelDialog');
          if (dialog.open) dialog.close();
        }, 150);
      });
    }
    row.setAttribute('aria-label',
      `${signalText(signal, index)}${signal.quality ? `, ${signal.quality}` : ''}`);

    row.append(el('span', 'signal-label', signalText(signal, index)));

    if (index === primary && primary > 0) {
      row.append(el('span', 'last', 'Última'));
    }

    if (signal.quality) {
      row.append(el('span', 'badge', signal.quality));
    }

    const chevron = el('span', 'chev', '›');
    chevron.setAttribute('aria-hidden', 'true');
    row.append(chevron);

    wrap.append(row);
  });
}

/* ---------- Abrir AceStream ---------- */

function rememberLast(channel, index) {
  const safeIndex = clampIndex(channel, index);
  state.last = { id: channel.id, index: safeIndex, ts: Date.now() };
  state.lastSignal[channel.id] = safeIndex;
  writeJSON(LS.last, state.last);
  writeJSON(LS.lastSignal, state.lastSignal);
  renderContinue();
}

function launch(channel, index) {
  const safeIndex = clampIndex(channel, index);
  const signal = channel.signals[safeIndex];
  if (!signal) return;

  rememberLast(channel, safeIndex);

  const dialog = $('#channelDialog');
  if (dialog.open) dialog.close();

  if (isAndroid) {
    showLaunch(channel, signal, safeIndex);
  } else {
    toast(`Abriendo ${channel.name} en el reproductor…`);
    openExternal(`acestream://${signal.hash}`);
  }
}

function openExternal(url) {
  // Un enlace real conserva el gesto de usuario y deja la página viva si
  // el manejador no está instalado. Navegar con location.href puede
  // sustituirla por una página de error.
  const link = document.createElement('a');
  link.href = url;
  link.style.display = 'none';
  document.body.append(link);
  try { link.click(); } catch (_) {
    toast('No se pudo abrir el reproductor. Prueba a copiar el enlace.');
  }
  window.setTimeout(() => link.remove(), 1000);
}

function showLaunch(channel, signal, index) {
  const url = `acestream://${signal.hash}`;
  state.launch = { channel, signal, index };

  $('#launchName').textContent = [
    channel.name,
    signalText(signal, index),
    signal.quality || '',
  ].filter(Boolean).join(' · ');
  $('#launchTitle').textContent = 'Abriendo AceStream…';
  $('#launchSpinner').hidden = false;
  $('#launchHelp').hidden = true;
  $('#launchStore').hidden = true;
  $('#launchRetry').textContent = 'Tocar aquí si no se abre';
  $('#launchRetry').href = url;
  $('#launch').hidden = false;
  document.body.style.overflow = 'hidden';

  clearTimeout(state.launchTimer);
  state.launchTimer = window.setTimeout(() => {
    if (!document.hidden) showLaunchHelp();
  }, 2600);

  // Un enlace real conserva el gesto de usuario y deja la página viva si
  // AceStream no está instalado. Navegar con location.href puede sustituirla
  // por una página de error.
  openExternal(url);
}

function showLaunchHelp() {
  $('#launchSpinner').hidden = true;
  $('#launchTitle').textContent = 'AceStream no se ha abierto';
  $('#launchHelp').hidden = false;
  $('#launchStore').hidden = false;
  $('#launchRetry').textContent = 'Reintentar';
}

function hideLaunch() {
  clearTimeout(state.launchTimer);
  $('#launch').hidden = true;
  document.body.style.overflow = '';
}

/* ---------- Aviso de instalación ---------- */

function renderSetup() {
  $('#setupBanner').hidden = readFlag(LS.setup);
}

/* ---------- Acerca de ---------- */

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}

function renderAbout() {
  if (!state.data) return;
  $('#aboutVersion').textContent = state.data.version || '—';
  $('#aboutSource').textContent = state.data.source || '—';
  $('#aboutUpdated').textContent = formatDate(state.data.updated);
  $('#aboutCounts').textContent =
    `${state.channels.length} canales y ${totalSignals()} señales.`;
}

/* ---------- Varios ---------- */

function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => node.classList.remove('show'), 2400);
}

function updateOffline() {
  $('#offline').hidden = navigator.onLine;
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

async function promptInstall() {
  if (!state.deferredPrompt) {
    toast('En Chrome: menú ⋮ → Añadir a pantalla de inicio');
    return;
  }
  state.deferredPrompt.prompt();
  try { await state.deferredPrompt.userChoice; } catch (_) { /* sin problema */ }
  state.deferredPrompt = null;
  $('#installBtn').hidden = true;
  $('#helpInstall').hidden = true;
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  const register = () => {
    navigator.serviceWorker.register('sw.js').then((registration) => {
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            toast('Hay una versión nueva. Cierra y vuelve a abrir.');
          }
        });
      });
    }).catch(() => { /* la web funciona igual sin service worker */ });
  };

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/* ---------- Eventos ---------- */

function bindStaticEvents() {
  $('#helpBtn').addEventListener('click', () => $('#helpDialog').showModal());
  $('#aboutBtn').addEventListener('click', () => $('#aboutDialog').showModal());
  $('#reloadBtn').addEventListener('click', () => window.location.reload());
  $('#launchBack').addEventListener('click', hideLaunch);
  $('#dlgCopy').addEventListener('click', copyStreamLink);
  $('#dlgOpen').addEventListener('click', () => {
    if (!state.channel) return;
    rememberLast(state.channel, primaryIndex(state.channel));
    const dialog = $('#channelDialog');
    window.setTimeout(() => { if (dialog.open) dialog.close(); }, 150);
  });
  $('#setupDismiss').addEventListener('click', () => {
    writeFlag(LS.setup, true);
    $('#setupBanner').hidden = true;
  });

  for (const button of $$('[data-close]')) {
    button.addEventListener('click', () => button.closest('dialog')?.close());
  }

  for (const dialog of $$('dialog.sheet')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (dialog.id === 'channelDialog') state.channel = null;
    });
  }

  $('#dlgFav').addEventListener('click', () => {
    if (state.channel) toggleFavorite(state.channel.id);
  });

  $('#installBtn').addEventListener('click', promptInstall);
  $('#helpInstall').addEventListener('click', promptInstall);

  $('#launchRetry').addEventListener('click', () => {
    clearTimeout(state.launchTimer);
    state.launchTimer = window.setTimeout(() => {
      if (!document.hidden) showLaunchHelp();
    }, 2600);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(state.launchTimer);
    } else if (!$('#launch').hidden) {
      window.setTimeout(hideLaunch, 600);
    }
  });

  window.addEventListener('online', updateOffline);
  window.addEventListener('offline', updateOffline);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredPrompt = event;
    if (!isStandalone()) {
      $('#installBtn').hidden = false;
      $('#helpInstall').hidden = false;
    }
  });

  window.addEventListener('appinstalled', () => {
    state.deferredPrompt = null;
    $('#installBtn').hidden = true;
    $('#helpInstall').hidden = true;
    toast('La TV de Emilio instalada');
  });

  if (isStandalone()) {
    $('#installBtn').hidden = true;
    $('#helpInstall').hidden = true;
  }
}

function applyPlatformTexts() {
  if (isAndroid) return;

  $('#setupStore').hidden = true;
  $('#setupTitle').textContent = 'Para verlo en el PC, usa tu motor de AceStream';
  $('#setupText').textContent = 'La web abrirá el canal en tu reproductor (Celluloid, VLC…). El motor de AceStream debe estar encendido.';
  $('#setupDismiss').textContent = 'Ya lo tengo';

  $('#helpStore').hidden = true;
  $('#helpStep1Title').textContent = 'Ten el motor de AceStream encendido';
  $('#helpStep1Text').textContent = 'En el PC, el motor debe estar funcionando. Si no, arráncalo como siempre.';
  $('#helpStep2Text').textContent = 'Se abrirá en tu reproductor. Si el navegador pregunta, acepta AceStream/xdg-open.';
  $('#helpStep3Title').textContent = 'Si no se abre, copia el enlace';
  $('#helpStep3Text').textContent = 'Usa "Copiar enlace para VLC" y pégalo en el reproductor.';
  $('#helpAdNote').textContent = 'En el PC no hay anuncios de esta web. El motor de AceStream es el de tu equipo.';

  $('#dlgOpen').hidden = false;
  $('#dlgPlay').hidden = true;
  $('#dlgCopy').hidden = false;
}

function renderAll() {
  $('#status').textContent = `${state.channels.length} canales · ${totalSignals()} señales`;
  renderCategories();
  renderGrid();
  renderContinue();
  renderSetup();
  renderAbout();
  updateOffline();
}

function init() {
  bindStaticEvents();
  applyPlatformTexts();
  updateOffline();
  loadData();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
