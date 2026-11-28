'use strict';
const BASE_PATH = location.pathname.replace(/\/$/, '');
const $ = id => document.getElementById(id);
const readStorage = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };

const SEASON_LIST = [
  { id: 'all', name: '四季' },
  { id: 'spring', name: '春' },
  { id: 'summer', name: '夏' },
  { id: 'autumn', name: '秋' },
  { id: 'winter', name: '冬' },
];
const SEASON_NAME = Object.fromEntries(SEASON_LIST.map(s => [s.id, s.name]));

let config, groups = [], categories = { all: '全部' }, people = {}, rules = {};
let actor = '', other = '', owner = '', activeGroup = 'outfit', filter = 'all', activeSeason = 'all';
let secret = readStorage('wardrobe_secret');
let selectedKinds = new Set(), pickedItems = new Map(), editorSeasons = new Set(['all']), batchSeasons = new Set(['all']);
let current = null, editing = null, previewURL = '', drawing = false, saving = false;
let listVersion = 0, sessionVersion = 0;

const ownerKinds = who => Object.keys(rules).filter(k => rules[k].owners.includes(who));
const groupOwnerKinds = (who, grp) => ownerKinds(who).filter(k => (rules[k].group || 'outfit') === grp);
const outfitKinds = who => ownerKinds(who).filter(k => rules[k].in_outfit === true || (Array.isArray(rules[k].in_outfit) && rules[k].in_outfit.includes(who)));
const isOrder = item => !!rules[item.category]?.text_only;

const mediaCache = new Map();
function clearMedia() { for (const v of mediaCache.values()) URL.revokeObjectURL(v); mediaCache.clear(); }
async function mediaURL(path) {
  const session = sessionVersion;
  const pathname = new URL(path, location.href).pathname;
  if (mediaCache.has(pathname)) return mediaCache.get(pathname);
  const res = await fetch(pathname, { headers: { Authorization: 'Bearer ' + secret }, cache: 'no-store' });
  if (!res.ok) throw new Error('图片加载失败');
  const blob = await res.blob();
  if (session !== sessionVersion) throw new Error('已锁定');
  const url = URL.createObjectURL(blob);
  mediaCache.set(pathname, url);
  return url;
}

async function showImage(img, path) {
  img.removeAttribute('src');
  try { img.src = await mediaURL(path); } catch { img.alt = '图片暂时无法加载'; }
}

function safeClose(dlg) { if (!dlg) return; try { if (dlg.open) dlg.close(); } catch { dlg.removeAttribute('open'); } }
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-close]');
  if (btn) {
    e.preventDefault();
    if (!saving) safeClose($(btn.dataset.close));
    return;
  }
  if (e.target instanceof HTMLDialogElement && e.target.open && !saving) {
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) safeClose(e.target);
  }
});

function setFilterDrawerOpen(open) {
  $('filter-drawer').hidden = !open;
  $('filter-toggle').setAttribute('aria-expanded', String(open));
}
function updateFilterSummary() {
  const catText = categories[filter] || '全部';
  const seasonText = activeSeason === 'all' ? '全部季节' : (SEASON_NAME[activeSeason] || activeSeason);
  $('filter-summary').textContent = `${catText} · ${seasonText}`;
}
$('filter-toggle').onclick = () => setFilterDrawerOpen($('filter-drawer').hidden);
$('filter-done').onclick = () => setFilterDrawerOpen(false);
$('filter-reset').onclick = () => { filter = 'all'; activeSeason = 'all'; renderSubTabs(); renderSeasonsFilter(); updateFilterSummary(); loadList(); };

function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }
function showPage(id) {
  for (const name of ['gate', 'collection', 'detail']) $(name).hidden = name !== id;
  $('sticky-nav-wrap').hidden = id !== 'collection';
}
function dateText(v) { return v ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(v)) : ''; }

function lock() {
  secret = ''; sessionVersion++; current = null; pickedItems.clear(); clearMedia();
  try { localStorage.removeItem('wardrobe_secret'); } catch {}
  document.querySelectorAll('dialog[open]').forEach(safeClose);
  showPage('gate');
}
$('lock').onclick = lock;
$('theme').value = readStorage('wardrobe_theme') || 'harbor';
function setTheme() { document.documentElement.dataset.theme = $('theme').value; try { localStorage.setItem('wardrobe_theme', $('theme').value); } catch {} }
$('theme').onchange = setTheme; setTheme();

