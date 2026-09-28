import type { CheerioAPI } from 'cheerio';
import { fetchPage } from './http';

// The uOttawa course catalogue index page. It lists every subject as a link
// in the format "Computer Science (CSI)", from which we parse code and name.
const CATALOGUE_INDEX_URL = 'https://catalogue.uottawa.ca/en/courses/';

// Links on the index that match the "Name (CODE)" format but aren't subjects.
// "Download Page (PDF)" links to a PDF of the catalogue.
const EXCLUDED_CODES = new Set(['PDF']);

export interface ScrapedSubject {
  subject_code: string;
  subject_name: string;
}

// Fetches the catalogue index and returns all subjects listed there.
// This is scraped once at the start of a run and reused for every term,
// since the subject list is the same regardless of term.
export async function scrapeSubjects(): Promise<ScrapedSubject[]> {
  return extractSubjects(await fetchPage(CATALOGUE_INDEX_URL));
}

// Finds all links on the catalogue index that point to a subject page
// (e.g. /en/courses/csi/) but not the index itself (/en/courses/).
// Each link's text looks like "Computer Science (CSI)".
function extractSubjects($: CheerioAPI): ScrapedSubject[] {
  const texts = $('a[href^="/en/courses/"]:not([href="/en/courses/"])')
    .map((_, el) => $(el).text().trim())
    .get();
  return texts.map(parseSubjectText).filter((s): s is ScrapedSubject => s !== null);
}

// Parses a link label like "Computer Science (CSI)" into a structured object.
// Returns null if the text doesn't match the expected format.
function parseSubjectText(text: string): ScrapedSubject | null {
  const match = text.match(/^(.+?)\s+\(([A-Z]{2,6})\)$/);
  if (!match || EXCLUDED_CODES.has(match[2])) return null;
  return { subject_name: match[1].trim(), subject_code: match[2] };
}
