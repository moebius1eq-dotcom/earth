import type {Project} from './project';

/**
 * Client-side project finder, built for "type and jump" over 100k projects.
 *
 * How it stays fast without an inverted index:
 *  - city, country and category have few distinct values, so each query term
 *    is matched once per distinct value and rows only do an array lookup;
 *  - names and ids are unique per row, so each row keeps ONE folded haystack
 *    (`zh \n en \n id`) plus a "squeezed" twin with spaces and punctuation
 *    removed, and rejecting a row costs one `indexOf` on the twin;
 *  - only the best `limit` rows are kept while scanning (bounded heap), so a
 *    term that matches everything does not sort 100k results.
 *
 * How it stays forgiving: people type "sao paulo", "xian", "st. petersburg" or
 * "上海数据中心12" for data that says "São Paulo", "Xi'an", "St Petersburg" and
 * "上海数据中心 12". Folding removes case, width and accents; the squeezed twin
 * removes the spacing and punctuation nobody remembers.
 */

export interface SearchIndex {
  readonly size: number;
}

// Match quality. Higher is better.
const SUBSTRING = 1;
/** Starts a word inside the text ("park" in "Hydrogen Parkway"). */
const WORD_START = 2;
/** Starts the field but stops mid-word ("ai" in "Ain Sokhna"). */
const PREFIX = 3;
/** A complete word inside the text ("ai" in "Zhangjiang AI Compute Center"). */
const WHOLE_WORD = 4;
/** A complete word that also starts the field ("tech" in "Tech Valley"). */
const LEADING_WORD = 5;
const EXACT = 6;

// Field priority. Higher is better; ids are last unless matched exactly.
const F_ID = 0;
const F_CATEGORY = 1;
const F_COUNTRY = 2;
const F_CITY = 3;
const F_NAME = 4;

/**
 * Match quality dominates; at equal quality a literal match beats one that only
 * exists after squeezing out spaces and punctuation; the field breaks the tie.
 * Largest value is 6·16 + 8 + 4 = 108, so a score fits a Uint8Array cell.
 */
const score = (kind: number, field: number, literal: boolean) => (kind === 0 ? 0 : kind * 16 + (literal ? 8 : 0) + field);
const TOP_FIELD_SCORE = score(EXACT, F_NAME, true);
/** The whole query is a project's name once spacing and punctuation are ignored. */
const WHOLE_NAME_SQUEEZED_SCORE = TOP_FIELD_SCORE + 1;
/** The whole query is a project's name: it beats every combination of partial matches. */
const WHOLE_NAME_SCORE = TOP_FIELD_SCORE + 2;
/** A pasted id must come out on top of everything else. */
const ID_EXACT_SCORE = TOP_FIELD_SCORE + 3;

/**
 * A low-cardinality column. Each distinct value has one or more alternative
 * spellings (city: Chinese and English; country: ISO code, Chinese name,
 * English names), folded, and — index for index — the same spellings squeezed.
 */
interface Column {
  alts: string[][];
  squeezed: string[][];
  rows: Int32Array;
}

interface Index extends SearchIndex {
  readonly projects: readonly Project[];
  /** Per row: folded `zh \n en \n id`. */
  readonly hay: string[];
  /** Per row: offset of the first and of the second separator in `hay`. */
  readonly sep1: Int32Array;
  readonly sep2: Int32Array;
  /** Per row: `hay` without spaces and punctuation (the very same string when there were none). */
  readonly sq: string[];
  readonly sqSep1: Int32Array;
  readonly sqSep2: Int32Array;
  readonly weight: Float64Array;
  readonly city: Column;
  readonly country: Column;
  readonly category: Column;
}

const INDEXES = new WeakSet<SearchIndex>();

/** Characters outside ASCII that folding may have to touch: accented Latin/Greek/Cyrillic, combining marks, typographic quotes and dashes. */
const NEEDS_DEEP_FOLD = /[À-ԯḀ-῿‐-’−]/;
const COMBINING_MARKS = /[̀-ͯ]+/g;
const CURLY_APOSTROPHES = /[‘’]/g;
const TYPOGRAPHIC_DASHES = /[‐-―−]/g;

