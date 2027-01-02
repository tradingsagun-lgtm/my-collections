// Where live rows get their titles. Uses Node built-ins and title-index.js
// only, never another project file: both files are also published to the
// GitHub repository, where a scheduled job uses them to refresh the rows while
// the PC is off. Keep it that way.
//
// Sources (see docs/sources.md):
//   index     Our own index of every movie and series (IMDb data files), with
//             country and language from Wikidata. No key.
//   wikipedia Latest releases in one language, from Wikipedia's yearly film lists,
//             matched to our index. No key.
//   cinemeta  Stremio's own lists: Popular, New this year, Top rated. No key.
//   mdblist   Any PUBLIC list on mdblist.com, read through its JSON export. No key.
const titleIndex = require('./title-index');

const CINEMETA = 'https://v3-cinemeta.strem.io';
const TYPES = ['movie', 'series'];
const LISTS = {
  top: 'Popular',
  year: 'New this year',
  imdbRating: 'Top rated'
};
const LIMITS = [25, 50, 100, 200, 300];
const SOURCES = { index: 'Our own index (every title)', wikipedia: 'Latest releases by language', cinemeta: "Stremio's own lists", mdblist: 'A public MDBList list' };

// Rules that narrow a source into a list of our own, e.g. "popular series from
// the last two years" or "top rated Korean-language thrillers".
const FILTERS = {
  sinceYears: [0, 1, 2, 3, 5, 10, 15, 20, 30],   // 0 = any year; 2 = this year and last year (see firstYearOf)
  minRating: [0, 6, 6.5, 7, 7.5, 8],        // IMDb rating; unrated titles are dropped when above 0
  maxRating: [0, 5, 6, 6.5, 7, 7.5, 8, 8.5, 9],   // 0 = no upper limit. 9 is useful with few votes: scores above it are rarely genuine
  runtimeMin: [0, 60, 90, 120],             // minutes; titles with no known runtime are dropped when set
  runtimeMax: [0, 90, 120, 150, 180],       // 0 = no upper limit
  countries: Object.keys(titleIndex.COUNTRIES),
  sort: { source: 'In list order', rating: 'Best rated first', newest: 'Newest first', title: 'Title A–Z' },
  // Only for the index source:
  minVotes: [100, 1000, 3000, 5000, 10000, 25000, 100000],   // how well known a title must be
  maxVotes: [0, 5000, 10000, 25000, 100000],            // 0 = no ceiling; a ceiling finds the well rated titles few have seen
  newSeason: [0, 30, 90, 180, 365],                     // series only: a later season began in the last so many days
  languages: Object.keys(titleIndex.LANGUAGES),
  platforms: Object.keys(titleIndex.PLATFORMS),       // made for or distributed by; not current availability
  indexGenres: titleIndex.GENRES,
  indexSort: { votes: 'Most voted first', rating: 'Best rated first', weighted: 'Best rated first, votes counted', newest: 'Newest first', title: 'Title A–Z' },
  // Only for the latest-releases source:
  releaseLanguages: titleIndex.WIKIPEDIA_LANGUAGES
};
const MAX_GENRES = 6;
// How far down one of Stremio's lists to look for titles that pass the rules:
// 20 pages is about 1,000 titles. Movie pages are slow (about 2 seconds each).
const MAX_SCAN_PAGES = 20;

// Accepts "https://mdblist.com/lists/<user>/<list>" (with or without /json) or "<user>/<list>".
function parseMdblist(text) {
  const m = String(text || '').trim().match(/^(?:https?:\/\/(?:www\.)?mdblist\.com\/lists\/)?([A-Za-z0-9_-]{1,60})\/([A-Za-z0-9_-]{1,100})(?:\/json)?\/?$/i);
  if (!m) throw new Error('that is not an MDBList list address (expected mdblist.com/lists/<user>/<list>)');
  return { user: m[1], slug: m[2] };
}

const pick = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;

// The rules shared by the index and Stremio-list sources, in canonical form.
function rulesOf(def) {
  const year = value => { const n = Math.trunc(Number(value)); return n >= 1900 && n <= 2100 ? n : 0; };
  const genres = value => [...new Set((Array.isArray(value) ? value : []).map(g => String(g).replace(/[^\w &-]/g, '').slice(0, 30)).filter(Boolean))].slice(0, MAX_GENRES);
  const country = pick(def.country, FILTERS.countries, '');
  return {
    sinceYears: pick(Number(def.sinceYears), FILTERS.sinceYears, 0),
    yearFrom: year(def.yearFrom),                       // exact years; 0 = open-ended
    yearTo: year(def.yearTo),
    minRating: pick(Number(def.minRating), FILTERS.minRating, 0),
    maxRating: pick(Number(def.maxRating), FILTERS.maxRating, 0),
    includeGenres: genres(def.includeGenres),           // must have every one of these
    excludeGenres: genres(def.excludeGenres),           // must have none of these
    country,
    excludeCountries: (Array.isArray(def.excludeCountries) ? def.excludeCountries : []).filter(c => FILTERS.countries.includes(c) && c !== country),
    runtimeMin: pick(Number(def.runtimeMin), FILTERS.runtimeMin, 0),
    runtimeMax: pick(Number(def.runtimeMax), FILTERS.runtimeMax, 0),
    excludeMyRows: Boolean(def.excludeMyRows)           // leave out titles already in the hand-picked rows
  };
}