async function api(path, { method = 'GET', body, timeout = 30000 } = {}) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
  const headers = { Authorization: 'Bearer ' + secret };
  if (body) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  try {
    const url = path.startsWith('/') ? BASE_PATH + path : path;
    const res = await fetch(url, { method, body, headers, signal: ctrl.signal, cache: 'no-store' });
    if (res.status === 401) { lock(); $('gate-error').textContent = '访问口令不对，请重新输入。'; throw new Error('请重新登录'); }
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || '操作失败');
    return data;
  } finally { clearTimeout(timer); }
}

function renderSeasonPills(container, setObj) {
  container.replaceChildren();
  for (const s of SEASON_LIST) {
    const b = el('button', s.name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(setObj.has(s.id)));
    b.onclick = () => {
      if (s.id === 'all') { setObj.clear(); setObj.add('all'); }
      else {
        setObj.delete('all');
        setObj.has(s.id) ? setObj.delete(s.id) : setObj.add(s.id);
        if (!setObj.size) setObj.add('all');
      }
      renderSeasonPills(container, setObj);
    };
    container.append(b);
  }
}

function renderSeasonsFilter() {
  $('seasons-filter').replaceChildren();
  const opts = [{ id: 'all', name: '全部季节' }, ...SEASON_LIST.filter(s => s.id !== 'all')];
  for (const s of opts) {
    const b = el('button', s.name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(activeSeason === s.id));
    b.onclick = () => { activeSeason = s.id; renderSeasonsFilter(); updateFilterSummary(); loadList(); };
    $('seasons-filter').append(b);
  }
}

async function initialize() {
  try {
    config = await api('/api/config');
    categories = { all: '全部' }; rules = {}; people = {};
    groups = config.groups?.length ? config.groups : [{ id: 'outfit', name: '衣装', private: false }];
    for (const c of config.categories) { rules[c.id] = c; categories[c.id] = c.name; }
    for (const r of config.roles) people[r.id] = r.name;
    actor = config.clients.web; other = config.clients.mcp; owner = actor;
    activeGroup = groups[0].id; filter = 'all'; activeSeason = 'all';
    document.title = config.title + ' · Wardrobe';
    $('page-title').textContent = config.title;
    $('owners').replaceChildren(); $('owner').replaceChildren(); $('batch-owner').replaceChildren();
    for (const r of config.roles) {
      const b = el('button', r.name + '的'); b.type = 'button'; b.dataset.owner = r.id;
      b.onclick = () => { owner = r.id; filter = 'all'; pickedItems.clear(); renderOwner(); updateFilterSummary(); loadList(); };
      $('owners').append(b);
      $('owner').append(new Option(r.name, r.id));
      $('batch-owner').append(new Option(r.name, r.id));
    }
    $('draw-other').textContent = '给' + people[other] + '抽一套';
    renderGroups(); renderSeasonsFilter(); renderOwner(); updateFilterSummary(); setFilterDrawerOpen(false);
    await loadList();
  } catch (e) { showPage('gate'); $('gate-error').textContent = e.message; }
}

function renderGroups() {
  $('groups').replaceChildren();
  for (const g of groups) {
    const b = el('button', g.private ? '🔒 ' + g.name : g.name);
    b.type = 'button'; b.setAttribute('aria-pressed', String(activeGroup === g.id));
    b.onclick = () => { activeGroup = g.id; filter = 'all'; renderGroups(); renderSubTabs(); updateFilterSummary(); loadList(); };
    $('groups').append(b);
  }
}

function renderSubTabs() {
  $('tabs').replaceChildren();
  for (const key of ['all', ...groupOwnerKinds(owner, activeGroup)]) {
    const b = el('button', categories[key]);
    b.type = 'button'; b.setAttribute('aria-pressed', String(key === filter));
    b.onclick = () => { filter = key; renderSubTabs(); updateFilterSummary(); loadList(); };
    $('tabs').append(b);
  }
}