/**
 * Case, width, accent and typography folding shared by the index and the query.
 *  - NFKC folds full-width forms an IME produces ("ＡＩ", "（") onto their ASCII twins;
 *  - accents go ("São Paulo" → "sao paulo"): decompose, drop the combining marks,
 *    recompose so Hangul and voiced kana come back in one piece;
 *  - curly apostrophes and typographic dashes become the keys people actually have.
 * Pure-ASCII text skips all of it, and CJK text skips the accent pass.
 *
 * Total on purpose: the index is the second line of defence behind
 * `normalizeProjects`, so a number or `undefined` here becomes text, not a throw.
 */
function fold(value: unknown): string {
  const s = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
  let t = s.normalize('NFKC');
  if (NEEDS_DEEP_FOLD.test(t)) {
    t = t.normalize('NFD').replace(COMBINING_MARKS, '').normalize('NFC').replace(CURLY_APOSTROPHES, "'").replace(TYPOGRAPHIC_DASHES, '-');
  }
  return t.toLowerCase();
}

/**
 * Everything that is neither a letter nor a digit in folded text: ASCII and
 * Latin-1 punctuation, general, supplemental and CJK punctuation (NFKC has
 * already mapped the full-width block onto these). Exactly the characters
 * `charClass` calls delimiters — the two must agree, see `unsqueezedIndex`.
 * The line feed is spared because it separates the fields of a row.
 */
const SQUEEZE = /[\x00-\x09\x0b-\x2f\x3a-\x60\x7b-\xbf -⁯⸀-⹿　-〿・]+/g;
const squeeze = (folded: string) => folded.replace(SQUEEZE, '');

/** Query terms are separated by whitespace or by list punctuation, ASCII or CJK ("上海,能源", "上海、能源"). */
const TERM_SEPARATORS = /[\s,;、。]+/;

// Character classes for word boundaries in folded text.
const C_DELIMITER = 0;
/** Alphabetic scripts and digits: words are delimited by spaces and punctuation. */
const C_ALPHA = 1;
/** CJK, kana, Hangul: no delimiters, so only a change of script marks a boundary. */
const C_IDEOGRAPH = 2;

function charClass(c: number): number {
  if (c < 0x80) return (c >= 48 && c <= 57) || (c >= 97 && c <= 122) ? C_ALPHA : C_DELIMITER;
  if (c >= 0x2e80) return (c >= 0x3000 && c <= 0x303f) || c === 0x30fb ? C_DELIMITER : C_IDEOGRAPH;
  return c <= 0xbf || (c >= 0x2000 && c <= 0x206f) || c >= 0x2e00 ? C_DELIMITER : C_ALPHA;
}

/**
 * How well `term` matches `text[start, end)`: 0 (not at all) … EXACT.
 * `text` may continue past `end` (the row haystack holds several fields).
 *
 * Every occurrence is looked at, not just the first: "ai" occurs in
 * "Ain Sokhna AI Park" as a mere prefix and, later, as a whole word.
 */
function matchKind(text: string, term: string, start: number, end: number): number {
  const len = term.length;
  let i = text.indexOf(term, start);
  if (i < 0 || i + len > end) return 0;
  const first = charClass(term.charCodeAt(0));
  const last = charClass(term.charCodeAt(len - 1));
  let best = 0;
  do {
    const stop = i + len;
    // A word starts at the field start, after a delimiter, or where the script changes
    // ("张江ai", "ai算力"). CJK after CJK is never a word start: Chinese has no delimiters to tell.
    let startsWord = i === start;
    if (!startsWord) {
      const prev = charClass(text.charCodeAt(i - 1));
      startsWord = prev === C_DELIMITER || prev !== first;
    }
    if (startsWord) {
      let endsWord = stop === end;
      if (!endsWord) {
        const next = charClass(text.charCodeAt(stop));
        endsWord = next === C_DELIMITER || next !== last;
      }
      if (i === start) {
        if (stop === end) return EXACT;
        if (endsWord) return LEADING_WORD;
        best = PREFIX;
      } else if (endsWord) {
        // Later occurrences cannot do better: EXACT and LEADING_WORD only exist at the field start.
        return WHOLE_WORD;
      } else if (best < WORD_START) {
        best = WORD_START;
      }
    } else if (best < SUBSTRING) {
      best = SUBSTRING;
    }
    i = text.indexOf(term, i + 1);
  } while (i >= 0 && i + len <= end);
  return best;
}