// Validates a definition and returns it in canonical form. Throws on anything unknown.
function normalise(def) {
  if (!def || !SOURCES[def.source]) throw new Error('unknown live source');
  if (!TYPES.includes(def.type)) throw new Error('unknown live type');
  const limit = pick(Number(def.limit), LIMITS, 50);
  if (def.source === 'mdblist') {
    const { user, slug } = def.url ? parseMdblist(def.url) : parseMdblist(`${def.user}/${def.slug}`);
    return { source: 'mdblist', user, slug, type: def.type, limit };
  }
  if (def.source === 'wikipedia') {
    if (!FILTERS.releaseLanguages.includes(def.language)) throw new Error('choose a language for the latest-releases row');
    if (def.type !== 'movie') throw new Error('latest releases are available for movies only');
    return {
      source: 'wikipedia', type: 'movie', limit, language: def.language,
      minRating: pick(Number(def.minRating), FILTERS.minRating, 0),
      minVotes: pick(Number(def.minVotes), FILTERS.minVotes, 100),
      excludeMyRows: Boolean(def.excludeMyRows)
    };
  }
  if (def.source === 'index') {
    return {
      source: 'index', type: def.type, limit, ...rulesOf(def),
      minVotes: pick(Number(def.minVotes), FILTERS.minVotes, 1000),
      language: pick(def.language, FILTERS.languages, ''),   // original language
      // ...or any of these. With both given, a title in any of them counts.
      languages: [...new Set(Array.isArray(def.languages) ? def.languages : [])].filter(l => FILTERS.languages.includes(l) && l !== def.language),
      // At least one of these genres ("Sci-Fi & Fantasy"); "includeGenres" is all of them.
      anyGenres: [...new Set(Array.isArray(def.anyGenres) ? def.anyGenres : [])].filter(g => FILTERS.indexGenres.includes(g)),
      maxVotes: pick(Number(def.maxVotes), FILTERS.maxVotes, 0),
      newSeason: def.type === 'series' ? pick(Number(def.newSeason), FILTERS.newSeason, 0) : 0,
      platform: pick(def.platform, FILTERS.platforms, ''),   // made for or distributed by this platform
      // ...or by any of these. With both given, a title on any of them counts.
      platforms: [...new Set(Array.isArray(def.platforms) ? def.platforms : [])].filter(p => FILTERS.platforms.includes(p) && p !== def.platform),
      sort: pick(def.sort, Object.keys(FILTERS.indexSort), 'votes')
    };
  }
  if (!LISTS[def.list]) throw new Error('unknown live list');
  // "New this year" is filtered by year, so it cannot also take a genre.
  const genre = def.list === 'year' ? '' : String(def.genre || '').replace(/[^\w &-]/g, '').slice(0, 30);
  const rules = rulesOf(def);
  return {
    source: 'cinemeta', list: def.list, type: def.type, genre, limit, ...rules,
    countryOnly: Boolean(rules.country && def.countryOnly),   // true = made in that country alone, no co-productions
    sort: pick(def.sort, Object.keys(FILTERS.sort), 'source')
  };
}
// The first year a "last N years" rule takes in. Years are calendar years, so on 1 January "last 2 years" fell to one
// year and a day, and those rows lost a year of titles overnight (2027: 1,600 of them). So from January to June
// the year before counts too (v1.96.0). "This year only" has its own way: needsLastYear.
const firstYearOf = (sinceYears, now = new Date()) => now.getFullYear() - sinceYears + 1 - (sinceYears > 1 && now.getMonth() < 6 ? 1 : 0);

const hasRules = d => Boolean(d.sinceYears || d.yearFrom || d.yearTo || d.minRating || d.maxRating || d.includeGenres.length ||
  d.excludeGenres.length || d.country || d.excludeCountries.length || d.runtimeMin || d.runtimeMax || d.excludeMyRows || d.sort !== 'source');

// Identifies a definition. Rules left at "off" are omitted, so adding a new
// kind of rule later does not change the signature of existing rows.
const signature = def => {
  const d = normalise(def);
  const on = Object.keys(d).sort().filter(k => !(d[k] === 0 || d[k] === '' || d[k] === false || (Array.isArray(d[k]) && !d[k].length) || (k === 'sort' && d[k] === 'source')));
  return JSON.stringify(Object.fromEntries(on.map(k => [k, d[k]])));
};

// The rules of a definition in words, e.g. ["last 2 years", "rated 7+"].
function ruleWords(d) {
  return [
    d.newSeason ? `a new season in the last ${d.newSeason} days` : '',
    d.sinceYears === 1 ? 'this year only' : d.sinceYears ? `last ${d.sinceYears} years` : '',
    d.yearFrom && d.yearTo ? `${d.yearFrom}–${d.yearTo}` : d.yearFrom ? `from ${d.yearFrom}` : d.yearTo ? `up to ${d.yearTo}` : '',
    d.minRating && d.maxRating ? `rated ${d.minRating}–${d.maxRating}` : d.minRating ? `rated ${d.minRating}+` : d.maxRating ? `rated up to ${d.maxRating}` : '',
    d.includeGenres.length ? (d.source === 'index' ? '' : 'also ') + d.includeGenres.join(' + ').toLowerCase() : '',
    (d.anyGenres || []).length ? d.anyGenres.join(' or ').toLowerCase() : '',
    d.excludeGenres.length ? 'no ' + d.excludeGenres.join(', ').toLowerCase() : '',
    d.platform || (d.platforms || []).length ? `${[d.platform, ...(d.platforms || [])].filter(Boolean).join(', ')} originals and exclusives` : '',
    (d.languages || []).length > 3 ? `in any of ${d.languages.length + (d.language ? 1 : 0)} languages`
      : d.language || (d.languages || []).length ? `${[d.language, ...(d.languages || [])].filter(Boolean).join(' or ')}-language` : '',
    d.country ? d.country + (d.source === 'index' ? '' : d.countryOnly ? ' only' : ' incl. co-productions') : '',
    d.excludeCountries.length ? 'not ' + d.excludeCountries.join(', ') : '',
    d.runtimeMin && d.runtimeMax ? `${d.runtimeMin}–${d.runtimeMax} min` : d.runtimeMin ? `${d.runtimeMin}+ min` : d.runtimeMax ? `up to ${d.runtimeMax} min` : '',
    d.excludeMyRows ? 'not already in my rows' : ''
  ].filter(Boolean);
}

