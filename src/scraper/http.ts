import * as cheerio from 'cheerio';

// The uOttawa public class search page. Every request (the initial GET and
// the search POST) goes to this same PeopleSoft component URL.
const BASE_URL =
  'https://uocampus.public.uottawa.ca/psc/csprpr9pub/EMPLOYEE/SA/c/UO_SR_AA_MODS.UO_PUB_CLSSRCH.GBL';

const REQUEST_TIMEOUT_MS = 100000;
const MAX_REDIRECTS = 5;
const USER_AGENT = 'uottawa-course-scraper (+https://github.com/dyerpatrick52/courses)';

// PeopleSoft form field names. The $ signs are part of the generated names.
const FIELDS = {
  term:       'CLASS_SRCH_WRK2_STRM$35$',
  subject:    'SSR_CLSRCH_WRK_SUBJECT$0',
  catalogNbr: 'SSR_CLSRCH_WRK_CATALOG_NBR$0',
  openOnly:   'SSR_CLSRCH_WRK_SSR_OPEN_ONLY$chk$0',
};

// Year of study checkboxes in the Additional Search Criteria section.
// Indices 0–4 correspond to 1st, 2nd, 3rd, 4th, and Graduate.
const YEAR_OF_STUDY_FIELDS = [
  'UO_PUB_SRCH_WRK_SSR_RPTCK_OPT_01$chk$0',
  'UO_PUB_SRCH_WRK_SSR_RPTCK_OPT_02$chk$0',
  'UO_PUB_SRCH_WRK_SSR_RPTCK_OPT_03$chk$0',
  'UO_PUB_SRCH_WRK_SSR_RPTCK_OPT_04$chk$0',
  'UO_PUB_SRCH_WRK_GRADUATED_TBL_CD$chk$0',
];

// A fresh PeopleSoft session: the cookies plus the state tokens that must be
// echoed back on the next POST. The loaded search page is kept so terms can
// be read from it without another request.
interface SearchSession {
  cookies:  Map<string, string>;
  icsid:    string;
  stateNum: string;
  $:        cheerio.CheerioAPI;
}

export interface SearchParams {
  termCode:    string;
  subjectCode: string;
  catalogNbr?: string;
  yearIndex?:  number;   // 0 = 1st … 4 = Graduate
}

export type SearchOutcome =
  | { kind: 'results'; $: cheerio.CheerioAPI }
  | { kind: 'no_results' }
  | { kind: 'too_many' };

// Loads the search page and returns a session ready for one search. A new
// session is opened for every search so no state leaks between searches.
export async function openSession(): Promise<SearchSession> {
  const cookies = new Map<string, string>();
  const html = await request(BASE_URL, { method: 'GET' }, cookies);
  const $ = cheerio.load(html);

  const icsid    = $('#ICSID').attr('value');
  const stateNum = $('#ICStateNum').attr('value');
  if (!icsid || !stateNum) {
    const title = $('title').text().trim();
    throw new Error(`Search page is missing ICSID/ICStateNum (title="${title}", ${html.length} bytes)`);
  }

  return { cookies, icsid, stateNum, $ };
}

// Fetches a plain page (the course catalogue is static HTML) and parses it.
export async function fetchPage(url: string): Promise<cheerio.CheerioAPI> {
  return cheerio.load(await request(url, { method: 'GET' }, new Map()));
}

// Runs one class search and classifies the response. PeopleSoft answers with
// the results page (UO_PUB_CLSSRCH_RES) or, on "no classes" / "over 300
// sections", stays on the entry page (UO_PUB_CLSSRCH_ENT) with a message.
export async function search(params: SearchParams): Promise<SearchOutcome> {
  const session = await openSession();

  const form = new URLSearchParams({
    ICAJAX:     '1',
    ICAction:   'CLASS_SRCH_WRK2_SSR_PB_CLASS_SRCH',
    ICSID:      session.icsid,
    ICStateNum: session.stateNum,
    [FIELDS.term]:     params.termCode,
    [FIELDS.subject]:  params.subjectCode,
    [FIELDS.openOnly]: 'N',
  });
  if (params.catalogNbr) form.set(FIELDS.catalogNbr, params.catalogNbr);
  if (params.yearIndex !== undefined) {
    const field = YEAR_OF_STUDY_FIELDS[params.yearIndex];
    if (!field) throw new Error(`Invalid year index ${params.yearIndex}`);
    form.set(field, 'Y');
  }

  const xml = await request(BASE_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    form.toString(),
  }, session.cookies);

  const pageId = xml.match(/<PAGE id='([^']+)'/)?.[1];
  const $ = cheerio.load(extractFieldHtml(xml));

  if (pageId === 'UO_PUB_CLSSRCH_RES') return { kind: 'results', $ };

  const message = $('#DERIVED_CLSMSG_ERROR_TEXT').text().toLowerCase();
  if (message.includes('no classes')) return { kind: 'no_results' };
  if (message.includes('maximum limit')) return { kind: 'too_many' };
  throw new Error(`Unexpected search response (page=${pageId ?? 'none'}, message="${message.trim()}")`);
}

// The AJAX response is XML whose <FIELD> elements each carry a CDATA block of
// HTML. Joining them gives a document cheerio can query by element id.
function extractFieldHtml(xml: string): string {
  const blocks = [...xml.matchAll(/<FIELD id='[^']*'><!\[CDATA\[([\s\S]*?)\]\]><\/FIELD>/g)];
  return blocks.map(m => m[1]).join('\n');
}

// Sends a request carrying the session cookies, records any cookies the server
// sets, and follows redirects by hand (fetch would drop Set-Cookie headers on
// the intermediate 302).
//
// The site sits behind a load balancer with several PeopleSoft servers, and a
// session only exists on the server that created it. The balancer routes by
// its BIGipServer* cookie, but only on a new connection — a kept-alive socket
// stays on whichever server it last hit and gets no cookie. Reused sockets
// therefore send requests to servers that don't know the session, which answer
// with an error page or a redirect to the login page. Closing every connection
// makes each request go through cookie-based routing.
//
// PeopleSoft also rejects requests without a User-Agent ("Failed processing
// Browscap file"), so one is always sent.
async function request(url: string, init: RequestInit, cookies: Map<string, string>): Promise<string> {
  let target = url;
  let options = init;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(target, {
      ...options,
      redirect: 'manual',
      signal:   AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers:  {
        ...options.headers,
        Cookie:       serializeCookies(cookies),
        Connection:   'close',
        'User-Agent': USER_AGENT,
      },
    });

    for (const header of res.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      target = new URL(location, target).toString();
      // PeopleSoft redirects to its login page when the request reaches a
      // server that doesn't hold the session. Retrying with a new session fixes it.
      if (new URL(target).searchParams.get('cmd') === 'login') {
        throw new Error(`Session lost: redirected to login page (${target})`);
      }
      options = { method: 'GET' };
      continue;
    }

    if (!res.ok) throw new Error(`HTTP ${res.status} from ${target}`);
    return res.text();
  }

  throw new Error(`Too many redirects from ${url}`);
}

function serializeCookies(cookies: Map<string, string>): string {
  return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
}