/** Offset in `text` of the `k`-th character (0-based, counted from `from`) that squeezing keeps. */
function unsqueezedIndex(text: string, from: number, k: number): number {
  let i = from;
  for (;;) {
    if (charClass(text.charCodeAt(i)) !== C_DELIMITER) {
      if (k === 0) return i;
      k--;
    }
    i++;
  }
}

/**
 * `matchKind` for the squeezed twin of a field: `sq[sqStart, sqEnd)` is
 * `text` from `start` on with the delimiters removed. Squeezed text has no
 * word boundaries left, so the result is exact, prefix or substring.
 *
 * A substring only counts where a word starts in the original ("coldchain" in
 * "Hefei Cold-Chain Center", "科技城ai" in "纬壹科技城 AI 研究院"). Without that
 * rule squeezing would glue neighbours together and "then" would find
 * "North Energy".
 */
function squeezedKind(sq: string, term: string, sqStart: number, sqEnd: number, text: string, start: number): number {
  const len = term.length;
  let i = sq.indexOf(term, sqStart);
  if (i < 0 || i + len > sqEnd) return 0;
  if (i === sqStart) return len === sqEnd - sqStart ? EXACT : PREFIX;
  const first = charClass(term.charCodeAt(0));
  // Ideographs have no word starts to miss: any position is as good as another.
  if (first === C_IDEOGRAPH) return SUBSTRING;
  do {
    const at = unsqueezedIndex(text, start, i - sqStart);
    const prev = charClass(text.charCodeAt(at - 1));
    if (prev === C_DELIMITER || prev !== first) return SUBSTRING;
    i = sq.indexOf(term, i + 1);
  } while (i >= 0 && i + len <= sqEnd);
  return 0;
}

/**
 * English names of a region for the country column: the long and the short CLDR
 * form ("United Kingdom" and "UK", "Hong Kong SAR China" and "Hong Kong").
 * Created lazily and only where the runtime has it; without it countries are
 * still found by code and by Chinese name.
 */
let regionNames: {long: Intl.DisplayNames; short: Intl.DisplayNames} | null | undefined;
function englishCountryNames(code: string): string[] {
  if (regionNames === undefined) {
    try {
      regionNames =
        typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
          ? {
              long: new Intl.DisplayNames(['en'], {type: 'region', fallback: 'none'}),
              short: new Intl.DisplayNames(['en'], {type: 'region', style: 'short', fallback: 'none'}),
            }
          : null;
    } catch {
      regionNames = null;
    }
  }
  // `of` throws on anything that is not shaped like a region code; ZZ is CLDR's "Unknown Region".
  if (!regionNames || !/^[A-Z]{2}$/.test(code) || code === 'ZZ') return [];
  try {
    const long = regionNames.long.of(code);
    const short = regionNames.short.of(code);
    return long === undefined ? [] : short === undefined || short === long ? [long] : [long, short];
  } catch {
    return [];
  }
}

/**
 * Names people type that CLDR does not produce from the code. Kept tiny on
 * purpose: the common ones, not a gazetteer.
 */
const COUNTRY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  US: ['USA', 'America'],
  GB: ['Britain', 'England'],
  AE: ['UAE', 'Emirates'],
  KR: ['Korea'],
  MO: ['Macau'],
  TR: ['Turkey'],
  CZ: ['Czech Republic'],
  CI: ['Ivory Coast'],
  CD: ['DR Congo', 'DRC'],
  NL: ['Holland'],
  MM: ['Burma'],
};

/**
 * Builder for a column keyed by a pair of raw field values. Two nested maps
 * instead of one map on a joined key: the raw strings keep their cached hash,
 * so a row costs two lookups and no string building.
 */