// "Popular thriller movies", "Our index: series, last 2 years, most voted first", ...
function describe(def) {
  const d = normalise(def);
  const kind = d.type === 'movie' ? 'movies' : 'series';
  if (d.source === 'mdblist') return `MDBList ${d.user}/${d.slug} (${kind})`;
  if (d.source === 'wikipedia') return [`Latest ${d.language} movies, newest release first`, d.minRating ? `rated ${d.minRating}+` : '',
    d.minVotes > 100 ? `${d.minVotes.toLocaleString('en')}+ votes` : '', d.excludeMyRows ? 'not already in my rows' : ''].filter(Boolean).join(', ');
  if (d.source === 'index') {
    const votes = d.maxVotes ? `${d.minVotes.toLocaleString('en')} to ${d.maxVotes.toLocaleString('en')} votes` : `${d.minVotes.toLocaleString('en')}+ votes`;
    return [`Our index: ${kind}`, ...ruleWords(d), votes, FILTERS.indexSort[d.sort].toLowerCase()].join(', ');
  }
  const base = [LISTS[d.list].replace(' this year', ''), d.genre.toLowerCase(), kind, d.list === 'year' ? 'this year' : ''].filter(Boolean).join(' ');
  return [base, ...ruleWords(d), d.sort !== 'source' ? FILTERS.sort[d.sort].toLowerCase() : ''].filter(Boolean).join(', ');
}

// "Best rated, votes counted" (v1.105.0): a rating counts as much as there are votes behind it. Every title starts with
// 25,000 votes of 6.5, so an 8.9 from 19,000 fans stands below an 8.4 from 840,000 people.
const weighed = (rating, votes) => (votes * rating + 25000 * 6.5) / (votes + 25000);

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`source answered ${res.status}`);
  return res.json();
}

// The fields Stremio shows for a title in a row.
const preview = (m, type) => ({
  id: m.id, type, name: m.name, poster: m.poster, posterShape: 'poster',
  releaseInfo: m.releaseInfo, imdbRating: m.imdbRating, genres: m.genres,
  director: m.director, description: m.description,
  released: m.released   // the release date, where Stremio's metadata has one: the index only knows the year
});

// Posters, descriptions and release dates for a list of ids, from Cinemeta,
// eight at a time. A title is looked up once: first the row's own previous
// titles are reused, then a store shared by every row (many titles sit in
// several rows), and only then the network. basic(i) supplies what to show if
// Cinemeta has nothing. needDate: also look up titles whose stored copy has no
// release date, for rows ordered by it.
// A title is asked for again when its details may have changed (detailsDue, v1.101.0), at most AGAIN_AN_HOUR of
// them for all rows together, so that it is spread over the refreshes.
const AGAIN_AN_HOUR = 120, DAY_MS = 864e5;
let asked = { hour: 0, n: 0 };
function mayAskAgain() {
  const hour = Math.floor(Date.now() / 36e5);
  if (asked.hour !== hour) asked = { hour, n: 0 };
  return asked.n++ < AGAIN_AN_HOUR;
}
function detailsDue(m, at, now = Date.now()) {
  const age = at ? now - Date.parse(at) : Infinity;
  const recent = parseInt(m.releaseInfo, 10) >= new Date(now).getFullYear() - 1;   // dates and summaries of new titles are still being filled in
  if (!m.poster) return age > DAY_MS;
  return recent ? age > 7 * DAY_MS : (!m.description || !(m.genres || []).length || !m.released) && age > 30 * DAY_MS;
}
// Two copies of a title's details as one: what the newer has, and the older's where the newer has nothing (an
// answer without a poster or a summary must not take away the one we had).
const filled = (older, newer) => ({ ...older, ...Object.fromEntries(Object.entries(newer || {}).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))) });
async function enrich(ids, type, known, basic, needDate = false) {
  const shared = titleIndex.readMetaStore();
  const metas = new Array(ids.length);
  const fresh = {};
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(ids.slice(i, i + 8).map(async (id, j) => {
      // at: when the details were read; it stays in the store.
      const { at, ...have } = filled(known[id], shared[`${type}:${id}`]);
      // (One without a poster too: Stremio's metadata has none for some. It is asked for again after a day.)
      if (have.poster || at) {
        if (!detailsDue(have, at) && !(needDate && !have.released && !at) || !mayAskAgain()) { metas[i + j] = have; return; }
      }
      try {
        const { meta } = await getJson(`${CINEMETA}/meta/${type}/${id}.json`);
        if (!meta || !meta.name) throw new Error('no metadata');
        metas[i + j] = filled(have, preview({ ...meta, id }, type));
        fresh[`${type}:${id}`] = { ...metas[i + j], at: new Date().toISOString() };
      } catch (e) {
        metas[i + j] = have.poster || at ? have : known[id] || { id, type, posterShape: 'poster', poster: `https://images.metahub.space/poster/medium/${id}/img`, ...basic(i + j) };
      }
    }));
  }
  if (Object.keys(fresh).length) titleIndex.writeMetaStore({ ...titleIndex.readMetaStore(), ...fresh });   // as it is now: other rows may have added theirs
  return metas;
}

// The release days of the titles that have none: { id: day }. Films from Wikidata; series from Stremio's own episode
// list, the first day of the first season (v1.106.0).
async function missingDays(metas, type) {
  const without = metas.filter(m => !m.released).map(m => m.id);
  if (!without.length) return {};
  if (type === 'movie') return titleIndex.releaseDates(without);
  const starts = await titleIndex.seasonStarts(without, { first: true });
  return Object.fromEntries(Object.entries(starts).filter(([, s]) => s[1]).map(([id, s]) => [id, s[1]]));
}