function renderOwner() {
  for (const b of $('owners').children) b.setAttribute('aria-pressed', String(b.dataset.owner === owner));
  renderSubTabs();
  $('draw-kinds').replaceChildren();
  selectedKinds.clear();
  for (const k of ownerKinds(owner)) {
    const b = el('button', categories[k]); b.type = 'button'; b.dataset.kind = k;
    b.onclick = () => {
      selectedKinds.has(k) ? selectedKinds.delete(k) : selectedKinds.add(k);
      b.setAttribute('aria-pressed', String(selectedKinds.has(k)));
      $('draw-selected').disabled = !selectedKinds.size;
      $('draw-selected').textContent = selectedKinds.size ? `抽选中的 ${selectedKinds.size} 格` : '先选要抽的格子';
    };
    $('draw-kinds').append(b);
  }
  $('draw-hint').textContent = '给' + people[owner] + '抽一套：' + outfitKinds(owner).map(k => categories[k]).join('、');
  updatePickBar();
}

function updatePickBar() {
  const n = pickedItems.size;
  $('pick-form').hidden = !n; $('add').hidden = !!n;
  $('pick-summary').textContent = `已选 ${n} 件：` + [...pickedItems.values()].join('、');
  $('pool-count').replaceChildren();
  for (let i = 1; i <= Math.min(n, 8); i++) $('pool-count').append(new Option(`抽 ${i} 件`, i));
}

function populateKindSelect(sel, who, pref = '') {
  sel.replaceChildren();
  const avail = ownerKinds(who);
  for (const g of groups) {
    const ks = avail.filter(k => (rules[k].group || 'outfit') === g.id);
    if (!ks.length) continue;
    const og = document.createElement('optgroup'); og.label = g.name;
    for (const k of ks) og.append(new Option(categories[k], k));
    sel.append(og);
  }
  sel.value = avail.includes(pref) ? pref : (avail[0] || '');
}

async function loadList() {
  const ver = ++listVersion;
  showPage('collection'); $('loading').hidden = false; $('grid').replaceChildren(); $('empty').hidden = true; $('list-error').textContent = '';
  const grpObj = groups.find(g => g.id === activeGroup);
  try {
    const qs = new URLSearchParams({ owner, group: activeGroup });
    if (filter !== 'all') qs.set('category', filter);
    if (activeSeason !== 'all') qs.set('season', activeSeason);
    const { items } = await api('/api/items?' + qs.toString());
    if (ver !== listVersion) return;
    $('count').textContent = `${people[owner]} · ${grpObj?.name || ''} / ${categories[filter]} · ${items.length} 件`;
    for (const item of items) {
      const card = el('button', undefined, 'item'); card.type = 'button';
      const pic = el('span', undefined, 'picture');
      if (item.image_url && !isOrder(item)) {
        const img = el('img'); img.loading = 'lazy'; img.alt = item.name; showImage(img, item.image_url); pic.append(img);
      } else {
        pic.append(el('span', isOrder(item) ? item.description : item.name, 'placeholder'));
      }
      const sTxt = (item.seasons || ['all']).map(s => SEASON_NAME[s] || s).join('·');
      card.append(pic, el('span', `${categories[item.category] || '其他'} · ${sTxt}`, 'category'), el('strong', item.name), el('span', item.description || '还没有备注', 'item-note'), el('span', `用过 ${item.use_count} 次`, 'count'));
      card.onclick = () => openDetail(item.id);

      const wrap = el('div', undefined, 'pick-item');
      wrap.dataset.picked = String(pickedItems.has(item.id));
      const lbl = el('label', undefined, 'pick-choice');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = pickedItems.has(item.id);
      cb.onchange = () => {
        cb.checked ? pickedItems.set(item.id, item.name) : pickedItems.delete(item.id);
        wrap.dataset.picked = String(cb.checked);
        updatePickBar();
      };
      lbl.append(cb, el('span', '挑这件'));
      wrap.append(card, lbl);
      $('grid').append(wrap);
    }
    $('empty').hidden = items.length > 0;
  } catch (e) { $('list-error').textContent = e.message; }
  finally { if (ver === listVersion) $('loading').hidden = true; }
}