function column(n: number): {col: Column; add: (row: number, a: string, b: string, alts: (a: string, b: string) => unknown[]) => void} {
  const col: Column = {alts: [], squeezed: [], rows: new Int32Array(n)};
  const ids = new Map<string, Map<string, number>>();
  return {
    col,
    /** `alts` is only called the first time a pair is seen. */
    add(row, a, b, alts) {
      let inner = ids.get(a);
      if (inner === undefined) ids.set(a, (inner = new Map()));
      let id = inner.get(b);
      if (id === undefined) {
        id = col.alts.length;
        const folded = [...new Set(alts(a, b).map(fold))].filter((s) => s !== '');
        col.alts.push(folded);
        col.squeezed.push(folded.map(squeeze));
        inner.set(b, id);
      }
      col.rows[row] = id;
    },
  };
}

const cityAlts = (zh: string, en: string): unknown[] => [zh, en];
const countryAlts = (code: string, name: string): unknown[] => {
  const iso = code.trim().toUpperCase();
  return [code, name, ...englishCountryNames(iso), ...(COUNTRY_ALIASES[iso] ?? [])];
};
const categoryAlts = (category: string): unknown[] => [category];

/** A field of a record as text. Records normally come through `normalizeProjects`; this keeps the index total when they did not. */
const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));

/** Build once per dataset (tens of ms for 100k projects); the index keeps a reference to `projects`. */
export function buildSearchIndex(projects: readonly Project[]): SearchIndex {
  const n = projects.length;
  const hay = new Array<string>(n);
  const sep1 = new Int32Array(n);
  const sep2 = new Int32Array(n);
  const sq = new Array<string>(n);
  const sqSep1 = new Int32Array(n);
  const sqSep2 = new Int32Array(n);
  const weight = new Float64Array(n);
  const city = column(n);
  const country = column(n);
  const category = column(n);

  for (let i = 0; i < n; i++) {
    const p = (projects[i] ?? {}) as Partial<Record<keyof Project, unknown>>;
    const name = p.name;
    let zh: string;
    let en: string;
    if (typeof name === 'object' && name !== null) {
      zh = fold((name as {zh?: unknown}).zh);
      en = fold((name as {en?: unknown}).en);
    } else {
      zh = fold(name);
      en = '';
    }
    let id = fold(p.id);
    // The line feed is the field separator of a row; a stray one inside a field would shift the fields.
    if (zh.indexOf('\n') >= 0) zh = zh.replace(/\n/g, ' ');
    if (en.indexOf('\n') >= 0) en = en.replace(/\n/g, ' ');
    if (id.indexOf('\n') >= 0) id = id.replace(/\n/g, ' ');

    const text = `${zh}\n${en}\n${id}`;
    hay[i] = text;
    sep1[i] = zh.length;
    sep2[i] = zh.length + 1 + en.length;
    const squeezed = squeeze(text);
    sq[i] = squeezed;
    if (squeezed === text) {
      sqSep1[i] = sep1[i];
      sqSep2[i] = sep2[i];
    } else {
      const s = squeezed.indexOf('\n');
      sqSep1[i] = s;
      sqSep2[i] = squeezed.indexOf('\n', s + 1);
    }

    const w = p.weight;
    weight[i] = typeof w === 'number' && Number.isFinite(w) ? w : 0;

    city.add(i, str(p.city), str(p.cityEn), cityAlts);
    country.add(i, str(p.country), str(p.countryName), countryAlts);
    category.add(i, str(p.category), '', categoryAlts);
  }

  const index: Index = {
    size: n,
    projects,
    hay,
    sep1,
    sep2,
    sq,
    sqSep1,
    sqSep2,
    weight,
    city: city.col,
    country: country.col,
    category: category.col,
  };
  INDEXES.add(index);
  return index;
}

/**
 * Score of `term` against every distinct value of a column: the best spelling
 * counts, and the squeezed spellings are only consulted when no literal one matches.
 */
function columnScores(col: Column, term: string, sqTerm: string, field: number): Uint8Array {
  const out = new Uint8Array(col.alts.length);
  for (let v = 0; v < out.length; v++) {
    let kind = 0;
    for (const alt of col.alts[v]) {
      const k = matchKind(alt, term, 0, alt.length);
      if (k > kind) kind = k;
    }
    if (kind > 0) {
      out[v] = score(kind, field, true);
    } else if (sqTerm !== '') {
      const squeezed = col.squeezed[v];
      for (let a = 0; a < squeezed.length; a++) {
        const k = squeezedKind(squeezed[a], sqTerm, 0, squeezed[a].length, col.alts[v][a], 0);
        if (k > kind) kind = k;
      }
      out[v] = score(kind, field, false);
    }
  }
  return out;
}

