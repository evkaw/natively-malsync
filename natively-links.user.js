// ==UserScript==
// @name         Natively levels for Mokuro & Bettermelon
// @namespace    natively-links
// @version      2.2.0
// @description  Natively levels, links and library highlights on Mokuro and Bettermelon, and saves what MAL-Sync tracks, on any site it works on, straight to your Natively library.
// @match        *://*/*
// @connect      learnnatively.com
// @connect      graphql.anilist.co
// @connect      mokuro.moe
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @updateURL    https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js
// @downloadURL  https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const NATIVELY = 'https://learnnatively.com';
  // Everywhere else the script only waits for MAL-Sync to say it saved something.
  const HOME = ['learnnatively.com', 'mokuro.moe', 'reader.mokuro.app', 'bettermelon.ru'].includes(location.hostname);
  const DAY = 24 * 60 * 60 * 1000;
  const CACHE_PREFIX = 'v2:';
  const HIT_TTL = 30 * DAY; // levels rarely change
  const MISS_TTL = 5 * DAY; // the title may get added to Natively
  const REQUEST_GAP = 350; // ms between Natively requests
  const LIST_KEY = 'my-list';
  const LIST_TTL = 10 * 60 * 1000; // reload your list on page load after this long
  const LIST_FOCUS_TTL = 2 * 60 * 1000; // ... or when you come back to the tab

  // ---------------------------------------------------------------- network

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function request({ raw = false, ...options }) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        timeout: 20000,
        ...options,
        onload: (r) => {
          if (r.status < 200 || r.status >= 300) {
            const error = new Error('HTTP ' + r.status);
            error.status = r.status;
            reject(error);
            return;
          }
          try {
            resolve(raw ? r.responseText : JSON.parse(r.responseText));
          } catch (e) {
            reject(e);
          }
        },
        onerror: () => reject(new Error('Network error')),
        ontimeout: () => reject(new Error('Timed out')),
      });
    });
  }

  // Natively requests go out one at a time, and pause if it asks us to slow down.
  let nativelyChain = Promise.resolve();
  let pausedUntil = 0;

  function searchNatively(library, query, volumes) {
    const run = async () => {
      if (pausedUntil > Date.now()) await sleep(pausedUntil - Date.now());
      const params = new URLSearchParams({ language: 'jpn', q: query, series: volumes });
      try {
        const data = await request({ url: `${NATIVELY}/api/ninja/search/${library}/?${params}` });
        return (data.results || []).map((r) => r.item).filter(Boolean);
      } catch (e) {
        if (e.status === 429 || e.status === 403 || e.status === 503) pausedUntil = Date.now() + 60000;
        throw e;
      } finally {
        await sleep(REQUEST_GAP);
      }
    };
    const result = nativelyChain.then(run);
    nativelyChain = result.catch(() => {});
    return result;
  }

  const searchPage = (library, query) =>
    `${NATIVELY}/search/jpn/${library}/?${new URLSearchParams({ q: query })}`;

  // ------------------------------------------------------------------ cache

  function readCache(key) {
    const entry = GM_getValue(CACHE_PREFIX + key, null);
    if (!entry) return undefined;
    const ttl = entry.value ? HIT_TTL : MISS_TTL;
    return Date.now() - entry.at < ttl ? entry.value : undefined;
  }

  const writeCache = (key, value) => GM_setValue(CACHE_PREFIX + key, { at: Date.now(), value });

  GM_registerMenuCommand('Clear saved Natively levels', () => {
    GM_listValues().forEach((key) => GM_deleteValue(key));
    location.reload();
  });

  // -------------------------------------------------------- your Natively list

  const STATUS = {
    in_progress: 'Reading',
    paused: 'Paused',
    finished: 'Finished',
    owned: 'Owned',
    wish_list: 'Wish list',
    dropped: 'Dropped',
  };

  // { at, items: { itemKey: status }, entries: { itemKey: libraryEntryId }, series: { seriesKey: [itemKey] } }
  let myList = GM_getValue(LIST_KEY, null);
  if (myList && !myList.entries) myList = null; // saved by an older version
  let listCheckedAt = myList ? myList.at : 0;

  // Natively's page addresses use the first 10 characters of the full id.
  const shortId = (id) => id.replace(/-/g, '').slice(0, 10);

  // Signed-in Natively pages embed your whole library as escaped JSON.
  function parseList(html) {
    const embedded = html.match(/gs\.initialState\s*=\s*JSON\.parse\('([^']*)'\)/);
    if (!embedded) throw new Error('Natively page layout changed');
    const state = JSON.parse(JSON.parse(`"${embedded[1]}"`));
    if (!state.user || !state.user.username) return null; // signed out
    const list = { at: Date.now(), items: {}, series: {}, entries: {} };
    for (const [id, entry] of Object.entries(state.userItems || {})) {
      list.items[shortId(id)] = entry.status;
      list.entries[shortId(id)] = entry.id;
    }
    for (const [id, entries] of Object.entries(state.userItemsSeries || {})) {
      list.series[shortId(id)] = entries.map((entry) => shortId(entry.item.id));
    }
    return list;
  }

  async function refreshList(maxAge) {
    if (Date.now() - listCheckedAt < maxAge) return;
    listCheckedAt = Date.now();
    try {
      const list = parseList(await request({ url: `${NATIVELY}/add-resource/`, raw: true }));
      if (!list) {
        console.info('[Natively] Signed out: sign in at learnnatively.com to highlight your list');
        return;
      }
      myList = list;
      GM_setValue(LIST_KEY, list);
      document.querySelectorAll('[data-natively-url]').forEach(paint);
    } catch (e) {
      console.warn('[Natively] Could not load your list', e);
    }
  }

  // Status of a Natively page address in your library, or null.
  function listStatus(url) {
    const [, kind, key] = url.match(/\/([a-z-]+)\/([0-9a-f]{10})\/?$/) || [];
    if (!myList || !key) return null;
    const isSeries = ['series', 'tv', 'movie-series'].includes(kind);
    const counts = {};
    for (const item of isSeries ? myList.series[key] || [] : [key]) {
      const status = myList.items[item];
      if (status in STATUS) counts[status] = (counts[status] || 0) + 1;
    }
    const found = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    if (!found.length) return null;
    // A volume in progress says more about a series than the ones on the shelf.
    const status = ['in_progress', 'paused'].find((s) => counts[s]) || found[0];
    const detail = found.map((s) => STATUS[s] + (isSeries ? ` ${counts[s]}` : '')).join(', ');
    const label = status === 'in_progress' && !/^(series|book)$/.test(kind) ? 'Watching' : STATUS[status];
    return { status, label, detail };
  }

  // The styles draw the highlight from these attributes, so no nodes are added.
  function paint(element) {
    const found = listStatus(element.dataset.nativelyUrl);
    if (found) {
      element.dataset.nativelyStatus = found.status;
      element.dataset.nativelyLabel = found.label;
    } else {
      delete element.dataset.nativelyStatus;
      delete element.dataset.nativelyLabel;
    }
    const link = element.matches('.natively-link') ? element : element.querySelector('.natively-link');
    if (link) link.title = (link.dataset.info || '') + (found ? `\nYour list: ${found.detail}` : '');
  }

  function highlight(element, match) {
    // A loose manga match may be another work, so it is not marked as yours.
    if (!match || (match.approx && !match.url.includes('/tv/'))) return;
    element.dataset.nativelyUrl = match.url;
    paint(element);
  }

  GM_registerMenuCommand('Refresh my Natively list', () => refreshList(0));

  if (HOME) document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshList(LIST_FOCUS_TTL);
  });

  // ------------------------------------------------------------ lookup queue

  // Runs lookups one by one; a target that scrolls away first can be dropped.
  function createQueue(lookup) {
    const pending = new Map(); // key -> Map(target -> callback)
    let working = false;

    async function work() {
      if (working) return;
      working = true;
      while (pending.size) {
        const [key, targets] = pending.entries().next().value;
        pending.delete(key);
        try {
          const match = await lookup(key);
          targets.forEach((done) => done(match));
        } catch (e) {
          console.warn('[Natively]', key, e);
          targets.forEach((done) => done(null, e));
        }
      }
      working = false;
    }

    return {
      add(key, target, done) {
        if (!pending.has(key)) pending.set(key, new Map());
        pending.get(key).set(target, done);
        work();
      },
      drop(key, target) {
        const targets = pending.get(key);
        if (targets && targets.delete(target) && !targets.size) pending.delete(key);
      },
    };
  }

  // --------------------------------------------------------- title matching

  // Comparable form: width, case, kana type, punctuation and spacing ignored.
  function norm(text) {
    const base = String(text || '').normalize('NFKC').toLowerCase().replace(/×/g, 'x');
    const stripped = base.replace(/[\p{P}\p{S}\s]/gu, '');
    return (stripped || base.trim()).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  }

  // "チェンソーマン (1)" / "美団 2 (KCx ARIA)" / "Chainsaw Man Vol 1" -> series name
  function stripVolume(title) {
    const text = String(title || '').normalize('NFKC').trim();
    const stripped = text
      .replace(/(\s*[([<【][^)\]>】]*\D[^)\]>】]*[)\]>】])+$/, '')
      .replace(/[\s,:]*(?:\(\s*\d+\s*\)|(?:vol(?:ume)?\.?|第)\s*\d+\s*巻?|\s\d+\s*巻?|\d+巻|\s[上中下]巻?)$/i, '')
      .trim();
    return stripped || text;
  }

  function itemNames(item) {
    const series = item.series || {};
    const split = (s) => String(s || '').split(/,\s+/);
    return [
      item.title,
      stripVolume(item.title),
      series.title,
      series.english_title,
      item.english_title,
      stripVolume(item.english_title),
      ...split(series.alternative_titles),
      ...split(item.alternative_titles).map(stripVolume),
    ].map(norm).filter(Boolean);
  }

  // 100+ = same title, 1-99 = probably related, 0 = unrelated
  function titleScore(item, titles) {
    const names = new Set(itemNames(item));
    const wanted = titles.map(norm).filter(Boolean);
    const exact = new Set(wanted.filter((t) => names.has(t))).size;
    if (exact) return 100 + exact;
    let best = 0;
    for (const t of wanted) {
      for (const n of names) {
        const [short, long] = t.length < n.length ? [t, n] : [n, t];
        if (short.length >= 3 && long.startsWith(short)) {
          best = Math.max(best, Math.round((short.length / long.length) * 99));
        }
      }
    }
    return best;
  }

  function toMatch(item, approx, path) {
    const rating = item.rating || {};
    return {
      url: NATIVELY + (path || item.url),
      id: item.id,
      type: item.item_type,
      title: item.title,
      level: Number.isFinite(rating.lvl) ? rating.lvl : null,
      temporary: Boolean(rating.temporary || rating.always_temporary),
      approx,
    };
  }

  const unique = (list) => [...new Set(list.filter(Boolean))];

  // ------------------------------------------------------------------ manga

  function pickManga(items, titles) {
    const ranked = items
      .filter((item) => String(item.media_type).toLowerCase() === 'manga')
      .map((item) => ({ item, score: titleScore(item, titles) }))
      .filter(({ score }) => score >= 60)
      .sort((a, b) => b.score - a.score); // stable, so Natively's relevance breaks ties
    if (!ranked.length) return null;
    const { item, score } = ranked[0];
    return toMatch(item, score < 100, item.series && item.series.url);
  }

  async function findManga(titles) {
    let loose = null;
    for (const query of titles.slice(0, 2)) {
      const match = pickManga(await searchNatively('books', query, 'one_volume'), titles);
      if (match && !match.approx) return match;
      loose = loose || match;
    }
    return loose;
  }

  // ------------------------------------------------------------------ anime

  function stripSeason(title) {
    const text = String(title || '').normalize('NFKC').trim();
    const stripped = text
      .replace(/\s*(?:the\s+)?final\s+season.*$/i, '')
      .replace(/\s*\d+(?:st|nd|rd|th)\s+season.*$/i, '')
      .replace(/\s*(?:season|part|cour)\s*\.?\s*\d+.*$/i, '')
      .replace(/\s*第?\s*\d+\s*(?:期|クール|シーズン|シリーズ|部).*$/, '')
      .replace(/(?<![A-Za-z])(?:III|II|IV)(?![A-Za-z])/g, ' ')
      .replace(/^劇場版\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    return stripped || text;
  }

  // Natively lists every episode's air date, which identifies the right season
  // (and tells an anime from a live-action show of the same name).
  function airedNear(item, start) {
    return (item.episodes || []).find(
      (ep) => ep.release_date && Math.abs(Date.parse(ep.release_date) - start) <= 7 * DAY
    );
  }

  function pickAnime(items, media) {
    const titles = unique([media.title.native, media.title.english, media.title.romaji]);
    const baseTitles = unique([...titles, ...titles.map(stripSeason)]);
    const { year, month, day } = media.startDate || {};
    const start = year && month ? Date.UTC(year, month - 1, day || 1) : null;
    const isMovie = media.format === 'MOVIE';

    const ranked = items
      .map((item) => ({ item, score: titleScore(item, isMovie ? titles.concat(titles.map(stripSeason)) : baseTitles) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);

    if (isMovie) {
      const movie = ranked.find(({ item, score }) => item.item_type === 'movie' && score >= 60);
      return movie ? toMatch(movie.item, movie.score < 100) : null;
    }

    const seasons = ranked.filter(({ item }) => item.item_type === 'tv_season');
    if (start) {
      const dated = seasons.find(({ item }) => airedNear(item, start));
      if (dated) {
        // A later cour continues the numbering of the same Natively season.
        const { item } = dated;
        return { ...toMatch(item, false), offset: airedNear(item, start).episode_number - 1, episodes: item.episodes.length };
      }
    }
    // Right show, but the exact season is unknown: link the show itself.
    const show = seasons.find(({ score }) => score >= 100);
    return show ? toMatch(show.item, true, show.item.series && show.item.series.url) : null;
  }

  // AniList allows few requests per minute, so ids asked for together share one.
  let animeBatch = null;
  const animeInfo = new Map(); // id -> promise

  function fetchAnime(id) {
    if (!animeInfo.has(id)) {
      const info = batchAnime(id);
      animeInfo.set(id, info);
      info.catch(() => animeInfo.delete(id));
    }
    return animeInfo.get(id);
  }

  function batchAnime(id) {
    if (!animeBatch) {
      const ids = new Set();
      const result = sleep(150).then(async () => {
        animeBatch = null;
        const data = await request({
          method: 'POST',
          url: 'https://graphql.anilist.co',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          data: JSON.stringify({
            query: `query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: ANIME) {
              id idMal format startDate { year month day } title { native romaji english } } } }`,
            variables: { ids: [...ids] },
          }),
        });
        return new Map(data.data.Page.media.map((media) => [media.id, media]));
      });
      animeBatch = { ids, result };
    }
    const batch = animeBatch;
    batch.ids.add(Number(id));
    if (batch.ids.size >= 50) animeBatch = null;
    return batch.result.then((found) => {
      if (!found.has(Number(id))) throw new Error(`AniList has no anime ${id}`);
      return found.get(Number(id));
    });
  }

  async function findAnime(media) {
    const native = stripSeason(media.title.native);
    const queries = unique([
      native,
      native.split(/[\s~〜～:：\-–—]/)[0],
      stripSeason(media.title.english),
    ]).filter((q) => q.length >= 2);
    let loose = null;
    for (const query of queries) {
      const match = pickAnime(await searchNatively('videos', query, 'all_volumes'), media);
      if (match && !match.approx) return match;
      loose = loose || match;
    }
    return loose;
  }

  async function lookupAnime(id, media) {
    const cached = readCache('anime:' + id);
    if (cached !== undefined) return cached;
    const match = await findAnime(await (media || fetchAnime(id)));
    writeCache('anime:' + id, match);
    return match;
  }

  // ------------------------------------------------- your Natively progress

  const WATCHED_AT = 0.85; // MAL-Sync's own default
  const PENDING_KEY = 'pending';
  const PENDING_TTL = 7 * DAY;
  const DECLINED_KEY = 'declined'; // { title: when you said "Not now" }
  const DECLINED_TTL = 30 * DAY;
  const PROGRESS_API = {
    tv_season: '/update-tv-season-progress-api/',
    movie: '/update-movie-progress-api/',
    book: '/update-book-progress-api/',
  };
  const QUICK_API = {
    tv_season: '/update-user-tv-season-quick-api/',
    movie: '/update-user-movie-quick-api/',
    book: '/update-user-book-quick-api/',
  };

  const autoTrack = () => GM_getValue('auto-track', true);
  GM_registerMenuCommand(`Update Natively as I watch and read: ${autoTrack() ? 'ON' : 'OFF'}`, () => {
    GM_setValue('auto-track', !autoTrack());
    location.reload();
  });

  function toast(text, actions = [], seconds = 8) {
    document.getElementById('natively-toast')?.remove();
    const box = document.createElement('div');
    box.id = 'natively-toast';
    box.append(text);
    if (actions.length) {
      const row = document.createElement('div');
      for (const { label, href, run, main } of actions) {
        const button = document.createElement(href ? 'a' : 'button');
        button.textContent = label;
        if (main) button.className = 'main';
        if (href) {
          button.href = href;
          button.target = '_blank';
        }
        button.addEventListener('click', () => {
          box.remove();
          if (run) run();
        });
        row.append(button);
      }
      box.append(row);
    }
    document.body.append(box);
    if (seconds) setTimeout(() => box.remove(), seconds * 1000);
  }

  // Changes to your library use the same calls as Natively's own buttons.
  async function nativelyCall(method, path, body) {
    const url = NATIVELY + path;
    if (location.origin === NATIVELY) {
      const token = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || '';
      const response = await fetch(url, {
        method,
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRFToken': token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json(); // a sign-in page is not JSON, so signed out fails here
    }
    const headers = { 'X-Requested-With': 'XMLHttpRequest', Referer: NATIVELY + '/', Origin: NATIVELY };
    if (method !== 'GET') {
      const { csrf_token: token } = await request({ url: `${NATIVELY}/api/ninja/session/csrf/` });
      Object.assign(headers, { 'X-CSRFToken': token, 'Content-Type': 'application/json' });
    }
    return request({ method, url, headers, data: body && JSON.stringify(body) });
  }

  const pad = (n) => String(n).padStart(2, '0');
  const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const setStatus = (update, entry, status) =>
    nativelyCall('POST', QUICK_API[update.type], {
      id: entry || null, item: update.id, item_id: update.id, status, date: update.date,
    });

  // update: { id, type, title, url, episode?, last?, entry, date, at }
  // Returns the new { status, entry }, or null when Natively is already as far along.
  async function sendUpdate(update) {
    let { entry } = update;
    if (!entry) {
      // The saved list can be minutes old: look again before adding anything.
      await refreshList(0);
      const key = shortId(update.id);
      if (!myList || myList.items[key] === 'finished') return null;
      entry = myList.entries[key] || null;
    }
    if (update.type !== 'tv_season') {
      const saved = await setStatus(update, entry, 'finished');
      return { status: 'finished', entry: entry || saved.id };
    }
    if (!entry) await setStatus(update, null, 'in_progress');
    const season = await nativelyCall('GET', `${PROGRESS_API.tv_season}?item=${update.id}`);
    if (!season || !season.id) throw new Error('Natively returned no library entry');
    if ((season.currentEpisode || 0) >= update.episode) return null; // never move backwards
    const episodes = (season.tvSeason && season.tvSeason.episodes) || [];
    const episode = episodes.find((e) => e.episodeNumber === update.episode);
    const status = update.last ? 'finished' : 'in_progress';
    await nativelyCall('POST', PROGRESS_API.tv_season, {
      user_tv_season: season.id, status, epStarted: null, minStarted: null,
      epEnded: update.episode, minEnded: (episode && episode.runtime) || 0,
      addTime: false, hrs: '', mins: '', date: update.date, occurredAt: new Date(update.at).toISOString(),
    });
    return { status, entry: season.id };
  }

  const describe = (update) => update.title + (update.episode ? `, episode ${update.episode}` : '');

  function remember(update, { status, entry }) {
    if (!myList) return;
    const key = shortId(update.id);
    myList.items[key] = status;
    myList.entries[key] = entry;
    GM_setValue(LIST_KEY, myList);
    document.querySelectorAll('[data-natively-url]').forEach(paint);
  }

  async function save(update) {
    try {
      const result = await sendUpdate(update);
      if (!result) return;
      remember(update, result);
      toast(`Natively updated: ${describe(update)}`, [{ label: 'View', href: update.url }], 6);
    } catch (e) {
      // Kept, and sent from Natively's own page the next time one is open.
      console.warn('[Natively] Update not saved yet', e);
      const others = GM_getValue(PENDING_KEY, []).filter((p) => p.id !== update.id || p.episode > update.episode);
      GM_setValue(PENDING_KEY, [...others, update]);
      toast(`Natively hasn't saved ${describe(update)} yet. Opening Natively while signed in will finish it.`,
        [{ label: 'Open Natively', href: update.url, main: true }], 20);
    }
  }

  // Runs on learnnatively.com.
  async function sendPending() {
    const pending = GM_getValue(PENDING_KEY, []).filter((p) => Date.now() - p.at < PENDING_TTL);
    if (!pending.length) return;
    GM_setValue(PENDING_KEY, []); // so a second Natively tab doesn't send them too
    const failed = [];
    for (const update of pending) {
      try {
        await sendUpdate(update);
      } catch (e) {
        console.warn('[Natively]', describe(update), e);
        failed.push(update);
      }
    }
    if (failed.length) GM_setValue(PENDING_KEY, [...GM_getValue(PENDING_KEY, []), ...failed]);
    const saved = pending.length - failed.length;
    if (saved) toast(`Saved ${saved} update${saved > 1 ? 's' : ''} to your library. Reload to see ${saved > 1 ? 'them' : 'it'}.`);
    else toast('Your progress could not be saved. Sign in to Natively, then reload this page.', [], 15);
  }

  const handled = new Set();

  // What to tell Natively about a finished episode, movie or volume, or null if that isn't clear.
  function updateFor(match, number, at = Date.now()) {
    if (!match || match.approx || !match.id || !QUICK_API[match.type] || !autoTrack()) return null;
    const update = { id: match.id, type: match.type, title: match.title, url: match.url, date: today(new Date(at)), at };
    if (match.type === 'tv_season') {
      update.episode = number + (match.offset || 0);
      if (!number || update.episode > match.episodes) return null;
      update.last = update.episode === match.episodes;
    }
    return update;
  }

  // Records a finished episode, movie or volume. Titles outside your library are only added if you agree.
  function track(match, number) {
    const update = updateFor(match, number);
    if (!update) return;
    const key = `${update.id}:${update.episode || ''}`;
    if (handled.has(key)) return;
    handled.add(key);

    if (!myList) {
      toast('Sign in to Natively to have your progress saved there.', [{ label: 'Sign in', href: NATIVELY + '/login/' }], 12);
      return;
    }
    const item = shortId(match.id);
    const status = myList.items[item];
    update.entry = myList.entries[item] || null;
    if (status === 'finished') return;
    if (status && status !== 'dropped') {
      save(update);
      return;
    }
    const declined = GM_getValue(DECLINED_KEY, {});
    if (Date.now() - (declined[match.title] || 0) < DECLINED_TTL) return;
    toast(`${match.title} is ${status ? 'dropped' : 'not'} in your Natively library.`, [
      { label: status ? 'Pick it up again' : 'Add and track', main: true, run: () => save(update) },
      { label: 'Not now', run: () => GM_setValue(DECLINED_KEY, { ...declined, [match.title]: Date.now() }) },
    ], 30);
  }

  // ---------------------------------------------------------------- MAL-Sync

  // Its "updated" message is the one holding the undo button.
  const malSyncUpdate = () => document.querySelector('.flash.type-update .undoButton');

  // Facts the MAL-Sync pages in malsync-pages/ read: a hidden element with data-*.
  function publish(facts) {
    let marker = document.getElementById('natively-malsync');
    if (!marker) {
      marker = document.createElement('div');
      marker.id = 'natively-malsync';
      document.body.append(marker);
    }
    const data = marker.dataset;
    for (const [name, value] of Object.entries(facts)) {
      if (value === null) delete data[name];
      else if (data[name] !== String(value)) data[name] = value;
    }
    // MAL-Sync looks at the page again whenever this changes.
    const state = [data.key, data.kind, data.volume].join('|');
    if (data.state !== state) data.state = state;
  }

  // ----------------------------------------------- MAL-Sync on any other site

  // After every save MAL-Sync shows "Title / Watching | Episode 3/12" and links its entry in #malRating.
  // That goes to Natively right away. Returns null for its other messages.
  function readMessage(flash) {
    const line = flash.querySelector('br');
    const title = line?.previousSibling?.textContent.trim();
    const counts = [...(line?.nextSibling?.textContent || '').matchAll(/(\d+)\s*\/\s*(?:\d+|\?)/g)].map((m) => Number(m[1]));
    if (!title || !counts.length) return null;
    const value = (id) => Number(document.getElementById(id)?.value) || 0;
    const [, site, linked, id] = (document.getElementById('malRating')?.href || '')
      .match(/^https:\/\/(?:www\.)?([^/]+)\/(anime|manga)\/(\d+)?/) || [];
    const text = line.nextSibling.textContent;
    const type = linked || (document.getElementById('malVolumes') || /volume|chapter/i.test(text) ? 'manga' : /episode/i.test(text) ? 'anime' : null);
    if (!type) return null;
    const saved = { title, site, id: Number(id) || null, type };
    if (type === 'anime') return { ...saved, number: counts[0] };
    // Natively counts manga in volumes. One number is the volume or the chapter, whichever changed.
    const chapter = counts.length > 1 ? counts[1] : value('malEpisodes');
    const isVolume = counts.length > 1 || /vol|巻|卷|tom|том|band/i.test(text) ||
      (counts[0] === value('malVolumes') && counts[0] !== chapter);
    if (!isVolume) return null;
    const completed = document.getElementById('malStatus')?.value === '2' || /completed/i.test(text);
    // With chapters, the volume it names is the one being read: the one before it is done.
    return { ...saved, number: chapter && !completed ? counts[0] - 1 : counts[0] };
  }

  // The entry MAL-Sync saved, with its Japanese title.
  async function savedMedia({ title, site, id, type }) {
    const known = id && (site === 'anilist.co' ? { id } : site === 'myanimelist.net' ? { mal: id } : null);
    const { data } = await request({
      method: 'POST',
      url: 'https://graphql.anilist.co',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      data: JSON.stringify({
        query: `query ($id: Int, $mal: Int, $search: String, $type: MediaType) { Page(perPage: 10) {
          media(id: $id, idMal: $mal, search: $search, type: $type) {
            id type format startDate { year month day } title { native romaji english } } } }`,
        variables: { ...(known || { search: title }), type: type.toUpperCase() },
      }),
    });
    const found = data.Page.media;
    // Without an id, only the very same title will do.
    return known ? found[0] : found.find((m) => Object.values(m.title).some((t) => t && norm(t) === norm(title)));
  }

  async function volumeOf(media, number) {
    const titles = unique([media.title.native, media.title.romaji, media.title.english]);
    let match = readCache('manga:' + titles[0]);
    if (match === undefined) {
      match = await findManga(titles);
      writeCache('manga:' + titles[0], match);
    }
    return (await seriesVolumes(match, titles))[number];
  }

  async function passOn(flash) {
    const saved = readMessage(flash);
    if (!saved || !saved.number || !autoTrack()) return;
    addStyles();
    const [media] = await Promise.all([savedMedia(saved), refreshList(LIST_FOCUS_TTL)]);
    if (!media || media.format === 'NOVEL') return;
    const match = await (saved.type === 'anime' ? lookupAnime(media.id, media) : volumeOf(media, saved.number));
    track(match, saved.number);
  }

  function followMalSync() {
    const seen = new WeakSet();
    const messages = new MutationObserver((changes) => {
      for (const node of changes.flatMap(({ addedNodes }) => [...addedNodes])) {
        if (node.classList?.contains('flash')) passOn(node).catch((e) => console.warn('[Natively] MAL-Sync', e));
      }
    });
    // MAL-Sync adds its message boxes next to <body> when it has something to say.
    const look = () => ['flashinfo-div', 'flash-div-bottom'].forEach((id) => {
      const box = document.getElementById(id);
      if (!box || seen.has(box)) return;
      seen.add(box);
      messages.observe(box, { childList: true });
      box.querySelectorAll(':scope > .flash').forEach((flash) => passOn(flash).catch((e) => console.warn('[Natively] MAL-Sync', e)));
    });
    look();
    new MutationObserver(look).observe(document.documentElement, { childList: true });
  }

  // --------------------------------------------------------------- the link

  const JLPT = [[12, 'N5'], [19, 'N4'], [26, 'N3'], [33, 'N2'], [40, 'N1'], [Infinity, 'N1+']];
  const jlpt = (level) => JLPT.find(([max]) => level <= max)[1];

  function createLink(className, href) {
    const link = document.createElement('a');
    link.className = 'natively-link ' + className;
    link.target = '_blank';
    link.rel = 'noopener';
    link.href = href;
    link.textContent = 'Natively …';
    // The Mokuro card underneath opens the series on click.
    link.addEventListener('click', (event) => event.stopPropagation());
    return link;
  }

  function setInfo(link, text) {
    link.dataset.info = text;
    link.title = text;
  }

  function showMatch(link, match) {
    if (!match) {
      link.dataset.state = 'none';
      link.textContent = 'Search Natively';
      setInfo(link, 'No confident match on Natively. Opens a search for this title.');
      return;
    }
    link.href = match.url;
    if (match.level === null) {
      link.dataset.state = 'none';
      link.textContent = 'Natively: not graded';
      setInfo(link, match.title);
      return;
    }
    const band = jlpt(match.level);
    link.dataset.state = match.temporary || match.approx ? 'unsure' : 'ok';
    link.dataset.band = band.replace('+', '');
    link.textContent = `${match.approx ? '≈ ' : ''}Natively L${match.level}${match.temporary ? '?' : ''} · ${band}`;
    setInfo(link, [
      match.title,
      `Level ${match.level}, roughly JLPT ${band}`,
      match.temporary && '? = provisional level, not graded by enough readers yet',
      match.approx && '≈ = closest match, may be a different entry in the series',
    ].filter(Boolean).join('\n'));
  }

  function showError(link) {
    link.dataset.state = 'none';
    link.textContent = 'Search Natively';
    setInfo(link, 'Natively could not be reached. Reload to try again.');
  }

  const addStyles = () => GM_addStyle(`
    .natively-link { --band: 128 128 128; text-decoration: none; white-space: nowrap; }
    .natively-link[data-band="N5"] { --band: 74 222 128; }
    .natively-link[data-band="N4"] { --band: 45 212 191; }
    .natively-link[data-band="N3"] { --band: 96 165 250; }
    .natively-link[data-band="N2"] { --band: 251 191 36; }
    .natively-link[data-band="N1"] { --band: 248 113 113; }
    .natively-link--card {
      display: inline-block; margin-top: 6px; padding: 2px 8px; border-radius: 999px;
      font-size: 12px; line-height: 1.5; color: rgb(var(--band));
      background: rgb(var(--band) / .12); border: 1px solid rgb(var(--band) / .4);
    }
    .natively-link--card:hover { background: rgb(var(--band) / .25); }
    .natively-link--card:not([data-state="ok"]):not([data-state="unsure"]) { color: #9a9a9a; }
    .natively-link[data-state="unsure"] { border-style: dashed; }
    .natively-link--crumb { margin: 0 0 0 10px; }
    .natively-link--button {
      display: inline-flex; align-items: center; height: 36px; padding: 0 12px;
      border-radius: 6px; font-size: 14px; font-weight: 500; color: inherit;
      border: 1px solid rgb(var(--band) / .55); background: rgb(var(--band) / .12);
    }
    .natively-link--button:hover { background: rgb(var(--band) / .25); }
    .natively-link--floating {
      position: fixed; right: 16px; bottom: 16px; z-index: 50; color: #fff; background: #1c1c1c;
    }

    #natively-toast {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; max-width: 340px; padding: 12px 14px;
      border-radius: 10px; border: 1px solid #3f3f46; background: #18181b; color: #fafafa;
      font: 14px/1.45 system-ui, sans-serif; box-shadow: 0 8px 30px rgb(0 0 0 / .45);
    }
    #natively-toast div { margin-top: 10px; display: flex; gap: 8px; }
    #natively-toast button, #natively-toast a {
      padding: 4px 12px; border-radius: 6px; border: 1px solid #52525b; background: transparent;
      color: inherit; font: inherit; text-decoration: none; cursor: pointer;
    }
    #natively-toast .main { background: #22c55e; border-color: #22c55e; color: #052e16; font-weight: 600; }
    #natively-malsync { display: none !important; }

    /* Titles in your Natively library */
    [data-natively-status] { --mine: 156 163 175; }
    [data-natively-status="in_progress"] { --mine: 34 197 94; }
    [data-natively-status="paused"] { --mine: 249 115 22; }
    [data-natively-status="finished"] { --mine: 234 179 8; }
    [data-natively-status="owned"] { --mine: 168 85 247; }
    [data-natively-status="wish_list"] { --mine: 56 189 248; }
    .volume-card[data-natively-status] { position: relative; }
    .volume-card[data-natively-status] .volume-card__cover,
    [data-natively-id][data-natively-status] {
      box-shadow: 0 0 0 3px rgb(var(--mine)), 0 0 20px rgb(var(--mine) / .55) !important;
    }
    .volume-card[data-natively-status]::after,
    [data-natively-id][data-natively-status]::after {
      content: attr(data-natively-label); position: absolute; top: 8px; left: 8px; z-index: 3;
      padding: 2px 8px; border-radius: 999px; pointer-events: none;
      font-size: 12px; font-weight: 700; line-height: 1.5; color: #111; background: rgb(var(--mine));
    }
    /* Bettermelon has its own badges in the top corners. */
    [data-natively-id][data-natively-status]::after { top: auto; bottom: 8px; }
    .natively-link[data-natively-status] { box-shadow: 0 0 0 2px rgb(var(--mine)); }
    .natively-link[data-natively-status]::after {
      content: attr(data-natively-label); margin-left: 8px; padding: 0 7px; border-radius: 999px;
      font-size: 11px; font-weight: 700; line-height: 1.6; color: #111; background: rgb(var(--mine));
    }
  `);

  // ----------------------------------------------------------------- Mokuro

  // The library lists the Japanese title even when cards show another language.
  async function loadMokuro() {
    const library = new Map();
    try {
      const data = await request({ url: 'https://mokuro.moe/catalog/api/library' });
      data.series.forEach((s) => library.set(s.name, s.titles || {}));
    } catch (e) {
      console.warn('[Natively] Mokuro library unavailable, using folder names', e);
    }
    const titlesFor = (name) => {
      const t = library.get(name) || {};
      const folder = name.replace(/\s*\([^)]*\)\s*$/, '');
      return unique([t.native, t.romaji, t.english, folder]);
    };
    async function match(name) {
      const titles = titlesFor(name);
      const cached = readCache('manga:' + titles[0]);
      if (cached !== undefined) return cached;
      const found = await findManga(titles);
      writeCache('manga:' + titles[0], found);
      return found;
    }
    return { library, titlesFor, match };
  }

  // Every volume of a matched series: { number: match }
  async function seriesVolumes(match, titles) {
    const [, key] = (match && !match.approx && match.url.match(/\/series\/([0-9a-f]{10})\//)) || [];
    if (!key) return {};
    const cached = readCache('volumes:' + key);
    if (cached) return cached;
    const volumes = {};
    for (const query of unique([stripVolume(match.title), titles[0]])) {
      for (const item of await searchNatively('books', query, 'all_volumes')) {
        if (item.series_id && shortId(item.series_id) === key && item.series_order) {
          volumes[item.series_order] = volumes[item.series_order] || toMatch(item, false);
        }
      }
      if (Object.keys(volumes).length) break;
    }
    writeCache('volumes:' + key, volumes);
    return volumes;
  }

  // "第03巻", "Vol 3", "v03 (1984)", "azumi_03_mokuro", "少年 上" -> number, else its place in `names`
  function volumeNumber(name, names = []) {
    const text = String(name || '').normalize('NFKC').replace(/[\s_]*mokuro$/i, '').trim();
    const bare = text.replace(/(\s*[([【][^)\]】]*[)\]】])+$/, '').trim();
    const marked =
      text.match(/第\s*(\d+)\s*巻/) || text.match(/(\d+)\s*巻/) ||
      text.match(/(?:^|[^a-z])vol(?:ume)?\.?[\s_-]*(\d+)/i) || text.match(/(?:^|[\s_\-([])v\.?\s*(\d+)/i);
    if (marked) return Number(marked[1]) || null;
    if (/\d+\s*話|(?:^|[^a-z])ch(?:apter)?\.?\s*\d+/i.test(text)) return null; // a chapter, not a volume
    const last = bare.match(/(?:^|[^\d.])(\d{1,3})$/);
    if (last && Number(last[1])) return Number(last[1]);
    return names.indexOf(name) + 1 || null;
  }

  // The reader keeps your place in every volume in its own storage.
  async function startReader() {
    const { library, titlesFor, match } = await loadMokuro();
    const byKey = new Map([...library.keys()].map((name) => [norm(name), name]));
    let current = null;

    const openVolume = () => {
      const [, id] = location.hash.match(/^#\/reader\/[^/]+\/([^/?]+)$/) || [];
      if (!id) return null;
      try {
        const entry = JSON.parse(localStorage.getItem('volumes') || '{}')[decodeURIComponent(id)];
        return entry && entry.series_title ? { id, entry } : null;
      } catch (e) {
        return null;
      }
    };

    async function open({ id, entry }) {
      const reading = { id, wasCompleted: Boolean(entry.completed), synced: malSyncUpdate(), oldPanel: document.getElementById('malp') };
      current = reading;
      publish({ kind: null, volume: null, chapter: null, page: null, pages: null, key: id });
      const name = byKey.get(norm(entry.series_title)) || entry.series_title;
      let names = [];
      if (volumeNumber(entry.volume_title) === null) {
        // The file name holds no number, so go by its place in the catalog.
        names = await request({ url: `https://mokuro.moe/catalog/api/series?name=${encodeURIComponent(name)}` })
          .then((series) => series.volumes.map((v) => v.name)).catch(() => []);
      }
      reading.number = volumeNumber(entry.volume_title, names);
      if (current !== reading) return;
      const titles = titlesFor(name);
      if (reading.number) {
        publish({
          kind: 'manga', series: name, title: library.get(name)?.romaji || titles[titles.length - 1],
          overview: `https://mokuro.moe/catalog#${encodeURIComponent(name)}`,
        });
      }
      const volumes = await seriesVolumes(await match(name), titles);
      reading.match = volumes[reading.number] || null;
    }

    // MAL-Sync would write chapter 0 along with a volume. So it first gets no volume,
    // which only loads your entry; the chapter it shows is then handed back with the volume.
    function handOver(reading) {
      const data = document.querySelector('#malp #MalData');
      if (reading.handedOver || !reading.number || !data || data.style.display === 'none') return;
      if (data.closest('#malp') === reading.oldPanel) return; // still about the previous volume
      if (document.getElementById('LoginMalDiv')) return;
      const input = document.querySelector('#malp #malEpisodes');
      const chapter = document.getElementById('AddMalDiv') ? 0 : Number(input && input.value);
      if (!input || !Number.isInteger(chapter)) return;
      reading.handedOver = true;
      publish({ chapter, volume: reading.number });
    }

    function tick() {
      const now = openVolume();
      if (!now) {
        if (current) publish({ kind: null, volume: null, chapter: null, key: '' });
        current = null;
        return;
      }
      if (!current || current.id !== now.id) {
        open(now).catch((e) => console.warn('[Natively]', e));
        return;
      }
      const { entry } = now;
      const counter = [...document.querySelectorAll('#page-num p')].pop();
      const pages = Number(((counter && counter.textContent.match(/\/\s*(\d+)\s*$/)) || [])[1]) || 0;
      if (pages && !entry.completed) publish({ page: Math.min(entry.progress || 0, pages), pages });
      else publish({ page: entry.completed ? 1 : 0, pages: 1 });
      handOver(current);
      const synced = malSyncUpdate();
      const finished = (entry.completed && !current.wasCompleted) || (synced && synced !== current.synced);
      if (finished && current.match) track(current.match);
    }

    tick();
    setInterval(tick, 1000);
  }

  async function startMokuro() {
    const grid = document.getElementById('catalog-grid');
    const breadcrumb = document.getElementById('breadcrumb');
    if (!grid) return;

    const { titlesFor, match: seriesMatch } = await loadMokuro();

    const queue = createQueue(seriesMatch);

    // `host` is the element that gets highlighted: the card, or the link itself.
    function enqueue(name, link, host) {
      const show = (match, error) => {
        if (error) showError(link);
        else {
          showMatch(link, match);
          highlight(host, match);
        }
      };
      const cached = readCache('manga:' + titlesFor(name)[0]);
      if (cached !== undefined) show(cached);
      else queue.add(name, link, show);
    }

    // Only look up what is on screen; drop cards that scroll away before their turn.
    const visible = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const name = target.dataset.series;
        const link = target.querySelector('.natively-link');
        if (!link || link.dataset.state) {
          visible.unobserve(target);
        } else if (isIntersecting) {
          enqueue(name, link, target);
        } else {
          queue.drop(name, link);
        }
      }
    }, { rootMargin: '200px' });

    function decorateCards() {
      // Cards with data-volume are single volumes inside an opened series.
      grid.querySelectorAll('.volume-card[data-series]:not([data-volume])').forEach((card) => {
        if (card.querySelector('.natively-link')) return;
        const info = card.querySelector('.volume-card__info') || card;
        info.append(createLink('natively-link--card', searchPage('books', titlesFor(card.dataset.series)[0])));
        visible.observe(card);
      });
    }

    function decorateBreadcrumb() {
      if (!breadcrumb) return;
      const volume = grid.querySelector('.volume-card[data-volume]');
      const existing = breadcrumb.querySelector('.natively-link');
      if (!volume) {
        if (existing) existing.remove();
        return;
      }
      if (existing) return;
      const name = volume.dataset.series;
      const link = createLink('natively-link--card natively-link--crumb', searchPage('books', titlesFor(name)[0]));
      breadcrumb.append(link);
      enqueue(name, link, link);
    }

    // Inside a series: each volume links to its own Natively page and shows its status.
    const volumesOf = new Map(); // series name -> promise
    async function decorateVolumes() {
      const cards = [...grid.querySelectorAll('.volume-card[data-volume]')];
      if (!cards.length) return;
      const name = cards[0].dataset.series;
      const names = cards.map((card) => card.dataset.volume);
      try {
        if (!volumesOf.has(name)) {
          volumesOf.set(name, seriesMatch(name).then((match) => seriesVolumes(match, titlesFor(name))));
        }
        const volumes = await volumesOf.get(name);
        cards.forEach((card, index) => {
          const volume = volumes[volumeNumber(names[index], names)];
          if (!volume || card.querySelector('.natively-link')) return;
          const link = createLink('natively-link--card', volume.url);
          (card.querySelector('.volume-card__info') || card).append(link);
          showMatch(link, volume);
          highlight(card, volume);
        });
      } catch (e) {
        volumesOf.delete(name);
        console.warn('[Natively] Volumes unavailable', e);
      }
    }

    const refresh = () => {
      decorateCards();
      decorateBreadcrumb();
      decorateVolumes();
    };
    new MutationObserver(refresh).observe(grid, { childList: true });
    if (breadcrumb) new MutationObserver(decorateBreadcrumb).observe(breadcrumb, { childList: true });
    refresh();
  }

  // ------------------------------------------------------------ Bettermelon

  function startBettermelon() {
    let currentId = null;
    let link = null;
    let waited = 0;
    let currentMatch = null;
    let watched = null;

    async function load(id, target) {
      try {
        let match = readCache('anime:' + id);
        const info = fetchAnime(id);
        // MAL-Sync reads the MyAnimeList id from here instead of searching by title.
        info.then((media) => publish({ kind: 'anime', id, mal: media.idMal || '' })).catch(() => {});
        if (!match) {
          const media = await info;
          target.href = searchPage('videos', stripSeason(media.title.native || media.title.romaji));
          match = await lookupAnime(id, media);
        }
        showMatch(target, match);
        highlight(target, match);
        if (id === currentId) currentMatch = match;
      } catch (e) {
        console.warn('[Natively]', e);
        showError(target);
      }
    }

    // Covers on the home and browse pages: highlighted when in your list.
    const queue = createQueue(lookupAnime);

    const visible = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const id = target.dataset.nativelyId;
        if (!isIntersecting) {
          queue.drop(id, target);
          continue;
        }
        const show = (match) => {
          if (target.dataset.nativelyId !== id) return; // reused for another anime
          highlight(target, match);
          visible.unobserve(target);
        };
        const cached = readCache('anime:' + id);
        if (cached !== undefined) show(cached);
        else {
          fetchAnime(id).catch(() => {}); // joins the shared AniList request
          queue.add(id, target, show);
        }
      }
    }, { rootMargin: '100px' });

    function coverId(img) {
      if (img.dataset.animeId) return img.dataset.animeId;
      const source = decodeURIComponent(img.getAttribute('src') || '');
      const found = source.match(/\/anime\/cover\/\w+\/[a-z]*(\d+)[-.]/);
      return found && found[1];
    }

    function scanCovers() {
      if (!myList) return;
      document.querySelectorAll('main img').forEach((img) => {
        const id = coverId(img);
        const cover = img.parentElement;
        if (!id || !cover || cover.dataset.nativelyId === id) return;
        // React may reuse a cover for a different anime, so start it over.
        visible.unobserve(cover);
        ['nativelyUrl', 'nativelyStatus', 'nativelyLabel'].forEach((name) => delete cover.dataset[name]);
        cover.dataset.nativelyId = id;
        visible.observe(cover);
      });
    }

    // The row under the player holding the date, "Add to list" and "Source".
    function findRow() {
      const label = [...document.querySelectorAll('main span')].find((s) => s.textContent.trim() === 'Source');
      return label && label.parentElement && label.parentElement.parentElement;
    }

    // Watched once most of the episode has played, or as soon as MAL-Sync says so.
    function trackVideo(id, episode) {
      const key = `${id}/${episode}`;
      if (!watched || watched.key !== key) watched = { key, ready: false, at: Date.now() };
      const video = [...document.querySelectorAll('video')].find((v) => v.duration > 60);
      const played = video ? video.currentTime / video.duration : 0;
      // The player still shows the last episode for a moment after switching.
      if (!watched.ready) {
        watched.ready = (video && played < WATCHED_AT) || Date.now() - watched.at > 10000;
        watched.synced = malSyncUpdate();
        return;
      }
      const synced = malSyncUpdate();
      if (synced && synced === watched.synced) return;
      if (synced || played >= WATCHED_AT) track(currentMatch, episode);
    }

    // Single-page app: the address and the row can both change without a page load.
    function tick() {
      scanCovers();
      const [, page, id = null, episode] =
        location.pathname.match(/^\/(watch|info)\/(\d+)(?:\/(\d+))?/) || []; // Bettermelon uses AniList ids
      if (id !== currentId) {
        if (link) link.remove();
        currentId = id;
        currentMatch = null;
        waited = 0;
        link = id ? createLink('natively-link--button', `${NATIVELY}/search/jpn/videos/`) : null;
        if (link) load(id, link);
      }
      if (!link) return;
      if (page === 'watch' && episode) trackVideo(id, Number(episode));
      const row = page === 'info' ? document.querySelector('main h1, h1')?.parentElement : findRow();
      if (row) {
        link.classList.remove('natively-link--floating');
        if (link.parentElement !== row) row.append(link);
      } else if (!link.isConnected && ++waited > 16) {
        // Layout changed or still missing after 8s: keep the link reachable.
        link.classList.add('natively-link--floating');
        document.body.append(link);
      }
    }

    tick();
    setInterval(tick, 500);
  }

  if (!HOME) {
    followMalSync();
    return;
  }
  addStyles();
  if (location.hostname === 'learnnatively.com') {
    sendPending();
    return;
  }
  // Drop levels saved by older versions of this script.
  GM_listValues().filter((key) => key.startsWith('v1:')).forEach((key) => GM_deleteValue(key));
  refreshList(LIST_TTL);
  if (location.hostname === 'mokuro.moe') {
    if (location.pathname.startsWith('/catalog')) startMokuro();
  } else if (location.hostname === 'reader.mokuro.app') startReader();
  else startBettermelon();
})();