async function openDetail(id) {
  const item = await api('/api/items/' + encodeURIComponent(id));
  current = item; showPage('detail');
  $('detail-name').textContent = item.name;
  $('detail-note').textContent = item.description || '还没有备注。';
  $('detail-meta').textContent = `${people[item.owner]}用 · ${item.group_name} / ${categories[item.category]} · ${people[item.added_by]}添加`;
  $('detail-seasons').replaceChildren(...(item.seasons || ['all']).map(s => el('span', SEASON_NAME[s] || s, 'season-chip')));
  $('detail-use').textContent = `用过 ${item.use_count} 次` + (item.last_used_at ? ` · 最近 ${dateText(item.last_used_at)}` : '');
  const showPhoto = item.image_url && !isOrder(item);
  $('detail-photo').hidden = !showPhoto; $('detail-placeholder').hidden = !!showPhoto; $('zoom-open').hidden = !showPhoto;
  if (showPhoto) showImage($('detail-photo'), item.image_url);
  else $('detail-placeholder').textContent = isOrder(item) ? item.description : item.name;

  $('notes').replaceChildren();
  if (!item.notes.length) $('notes').append(el('p', '背面还空着，留一句给它。', 'muted small'));
  for (const n of item.notes) {
    const b = el('div', undefined, 'note');
    b.append(el('p', n.text), el('small', `${n.author_name} · ${dateText(n.created_at)}`, 'muted'));
    $('notes').append(b);
  }
  $('remove-box').hidden = true;
  window.scrollTo(0, 0);
}

function fileBase64(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('单张图片不能超过 5 MB');
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result.split(',')[1]);
    r.onerror = () => rej(new Error('图片读取失败'));
    r.readAsDataURL(file);
  });
}

function openEditor(item = null) {
  editing = item; $('editor').reset(); $('editor-error').textContent = '';
  $('editor-title').textContent = item ? '修改 / 原地换图' : '放进柜子';
  $('name').value = item?.name || ''; $('note').value = item?.description || ''; $('owner').value = item?.owner || owner;
  const defCat = item?.category || (filter === 'all' ? groupOwnerKinds($('owner').value, activeGroup)[0] : filter);
  populateKindSelect($('kind'), $('owner').value, defCat);
  editorSeasons = new Set(item?.seasons?.length ? item.seasons : ['all']);
  renderSeasonPills($('editor-seasons'), editorSeasons);
  $('clear-image-label').hidden = !item?.image_url;
  $('preview').hidden = !item?.image_url;
  if (item?.image_url) showImage($('preview'), item.image_url);
  $('editor-dialog').showModal();
}

$('owner').onchange = () => populateKindSelect($('kind'), $('owner').value);
$('batch-owner').onchange = () => populateKindSelect($('batch-kind'), $('batch-owner').value);
$('image').onchange = () => {
  const f = $('image').files[0];
  if (f) { previewURL = URL.createObjectURL(f); $('preview').src = previewURL; $('preview').hidden = false; $('clear-image').checked = false; }
};
$('editor').onsubmit = async e => {
  e.preventDefault(); if (saving) return;
  saving = true; $('editor-error').textContent = '';
  try {
    const body = { name: $('name').value.trim(), owner: $('owner').value, category: $('kind').value, description: $('note').value.trim(), seasons: [...editorSeasons] };
    if (!editing) body.added_by = actor;
    if ($('image').files[0]) body.image_base64 = await fileBase64($('image').files[0]);
    else if (editing && $('clear-image').checked) body.remove_image = true;
    const item = await api('/api/items' + (editing ? '/' + editing.id : ''), { method: editing ? 'PATCH' : 'POST', body, timeout: 60000 });
    safeClose($('editor-dialog'));
    if (editing) await openDetail(item.id);
    else { activeGroup = rules[item.category]?.group || activeGroup; renderGroups(); await loadList(); }
  } catch (err) { $('editor-error').textContent = err.message; }
  finally { saving = false; }
};