/**
 * Find projects. Terms are separated by whitespace or commas (ASCII or CJK) and
 * must ALL match, each in any field: Chinese or English name, id, city in
 * Chinese or English, country by code, Chinese or English name, category.
 * Case, full-width forms, accents, curly quotes and typographic dashes are
 * ignored; so are spaces and punctuation when nothing matches literally
 * ("上海数据中心12" finds "上海数据中心 12", "xian" finds "Xi'an").
 *
 * Ranking, best first:
 *  1. a project id typed in full;
 *  2. the whole query being a project's name (then the same, ignoring spacing);
 *  3. otherwise the term scores add up. Per term the best field match counts:
 *     exact > leading whole word > whole word > prefix > word start > substring;
 *     at equal quality a literal match beats a spacing-insensitive one, then
 *     name > city > country > category > id.
 * Ties go to the larger `weight`, then to the original order.
 */
export function searchProjects(index: SearchIndex, query: string, limit = 50): Project[] {
  if (!INDEXES.has(index)) throw new TypeError('searchProjects: index was not created by buildSearchIndex');
  const ix = index as Index;
  const max = Math.floor(limit);
  if (!(max > 0) || ix.size === 0) return [];
  const folded = fold(query);
  let terms = [...new Set(folded.split(TERM_SEPARATORS).filter(Boolean))];
  let sqTerms = terms.map(squeeze);
  // A term made of punctuation only ("-" in "孟买 - BKC") says nothing once there are real
  // terms, and would reject every row whose name lacks that exact character.
  if (sqTerms.some((t) => t !== '')) {
    terms = terms.filter((_, i) => sqTerms[i] !== '');
    sqTerms = sqTerms.filter((t) => t !== '');
  }
  if (terms.length === 0) return [];
  const nTerms = terms.length;

  // The query as a whole, for the whole-name rule.
  const whole = folded.trim().replace(/\s+/g, ' ');
  const wholeLen = whole.length;
  const wholeSq = squeeze(folded).replace(/\n/g, '');
  const wholeSqLen = wholeSq.length;

  const {hay, sep1, sep2, sq, sqSep1, sqSep2, weight} = ix;
  const cityRows = ix.city.rows;
  const countryRows = ix.country.rows;
  const categoryRows = ix.category.rows;

  // Per term: scores of every distinct column value, computed once up front.
  const cityS: Uint8Array[] = [];
  const countryS: Uint8Array[] = [];
  const categoryS: Uint8Array[] = [];
  for (let t = 0; t < nTerms; t++) {
    cityS.push(columnScores(ix.city, terms[t], sqTerms[t], F_CITY));
    countryS.push(columnScores(ix.country, terms[t], sqTerms[t], F_COUNTRY));
    categoryS.push(columnScores(ix.category, terms[t], sqTerms[t], F_CATEGORY));
  }

  // Bounded min-heap of the best `max` rows: heap[0] is the WORST row kept.
  const heapRow: number[] = [];
  const heapScore: number[] = [];
  /** true when (rowA, scoreA) ranks below (rowB, scoreB) */
  const worse = (rowA: number, scoreA: number, rowB: number, scoreB: number) =>
    scoreA !== scoreB ? scoreA < scoreB : weight[rowA] !== weight[rowB] ? weight[rowA] < weight[rowB] : rowA > rowB;
  const siftDown = (from: number) => {
    const size = heapRow.length;
    let i = from;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < size && worse(heapRow[l], heapScore[l], heapRow[m], heapScore[m])) m = l;
      if (r < size && worse(heapRow[r], heapScore[r], heapRow[m], heapScore[m])) m = r;
      if (m === i) return;
      const tr = heapRow[i];
      const ts = heapScore[i];
      heapRow[i] = heapRow[m];
      heapScore[i] = heapScore[m];
      heapRow[m] = tr;
      heapScore[m] = ts;
      i = m;
    }
  };

  const n = ix.size;
  rows: for (let row = 0; row < n; row++) {
    const text = hay[row];
    const squeezed = sq[row];
    let total = 0;
    for (let t = 0; t < nTerms; t++) {
      const term = terms[t];
      const sqTerm = sqTerms[t];
      let best = cityS[t][cityRows[row]];
      const b = countryS[t][countryRows[row]];
      if (b > best) best = b;
      const c = categoryS[t][categoryRows[row]];
      if (c > best) best = c;

      // One indexOf decides whether the slower per-field scoring is needed at all. The squeezed
      // twin is the one to ask: a term found literally in a field is, squeezed, also found in
      // the squeezed field, so a miss here rules out both kinds of match in name and id.
      if (sqTerm !== '' ? squeezed.indexOf(sqTerm) >= 0 : text.indexOf(term) >= 0) {
        const s1 = sep1[row];
        const s2 = sep2[row];
        let nameKind = 0;
        let idKind = 0;
        if (squeezed === text || text.indexOf(term) >= 0) {
          nameKind = matchKind(text, term, 0, s1);
          if (nameKind !== EXACT) {
            const en = matchKind(text, term, s1 + 1, s2);
            if (en > nameKind) nameKind = en;
          }
          idKind = matchKind(text, term, s2 + 1, text.length);
        }
        let s = idKind === EXACT ? ID_EXACT_SCORE : score(idKind, F_ID, true);
        if (s > best) best = s;
        if (nameKind > 0) {
          s = score(nameKind, F_NAME, true);
          if (s > best) best = s;
        } else if (sqTerm !== '') {
          const q1 = sqSep1[row];
          const q2 = sqSep2[row];
          let k = squeezedKind(squeezed, sqTerm, 0, q1, text, 0);
          if (k !== EXACT) {
            const en = squeezedKind(squeezed, sqTerm, q1 + 1, q2, text, s1 + 1);
            if (en > k) k = en;
          }
          s = score(k, F_NAME, false);
          if (s > best) best = s;
          if (idKind === 0) {
            s = score(squeezedKind(squeezed, sqTerm, q2 + 1, squeezed.length, text, s2 + 1), F_ID, false);
            if (s > best) best = s;
          }
        }
      }
      if (best === 0) continue rows; // AND: one missing term rejects the row
      total += best;
    }

    // Whole-name rule. Without it "上海数据中心 12" is two ordinary terms and the project
    // named exactly that sinks below heavier ones called "上海数据中心 120", "… 1280".
    if (total < nTerms * WHOLE_NAME_SCORE) {
      const s1 = sep1[row];
      if ((s1 === wholeLen && text.startsWith(whole)) || (sep2[row] - s1 - 1 === wholeLen && text.startsWith(whole, s1 + 1))) {
        total = nTerms * WHOLE_NAME_SCORE;
      } else if (wholeSqLen > 0) {
        const q1 = sqSep1[row];
        if ((q1 === wholeSqLen && squeezed.startsWith(wholeSq)) || (sqSep2[row] - q1 - 1 === wholeSqLen && squeezed.startsWith(wholeSq, q1 + 1))) {
          const s = nTerms * WHOLE_NAME_SQUEEZED_SCORE;
          if (s > total) total = s;
        }
      }
    }

    if (heapRow.length < max) {
      // sift up
      let i = heapRow.length;
      heapRow.push(row);
      heapScore.push(total);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!worse(heapRow[i], heapScore[i], heapRow[parent], heapScore[parent])) break;
        const tr = heapRow[i];
        const ts = heapScore[i];
        heapRow[i] = heapRow[parent];
        heapScore[i] = heapScore[parent];
        heapRow[parent] = tr;
        heapScore[parent] = ts;
        i = parent;
      }
    } else if (worse(heapRow[0], heapScore[0], row, total)) {
      heapRow[0] = row;
      heapScore[0] = total;
      siftDown(0);
    }
  }

  const order = heapRow.map((row, i) => ({row, s: heapScore[i]}));
  order.sort((a, b) => (worse(a.row, a.s, b.row, b.s) ? 1 : -1));
  const projects = ix.projects;
  return order.map((o) => projects[o.row]);
}