// The series with a new season, for rows with that rule: { id: { season, day } }. Only series that may still run are
// asked about, the best known first. Too few answers is an error: the row then keeps its last good titles.
const MOST_ASKED = 800;
async function newSeasons(d, test) {
  await titleIndex.ensureIndex();
  const thisYear = new Date().getFullYear();
  const running = titleIndex.loadIndex().filter(t => test(t) && (!t.endYear || t.endYear >= thisYear - 1)).sort((a, b) => b.votes - a.votes).slice(0, MOST_ASKED);
  const starts = await titleIndex.seasonStarts(running.map(t => t.id));
  if (Object.keys(starts).length < running.length * 0.8) throw new Error('the episode lists could not be read');
  return Object.fromEntries(Object.entries(starts).map(([id, s]) => [id, titleIndex.newSeasonOf(s, d.newSeason)]).filter(([, n]) => n));
}
// "Season 6 began on 16 Sep 2026." in front of a series' summary.
const SEASON_NOTE = /^Season \d+ began on \d+ \w+ \d{4}\.\s*/;
function seasonNote(n, description) {
  const day = new Date(n.day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');
  return `Season ${n.season} began on ${day}. ${String(description || '').replace(SEASON_NOTE, '')}`.trim();
}

// ---- what IMDb says of a title ----
// A title as shown, with its name, year, rating and genres from our index (v1.100.0). Cinemeta often gives the year
// of release in the United States (Schindler's List 1994, made 1993), so one film had two years in two rows, and
// its genres differ: the filter needs both (IMDb's file names three at most, without Cinemeta's others).
const yearsOf = t => t.type !== 'series' || t.endYear === t.year ? String(t.year) : `${t.year}–${t.endYear || ''}`;
const official = (m, t) => ({ ...m, ...(t.name ? { name: t.name } : {}), releaseInfo: yearsOf(t), ...(t.rating ? { imdbRating: String(t.rating) } : {}),
  genres: [...new Set([...(t.genres || []), ...(m.genres || [])])] });

// ---- source: our own index ----
// The rules of an index row as a test of one title from the index: true if the title belongs in the row
// (before the row is cut to its size). Used to fill the row, and on the PC to find a title's best row.
// asKept: see wikipediaFilms in title-index.js.
// For a film row of "any of these genres": Wikidata's films of them beside IMDb's (FINER_GENRES). { genre: Set of ids }
async function finerGenres(d) {
  const of = {};
  if (d.type === 'movie') for (const g of d.anyGenres) if (titleIndex.FINER_GENRES[g]) of[g] = await titleIndex.wikidataSet('genre', g);
  return of;
}
async function indexFilter(d, exclude = new Set(), { asKept = false } = {}) {
  const inCountry = d.country ? await titleIndex.wikidataSet('country', d.country) : null;
  let inLanguage = d.language ? await titleIndex.wikidataSet('language', d.language) : null;
  // Wikidata is slow to record the language of recent regional films; Wikipedia's
  // yearly lists know them. Where the row covers ten years or fewer, add those lists.
  if (inLanguage && titleIndex.WIKIPEDIA_LANGUAGES.includes(d.language) && d.type === 'movie') {
    const thisYear = new Date().getFullYear();
    const from = Math.max(d.yearFrom || 0, d.sinceYears ? firstYearOf(d.sinceYears) : 0);
    const to = Math.min(d.yearTo || thisYear, thisYear);
    if (from && to - from < 10) {
      inLanguage = new Set(inLanguage);
      // If a list cannot be had at all, this throws and the row keeps its last good titles. Carrying
      // on with Wikidata alone would quietly publish a thinner list, and the PC and GitHub could disagree.
      for (let y = to; y >= from; y--) for (const film of await titleIndex.wikipediaFilms(d.language, y, undefined, { asKept })) inLanguage.add(film.id);
    }
  }
  // Several languages: a title counts if it is in any of them.
  if (d.languages.length) {
    inLanguage = new Set(inLanguage || []);
    for (const l of d.languages) for (const id of await titleIndex.wikidataSet('language', l)) inLanguage.add(id);
  }
  // One platform or several: a title counts if it belongs to any of them.
  const wanted = [d.platform, ...d.platforms].filter(Boolean);
  let onPlatform = null;
  if (wanted.length) {
    onPlatform = new Set();
    for (const p of wanted) for (const id of await titleIndex.wikidataSet('platform', p)) onPlatform.add(id);
  }
  const notCountries = await Promise.all(d.excludeCountries.map(c => titleIndex.wikidataSet('country', c)));
  const firstYear = firstYearOf(d.sinceYears);
  const finer = await finerGenres(d);
  const test = t =>
    t.type === d.type && t.votes >= d.minVotes && (!d.maxVotes || t.votes < d.maxVotes) &&
    (!d.sinceYears || t.year >= firstYear) && (!d.yearFrom || t.year >= d.yearFrom) && (!d.yearTo || t.year <= d.yearTo) &&
    (!d.minRating || t.rating >= d.minRating) && (!d.maxRating || t.rating <= d.maxRating) &&
    d.includeGenres.every(g => t.genres.includes(g)) && !d.excludeGenres.some(g => t.genres.includes(g)) &&
    (!d.anyGenres.length || d.anyGenres.some(g => t.genres.includes(g) || (finer[g] && finer[g].has(t.id)))) &&
    (!d.runtimeMin || t.runtime >= d.runtimeMin) && (!d.runtimeMax || (t.runtime && t.runtime <= d.runtimeMax)) &&
    (!inCountry || inCountry.has(t.id)) && (!inLanguage || inLanguage.has(t.id)) && (!onPlatform || onPlatform.has(t.id)) && !notCountries.some(s => s.has(t.id)) &&
    !(d.excludeMyRows && exclude.has(t.id));
  if (!d.newSeason) return test;
  const began = await newSeasons(d, test);
  return Object.assign(t => Boolean(began[t.id]) && test(t), { began });
}
async function fetchIndexList(d, known, exclude) {
  await titleIndex.ensureIndex();
  const fits = await indexFilter(d, exclude), began = fits.began || {};   // began: the new seasons, with that rule
  const picked = titleIndex.loadIndex().filter(fits);
  const order = {
    votes: (a, b) => b.votes - a.votes,
    rating: (a, b) => b.rating - a.rating || b.votes - a.votes,
    weighted: (a, b) => weighed(b.rating, b.votes) - weighed(a.rating, a.votes),
    newest: (a, b) => (began[a.id] && began[b.id] ? began[b.id].day.localeCompare(began[a.id].day) : b.year - a.year) || b.votes - a.votes,
    title: (a, b) => a.name.localeCompare(b.name)
  }[d.sort];
  const top = picked.sort(order).slice(0, d.limit);
  const byDate = d.sort === 'newest';
  const metas = await enrich(top.map(t => t.id), d.type, known, i => ({
    name: top[i].name, genres: top[i].genres,
    releaseInfo: yearsOf(top[i])
  }), byDate);
  // The index is refreshed daily, so its title and rating are the current ones.
  const finer = Object.entries(await finerGenres(d)), days = byDate ? await missingDays(metas, d.type) : {};
  const out = metas.map((m, i) => {
    const o = { ...official(m, top[i]), ...(days[m.id] ? { released: days[m.id] } : {}),
      ...(began[m.id] ? { released: began[m.id].day, description: seasonNote(began[m.id], m.description) } : {}), year: top[i].year, votes: top[i].votes };
    return { ...o, genres: [...new Set([...o.genres, ...finer.filter(([, s]) => s.has(m.id)).map(([g]) => g)])] };   // so Stremio's genre filter finds it too
  });
  // "Newest first": the index knows only the year, so the titles chosen are put in order of their
  // actual release date where Stremio's metadata has one (a title without one goes to the start of its year).
  if (byDate) {
    // The spares (this PC only) are put in order by themselves, after the row: mixed in, they made the row
    // differ from the one GitHub fetches without them (v1.95.0).
    const newest = (a, b) => latestFirst(a, b) || b.votes - a.votes, size = d.limit - (d.spare || 0);
    out.splice(0, out.length, ...out.slice(0, size).sort(newest), ...out.slice(size).sort(newest));
  }
  const result = out.map(({ year, votes, ...m }) => m);
  result.matched = picked.length;   // how many titles met the rules, before the row was cut to its size
  return result;
}

// ---- source: latest releases in one language ----
// Wikipedia's lists for this year and last say which films exist and when they
// released (the page's own release day, else Wikidata's date); our index says which of them are real, rated movies. A film shows
// up once it has released and has at least 100 IMDb votes.
async function fetchLatestReleases(d, known, exclude) {
  const year = new Date().getFullYear();
  const today = new Date().toISOString().slice(0, 10);
  const listed = [...await titleIndex.wikipediaFilms(d.language, year), ...await titleIndex.wikipediaFilms(d.language, year - 1)];
  await titleIndex.ensureIndex();
  const index = new Map(titleIndex.loadIndex().map(t => [t.id, t]));
  const seen = new Set();
  const picked = [];
  for (const film of listed) {
    const t = index.get(film.id);
    if (!t || t.type !== 'movie' || seen.has(film.id)) continue;
    seen.add(film.id);
    if (t.year < year - 1 || t.votes < d.minVotes || (d.minRating && t.rating < d.minRating)) continue;
    if (film.date && film.date > today) continue;                 // announced, not out yet
    if (d.excludeMyRows && exclude.has(film.id)) continue;
    // No known date: place it at the start of its year.
    picked.push({ ...t, released: film.date && !film.date.endsWith('-00') ? film.date : `${t.year}-00-00` });
  }
  const top = picked.sort((a, b) => b.released.localeCompare(a.released) || b.votes - a.votes).slice(0, d.limit);
  const metas = await enrich(top.map(t => t.id), 'movie', known, i => ({ name: top[i].name, genres: top[i].genres, releaseInfo: String(top[i].year) }));
  // released: the date the row is sorted by, before the one in Stremio's metadata (often a festival or
  // another country), so the manager can tell when the newest title in the row came out.
  const dated = i => top[i].released.endsWith('-00') ? {} : { released: top[i].released };
  return metas.map((m, i) => ({ ...official(m, top[i]), ...dated(i) }));
}

// ---- source: Stremio's own lists ----
async function fetchCinemetaList(d, exclude, listYear = new Date().getFullYear()) {
  const filter = d.list === 'year' ? `genre=${listYear}` : d.genre ? `genre=${encodeURIComponent(d.genre)}` : '';
  // The rules of this row. A series counts by the year it started.
  const firstYear = firstYearOf(d.sinceYears);
  const yearOf = m => parseInt(m.releaseInfo, 10) || Number(m.year) || 0;
  const passes = m => {
    const year = yearOf(m);
    if (d.sinceYears && !(year >= firstYear)) return false;
    if (d.yearFrom && !(year >= d.yearFrom)) return false;
    if (d.yearTo && !(year && year <= d.yearTo)) return false;
    const rating = parseFloat(m.imdbRating);
    if (d.minRating && !(rating >= d.minRating)) return false;
    if (d.maxRating && !(rating <= d.maxRating)) return false;
    const has = m.genres || m.genre || [];
    if (!d.includeGenres.every(g => has.includes(g)) || d.excludeGenres.some(g => has.includes(g))) return false;
    if (d.country || d.excludeCountries.length) {
      const made = String(m.country || '').split(',').map(s => s.trim()).filter(Boolean);
      if (d.country && (!made.includes(d.country) || (d.countryOnly && made.length !== 1))) return false;
      if (d.excludeCountries.some(c => made.includes(c))) return false;
    }
    const minutes = parseInt(m.runtime, 10);
    if (d.runtimeMin && !(minutes >= d.runtimeMin)) return false;
    if (d.runtimeMax && !(minutes <= d.runtimeMax)) return false;
    if (d.excludeMyRows && exclude.has(m.id)) return false;
    return true;
  };
  const reorder = d.sort !== 'source';   // any re-ordering needs the whole pool first
  const maxPages = hasRules(d) ? MAX_SCAN_PAGES : Math.ceil(d.limit / 50) + 2;
  const metas = [];
  const seen = new Set();
  for (let page = 0; page < maxPages && (reorder || metas.length < d.limit); page++) {
    const extra = [filter, page ? `skip=${page * 50}` : ''].filter(Boolean).join('&');
    const items = (await getJson(`${CINEMETA}/catalog/${d.type}/${d.list}${extra ? '/' + extra : ''}.json`)).metas || [];
    if (!items.length) break;
    for (const m of items) {
      if (!/^tt\d+$/.test(m.id || '') || !m.name || !m.poster || seen.has(m.id) || !passes(m)) continue;
      seen.add(m.id);
      metas.push(preview(m, d.type));
      if (!reorder && metas.length >= d.limit) break;
    }
  }
  if (d.sort === 'rating') metas.sort((a, b) => (parseFloat(b.imdbRating) || 0) - (parseFloat(a.imdbRating) || 0));
  if (d.sort === 'newest') metas.sort((a, b) => yearOf(b) - yearOf(a));
  if (d.sort === 'title') metas.sort((a, b) => a.name.localeCompare(b.name));
  return metas.slice(0, d.limit);
}

// ---- source: a public MDBList list ----
// MDBList's export gives ids, titles and years only; the rest is looked up.
async function fetchMdblist(d, known) {
  const list = await getJson(`https://mdblist.com/lists/${d.user}/${d.slug}/json`);
  if (!Array.isArray(list)) throw new Error((list && list.error) || 'MDBList gave an unexpected answer');
  const wanted = d.type === 'movie' ? 'movie' : 'show';
  const picked = [];
  const seen = new Set();
  for (const item of list) {
    if (item.mediatype !== wanted || !/^tt\d+$/.test(item.imdb_id || '') || seen.has(item.imdb_id)) continue;
    seen.add(item.imdb_id);
    picked.push(item);
    if (picked.length >= d.limit) break;
  }
  return enrich(picked.map(p => p.imdb_id), d.type, known, i => ({
    name: picked[i].title, releaseInfo: picked[i].release_year ? String(picked[i].release_year) : undefined
  }));
}

// ---- "this year" rows at the start of a year ----
// On 1 January a row limited to this year would be empty, and then hold one title, then two. So from
// January to June, while fewer than NEW_YEAR_ENOUGH titles of the new year meet its rules, such a row
// takes last year's titles too. Returns true where a row with this many titles needs them.
const NEW_YEAR_ENOUGH = 20;
const onlyThisYear = d => (d.source === 'cinemeta' && d.list === 'year') || (d.source === 'index' && d.sinceYears === 1);
const needsLastYear = (d, count, now = new Date()) => onlyThisYear(d) && now.getMonth() < 6 && count < Math.min(NEW_YEAR_ENOUGH, d.limit);
async function withLastYear(d, metas, known, exclude) {
  // Last year exactly, by yearFrom: "last 2 years" reaches one year further back at this time of year.
  const lastYear = new Date().getFullYear() - 1, two = { ...d, sinceYears: 0, yearFrom: Math.max(d.yearFrom || 0, lastYear) };
  if (d.source === 'index') return fetchIndexList(two, known, exclude);
  // Stremio's list takes one year at a time: this year's titles first, then last year's.
  const before = await fetchCinemetaList(d.sinceYears === 1 ? two : d, exclude, lastYear);
  const have = new Set(metas.map(m => m.id));
  return [...metas, ...before.filter(m => !have.has(m.id))].slice(0, d.limit);
}

// ---- the same order and ratings through the week ----
// Votes come in every day, so "most voted" and "best rated" rows swapped a few neighbours at every refresh, and
// ratings moved by 0.1. Each time the row and all its genre files were published again: over half of what the
// public repository grew by (v1.98.0). So within a week (Monday to Sunday, UTC) a refresh keeps the order and the
// ratings of before: titles that leave go, new ones take the place the source gives them, and a rating that moved
// by 0.2 or more is shown. The first refresh of a week takes everything as it is. "Newest first" rows keep
// their ratings only. since: when the row was last refreshed under the same rules; main: the row without its spares.
const weekOf = t => Math.floor((Date.parse(t) / 864e5 + 3) / 7);
// A rating as shown: the one of before (at `since`) while the week lasts and it moved by less than 0.15.
const holdRating = (now, before, since, at) => since && weekOf(since) === weekOf(at) && before > 0 && now > 0 && Math.abs(now - before) < 0.15 ? before : now;
function steady(metas, previous, since, { keepOrder = true, main = metas.length, now = new Date().toISOString() } = {}) {
  if (!since || weekOf(since) !== weekOf(now)) return metas;
  const was = new Map(previous.map(m => [m.id, m]));
  const held = metas.map(m => {
    const old = was.get(m.id), a = parseFloat(m.imdbRating), b = old && parseFloat(old.imdbRating);
    return b > 0 && a > 0 && a !== b && Math.abs(a - b) < 0.15 ? { ...m, imdbRating: old.imdbRating } : m;
  });
  if (!keepOrder) return held;
  const row = held.slice(0, main), here = new Map(row.map(m => [m.id, m]));
  const out = [...was.keys()].filter(id => here.has(id)).map(id => here.get(id));
  row.forEach((m, i) => {
    if (was.has(m.id)) return;
    let j = i - 1; while (j >= 0 && !out.includes(row[j])) j--;   // after the title before it
    out.splice(j < 0 ? 0 : out.indexOf(row[j]) + 1, 0, m);
  });
  return [...out, ...held.slice(main)];
}

// The day a title is placed by in a "newest first" row; one without a day, or with a day still to come
// (a later country's: these films have been seen and rated), goes to the start of its year.
const dayOf = m => {
  const day = m.released ? String(m.released).slice(0, 10) : '';
  return day && day <= new Date().toISOString().slice(0, 10) ? day : `${parseInt(m.releaseInfo, 10) || '0000'}-00-00`;
};
const latestFirst = (a, b) => dayOf(b).localeCompare(dayOf(a));

// Hand-picked titles in a rule-based row, each put where the row's own order has it instead of on top (the row's
// "pinsPlaced", v1.105.0). pins, found: titles; of(id): { rating, votes } from the index, or undefined.
// A row with no order of its own to go by keeps them on top.
function placePins(pins, found, def, of = () => undefined) {
  const d = normalise(def), f = m => of(m.id) || { rating: parseFloat(m.imdbRating) || 0, votes: 0 };
  const score = d.source === 'wikipedia' || d.sort === 'newest' || (d.source === 'cinemeta' && d.list === 'year') ? dayOf
    : d.sort === 'rating' ? m => f(m).rating : d.sort === 'weighted' ? m => weighed(f(m).rating, f(m).votes)
    : d.source === 'index' && d.sort === 'votes' ? m => f(m).votes : null;
  if (!score) return [...pins, ...found];
  const at = pins.map(m => { const s = score(m); return { m, s, i: found.filter(x => score(x) >= s).length }; }).sort((a, b) => a.i - b.i || (a.s < b.s ? 1 : a.s > b.s ? -1 : 0));
  const out = [];
  for (let i = 0, k = 0; i <= found.length; i++) { while (k < at.length && at[k].i === i) out.push(at[k++].m); if (i < found.length) out.push(found[i]); }
  return out;
}

// Fetches the current titles for a definition, in the source's order.
// previous: the titles from the last refresh, reused where a source needs per-title lookups.
// excludeIds: ids of the titles in the hand-picked rows, for the "not already in my rows" rule.
// since: when `previous` was fetched, if under the same rules (see steady).
// spare: how many titles to fetch beyond the row's size. This PC keeps a few in hand to fill the
// places of titles left out because they have been watched; the job on GitHub fetches none.
async function fetchList(def, previous = [], excludeIds = [], { spare = 0, since = null } = {}) {
  const d = { ...normalise(def) };
  d.limit += spare; d.spare = spare;
  const known = Object.fromEntries(previous.filter(m => m && m.id && m.poster && m.type === d.type).map(m => [m.id, m]));
  const exclude = new Set(excludeIds);
  let metas = d.source === 'mdblist' ? await fetchMdblist(d, known)
    : d.source === 'index' ? await fetchIndexList(d, known, exclude)
    : d.source === 'wikipedia' ? await fetchLatestReleases(d, known, exclude)
    : await fetchCinemetaList(d, exclude);
  if (needsLastYear(d, metas.length)) metas = await withLastYear(d, metas, known, exclude);
  if (!metas.length) throw new Error('source returned no titles');
  // The other two sources: our index's figures for the titles it has (the newest may have too few votes to be in it).
  if (d.source === 'cinemeta' || d.source === 'mdblist') {
    try {
      await titleIndex.ensureIndex();
      const ids = new Set(metas.map(m => m.id)), of = new Map(titleIndex.loadIndex().filter(t => ids.has(t.id)).map(t => [t.id, t]));
      metas = metas.map(m => of.has(m.id) ? official(m, of.get(m.id)) : m);
    } catch (e) { /* as the source gave them */ }
  }
  // Stremio's "new this year" lists hold an old film now and then (one of 1993), and come in no clear order
  // (v1.105.0; series too since v1.106.0).
  if (d.source === 'cinemeta' && d.list === 'year') {
    const size = d.limit - spare, days = await missingDays(metas, d.type);
    metas = metas.filter(m => parseInt(m.releaseInfo, 10) >= new Date().getFullYear() - 1).map(m => days[m.id] ? { ...m, released: days[m.id] } : m);
    if (!metas.length) throw new Error('source returned no titles');
    if (d.sort === 'source') metas = [...metas.slice(0, size).sort(latestFirst), ...metas.slice(size).sort(latestFirst)];
  }
  // metas.matched, when the source can tell: how many titles met the rules in all.
  const byDate = d.sort === 'newest' || d.source === 'wikipedia' || (d.source === 'cinemeta' && d.list === 'year');
  return Object.assign(steady(metas, previous, since, { keepOrder: !byDate, main: Math.min(metas.length, d.limit - spare) }), { matched: metas.matched });
}

// ---- what the PC has left out stays out (the job on GitHub, v1.102.0) ----
// The job cannot know what has been watched. It used to put those titles back at each run and the PC took them out
// again, and in a public repository that showed exactly which they were. So the job remembers, in its own cache
// and never in the repository, what it last wrote in each row (out) and what was taken out since (left).
// found: what the rules give now; before: the row as published; memory: { sig, out, left } or nothing;
// elsewhere(id): left out of another row and shown in none. Returns the ids to hold back. With nothing to go by (the
// first run, new rules, a lost cache) every title the published row lacks is held back until the PC shows it.
function heldBack(found, before, memory, sig, elsewhere = () => false) {
  const here = new Set(before.map(m => m.id));
  if (!here.size) return new Set();
  if (!memory || memory.sig !== sig) return new Set(found.map(m => m.id).filter(id => !here.has(id)));
  const held = new Set([...(memory.left || []), ...(memory.out || [])].filter(id => !here.has(id)));
  for (const m of found) if (!here.has(m.id) && elsewhere(m.id)) held.add(m.id);
  return held;
}

// Genres offered per type by Stremio's lists, for the manager's form.
async function genreOptions() {
  const m = await getJson(`${CINEMETA}/manifest.json`);
  const genresFor = type => ((m.catalogs.find(c => c.type === type && c.id === 'top') || {}).extra || []).find(e => e.name === 'genre');
  return Object.fromEntries(TYPES.map(t => [t, (genresFor(t) || {}).options || []]));
}

// ---- how a row is laid out as files ----
// The genres offered in Discover's third dropdown on our rows. A fixed list, on
// purpose: Stremio keeps its own copy of the addon's description until the addon
// is reinstalled, so a list that followed each row's contents would go stale.
const ROW_GENRES = ['Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy',
  'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Sci-Fi', 'Sport', 'Thriller', 'War', 'Western'];
// The first choice in the filter of a "Discover only" row: every title. Stremio leaves a row off
// the Board when its filter must be chosen, and in Discover opens it on the first choice.
const ALL_GENRES = 'All';
// The files Stremio may ask for about one row, relative to catalog/<type>/:
// "<id>.json" with every title, "<id>/genre=All.json" (the same, for a "Discover only" row),
// and with the genre filter one "<id>/genre=<Genre>.json" per genre (the address Stremio builds when a genre is picked).
function rowFiles(id, metas, withGenres) {
  const files = { [`${id}.json`]: metas, [`${id}/genre=${ALL_GENRES}.json`]: metas };
  if (withGenres) for (const g of ROW_GENRES) files[`${id}/genre=${g}.json`] = metas.filter(m => (m.genres || []).includes(g));
  return files;
}

// ---- rating and year in the title line ----
// Stremio shows a title's name under its poster, so the rating and year are put
// in front of it there: "★ 7.6 · 2016 · Train to Busan". Rating first, because
// long lines are cut off on a TV. Only the label in our rows changes; a title's
// own page in Stremio takes its name from Stremio's metadata.
const LABEL = /^(?:★ \d+(?:\.\d)? · )?(?:\d{4} · )?/;
const plainName = name => String(name || '').replace(LABEL, '');   // also undoes a label, so it is never applied twice
function titleLine(meta) {
  const rating = parseFloat(meta.imdbRating);
  const year = (String(meta.releaseInfo || '').match(/\d{4}/) || [])[0];
  return [rating > 0 ? `★ ${rating.toFixed(1)}` : '', year || '', plainName(meta.name)].filter(Boolean).join(' · ');
}

// ---- wide artwork ----
// The wide picture and the title's logo, for Stremio's Board Spotlight and the preview in Discover.
// The same addresses Stremio's own Cinemeta sends, built from the IMDb id, so nothing is looked up or stored.
// Added only on the way out (catalogMetas on the PC, the job on GitHub). A title's own artwork is kept.
// Every title goes out through here, in the form Stremio reads: it silently leaves out a title whose release date is
// only a day ("2026-12-09"), so that row stood empty (found 2 January 2027, v1.106.1). Empty fields are left out.
function asStremioReads(meta) {
  const out = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null && v !== undefined));
  if ('released' in out) {
    const t = Date.parse(/^\d{4}-\d\d-\d\d$/.test(out.released) ? out.released + 'T00:00:00.000Z' : out.released);
    if (Number.isNaN(t)) delete out.released; else out.released = new Date(t).toISOString();
  }
  return out;
}
function withArt(given) {
  const meta = asStremioReads(given);
  if (!/^tt\d+$/.test(meta.id || '')) return meta;
  const art = kind => `https://images.metahub.space/${kind}/medium/${meta.id}/img`;
  return { ...meta, background: meta.background || art('background'), logo: meta.logo || art('logo') };
}