$('batch-open').onclick = () => {
  $('batch-form').reset(); $('batch-error').textContent = ''; $('batch-file-info').textContent = '';
  $('batch-owner').value = owner;
  populateKindSelect($('batch-kind'), owner, filter === 'all' ? groupOwnerKinds(owner, activeGroup)[0] : filter);
  batchSeasons = new Set(['all']); renderSeasonPills($('batch-seasons'), batchSeasons);
  $('batch-dialog').showModal();
};
$('batch-files').onchange = () => { const n = $('batch-files').files.length; $('batch-file-info').textContent = n ? `已选 ${n} 张` : ''; };
$('batch-form').onsubmit = async e => {
  e.preventDefault(); if (saving) return;
  const files = [...$('batch-files').files];
  if (!files.length) return;
  saving = true; $('batch-error').textContent = '上传中…';
  try {
    const prefix = $('batch-prefix').value.trim();
    const items = [];
    for (let i = 0; i < files.length; i++) items.push({ name: prefix ? `${prefix} ${i + 1}` : '', description: '', image_base64: await fileBase64(files[i]) });
    const res = await api('/api/items/batch', { method: 'POST', timeout: 120000, body: { owner: $('batch-owner').value, category: $('batch-kind').value, added_by: actor, seasons: [...batchSeasons], items } });
    safeClose($('batch-dialog'));
    activeGroup = rules[$('batch-kind').value]?.group || activeGroup;
    renderGroups(); await loadList(); $('status').textContent = `已批量入库 ${res.count} 件。`;
  } catch (err) { $('batch-error').textContent = err.message; }
  finally { saving = false; }
};

$('note-form').onsubmit = async e => {
  e.preventDefault();
  try { await api('/api/items/' + current.id + '/notes', { method: 'POST', body: { author: actor, text: $('note-text').value.trim() } }); $('note-text').value = ''; await openDetail(current.id); }
  catch (err) { $('note-error').textContent = err.message; }
};

async function runSelect(path, body) {
  if (drawing) return; drawing = true; $('status').textContent = '挑选生成中…';
  try {
    const r = await api(path, { method: 'POST', body: { ...body, chosen_by: actor } });
    pickedItems.clear(); updatePickBar(); await loadList();
    $('status').textContent = r.text;
  } catch (err) { $('status').textContent = err.message; }
  finally { drawing = false; }
}
document.querySelectorAll('[data-draw]').forEach(b => b.onclick = () => {
  const target = b.dataset.draw === 'other' ? other : owner;
  const sel = b.dataset.draw === 'selected';
  runSelect('/api/draw', { target, mode: 'outfit', ...(sel ? { categories: [...selectedKinds] } : {}) });
});
$('pick-form').onsubmit = e => { e.preventDefault(); runSelect('/api/pick', { target: owner, item_ids: [...pickedItems.keys()], line: $('pick-line').value }); };
$('pool-submit').onclick = () => runSelect('/api/draw', { target: owner, item_ids: [...pickedItems.keys()], count: Number($('pool-count').value), line: $('pick-line').value });
$('pick-clear').onclick = () => { pickedItems.clear(); loadList(); };

$('history-open').onclick = async () => {
  $('history-list').textContent = '读取中…'; $('history-dialog').showModal();
  try {
    const { history } = await api('/api/history?limit=20&target=' + encodeURIComponent(owner));
    $('history-list').replaceChildren(...(history.length ? history.map(r => el('div', `${dateText(r.created_at)} · ${r.text}`, 'history-row')) : [el('p', '还没有记录。', 'muted')]));
  } catch (err) { $('history-list').textContent = err.message; }
};

$('back-list').onclick = () => { current = null; loadList(); };
$('edit').onclick = () => openEditor(current);
$('add').onclick = () => openEditor();
$('empty-add').onclick = () => openEditor();
$('archive').onclick = () => { $('remove-box').hidden = false; };
$('remove-cancel').onclick = () => { $('remove-box').hidden = true; };
$('remove-confirm').onclick = async () => { await api('/api/items/' + current.id, { method: 'DELETE' }); current = null; await loadList(); };
$('zoom-open').onclick = () => { showImage($('zoom-image'), current.image_url); $('zoom-dialog').showModal(); };
$('gate-form').onsubmit = async e => { e.preventDefault(); secret = $('secret').value.trim(); try { localStorage.setItem('wardrobe_secret', secret); } catch {} $('secret').value = ''; await initialize(); };

if (secret) initialize(); else showPage('gate');