// ---- rating posters ----
// The poster with a title's rating drawn on it is made by the job on GitHub
// (tools/rate-posters.js) and stored under this name. The rating is part of the
// name, so a changed rating is a new file and no device keeps showing the old one.
const POSTER_STYLE = 2;   // raise when the drawing in rate-posters.js changes
function ratedPosterFile(meta) {
  const rating = parseFloat(meta && meta.imdbRating);
  if (!meta || !/^tt\d+$/.test(meta.id || '') || !(rating > 0)) return null;
  return `posters/${meta.id}-${Math.round(rating * 10)}-s${POSTER_STYLE}.jpg`;
}
const isRatedPoster = url => /\/posters\/tt\d+-[\w-]+\.jpg$/.test(url || '');
// The ordinary poster for a title, by IMDb id.
const plainPoster = id => `https://images.metahub.space/poster/medium/${id}/img`;

module.exports = { asStremioReads, seasonNote, placePins, weighed, heldBack, filled, detailsDue, official, holdRating, steady, needsLastYear, firstYearOf, enrich, ROW_GENRES, ALL_GENRES, rowFiles, titleLine, plainName, withArt, ratedPosterFile, isRatedPoster, plainPoster, SOURCES, LISTS, LIMITS, FILTERS, normalise, signature, describe, fetchList, genreOptions, indexFilter };
