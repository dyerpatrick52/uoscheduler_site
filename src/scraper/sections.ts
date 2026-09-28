import type { CheerioAPI } from 'cheerio';
import { search, SearchParams } from './http';
import { getCoursesBySubjectCode } from '../db/queries/courses';

// Top-level result grouping sections by course code. One subject search
// returns results for every course in that subject that has sections this term.
export interface ScrapedCourseSections {
  course_code: string;
  sections:    ScrapedSectionResult[];
}

// Fields read directly from each row in the search results table.
export interface ScrapedSectionResult {
  section_code: string;   // e.g. "X00"
  component:    string;   // e.g. "LEC", "DGD", "LAB"
  session:      string;   // e.g. "Session A"
  days_times:   string;   // e.g. "We 19:00 - 21:50"
  instructor:   string;   // e.g. "Staff"
  date_start:   string;   // e.g. "2026-05-04"
  date_end:     string;   // e.g. "2026-07-24"
}

// Entry point: searches the class search for a given term + subject and
// returns the scraped sections grouped by course code.
export async function scrapeSectionsForSubject(
  termCode: string,
  subjectCode: string,
): Promise<ScrapedCourseSections[]> {
  const outcome = await search({ termCode, subjectCode });

  if (outcome.kind === 'no_results') return [];
  if (outcome.kind === 'too_many') {
    console.log(`[scraper]     ${subjectCode} has >300 sections — falling back to year-by-year`);
    return scrapeSectionsByYear(termCode, subjectCode);
  }

  return scrapeAllCourseGroups(outcome.$);
}

const YEAR_LABELS = ['1st', '2nd', '3rd', '4th', 'Graduate'];

// Searches once per year-of-study checkbox for subjects that return a >300
// sections message when searched by subject alone.
async function scrapeSectionsByYear(
  termCode: string,
  subjectCode: string,
): Promise<ScrapedCourseSections[]> {
  const allResults: ScrapedCourseSections[] = [];
  const courses = await getCoursesBySubjectCode(subjectCode);

  for (let yearIndex = 0; yearIndex < YEAR_LABELS.length; yearIndex++) {
    console.log(`[scraper]       Year: ${YEAR_LABELS[yearIndex]}`);
    const outcome = await search({ termCode, subjectCode, yearIndex });

    if (outcome.kind === 'no_results') continue;
    if (outcome.kind === 'too_many') {
      console.log(`[scraper]       ${YEAR_LABELS[yearIndex]} year still >300 — falling back to course-by-course`);
      const extra = await scrapeSectionsByCourse(termCode, subjectCode, courses, allResults);
      mergeResults(allResults, extra);
      continue;
    }

    mergeResults(allResults, scrapeAllCourseGroups(outcome.$));
  }

  return allResults;
}

// Searches one course at a time for a subject that still exceeds 300 sections
// even when filtered by year. Skips courses already captured in alreadyScraped.
async function scrapeSectionsByCourse(
  termCode: string,
  subjectCode: string,
  courses: { course_code: string }[],
  alreadyScraped: ScrapedCourseSections[],
): Promise<ScrapedCourseSections[]> {
  const scraped = new Set(alreadyScraped.map(r => r.course_code));
  const results: ScrapedCourseSections[] = [];

  for (const { course_code } of courses) {
    if (scraped.has(course_code)) continue;
    const params: SearchParams = { termCode, subjectCode, catalogNbr: course_code.replace(/\D/g, '') };
    const outcome = await search(params);
    if (outcome.kind !== 'results') continue;

    results.push(...scrapeAllCourseGroups(outcome.$));
  }

  return results;
}

function mergeResults(target: ScrapedCourseSections[], incoming: ScrapedCourseSections[]): void {
  for (const r of incoming) {
    const existing = target.find(a => a.course_code === r.course_code);
    if (existing) {
      const seen = new Set(existing.sections.map(s => s.section_code));
      for (const s of r.sections) {
        if (!seen.has(s.section_code)) existing.sections.push(s);
      }
    } else {
      target.push(r);
    }
  }
}

// The search results are split into groups, one per course (e.g. all ADM 1100
// sections together). Each #win0divSSR_CLSRSLT_WRK_GROUPBOX2GP$N element is
// the course header only — sections are not its children. Selecting headers
// and section rows together yields them in document order, so each section
// row belongs to the most recent header before it.
function scrapeAllCourseGroups($: CheerioAPI): ScrapedCourseSections[] {
  const groups: { headerText: string; indices: number[] }[] = [];

  $('[id^="win0divSSR_CLSRSLT_WRK_GROUPBOX2GP$"], [id^="MTG_CLASSNAME$"]').each((_, el) => {
    const id = $(el).attr('id') ?? '';
    if (id.startsWith('win0div')) {
      groups.push({ headerText: $(el).text().trim(), indices: [] });
      return;
    }
    const index = parseInt(id.split('$')[1], 10);
    if (!isNaN(index) && groups.length > 0) groups[groups.length - 1].indices.push(index);
  });

  const results: ScrapedCourseSections[] = [];
  for (const { headerText, indices } of groups) {
    const course_code = parseCourseCode(headerText);
    if (!course_code) continue;

    // Read all rows for this course first, then post-process.
    const raw = indices.map(i => readSectionRow($, i));

    // Within each section_code group: carry forward days_times, and pick the
    // best instructor (real name preferred over "Staff").
    // PeopleSoft suppresses repeated field values in sub-rows of the same section,
    // so rows after the first may have blank days_times / instructor even though
    // the values haven't changed.
    let gi = 0;
    while (gi < raw.length) {
      const code = raw[gi].section_code;
      const groupEnd = raw.findIndex((s, j) => j > gi && s.section_code !== code);
      const group = raw.slice(gi, groupEnd === -1 ? undefined : groupEnd);

      const bestInstructor =
        group.map(s => s.instructor).find(ins => ins && ins !== 'Staff') ??
        group.map(s => s.instructor).find(ins => !!ins) ??
        '';

      let lastDaysTimes = '';
      for (const s of group) {
        if (!s.days_times && lastDaysTimes) {
          s.days_times = lastDaysTimes;
        } else if (s.days_times) {
          lastDaysTimes = s.days_times;
        }
        if ((!s.instructor || s.instructor === 'Staff') && bestInstructor) {
          s.instructor = bestInstructor;
        }
      }

      gi = groupEnd === -1 ? raw.length : groupEnd;
    }

    // For non-LEC sections still showing "Staff", use the LEC instructor from
    // this course if one is available — "Staff" is a placeholder for unassigned.
    const lecInstructor =
      raw
        .filter(s => s.component === 'LEC' && s.instructor && s.instructor !== 'Staff')
        .map(s => s.instructor)[0] ?? '';

    if (lecInstructor) {
      for (const s of raw) {
        if (s.component !== 'LEC' && (!s.instructor || s.instructor === 'Staff')) {
          s.instructor = lecInstructor;
        }
      }
    }

    results.push({ course_code, sections: raw });
  }
  return results;
}

// Looks up an element by id. The ids contain "$", which would need escaping
// in a #id selector, so an attribute selector is used instead.
function byId($: CheerioAPI, id: string) {
  return $(`[id="${id}"]`);
}

// Returns the element's text split on <br> (PeopleSoft's line separator),
// trimmed and with blank lines dropped — the equivalent of innerText lines.
function readLineList($: CheerioAPI, id: string): string[] {
  const el = byId($, id).clone();
  el.find('br').replaceWith('\n');
  return el.text().split('\n').map(s => s.trim()).filter(Boolean);
}

// Reads a multi-line cell, deduplicates the lines, and joins with " | ".
function readLines($: CheerioAPI, id: string): string {
  return [...new Set(readLineList($, id))].join(' | ');
}

// Reads the instructor cell for a section row. If the cell contains both
// "Staff" and real names (e.g. two meeting rows merged into one cell),
// the real names are preferred and "Staff" is dropped.
function readInstructor($: CheerioAPI, index: number): string {
  const unique = [...new Set(readLineList($, `MTG_INSTR$${index}`))];
  const realNames = unique.filter(n => n !== 'Staff');
  return (realNames.length > 0 ? realNames : unique).join(' | ');
}

// Reads one section row from the results table by its global index.
function readSectionRow($: CheerioAPI, index: number): ScrapedSectionResult {
  // textContent-style read: <br> contributes nothing, so "A00-LEC<br />FullSess."
  // becomes "A00-LECFullSess.", which parseClassName expects.
  const classname  = byId($, `MTG_CLASSNAME$${index}`).text().trim();
  const days_times = readLines($, `MTG_DAYTIME$${index}`);
  const instructor = readInstructor($, index);
  const { date_start, date_end } = readDateRange($, index);

  const { section_code, component, session } = parseClassName(classname);

  return { section_code, component, session, days_times, instructor, date_start, date_end };
}

// Reads the date range cell. Each line is "YYYY-MM-DD - YYYY-MM-DD" (one per
// meeting). Returns date_start and date_end as pipe-joined lists preserving
// position — e.g. "2026-06-22 | 2026-06-22" and "2026-07-31 | 2026-07-31".
function readDateRange($: CheerioAPI, index: number): { date_start: string; date_end: string } {
  const starts: string[] = [];
  const ends: string[] = [];
  for (const line of readLineList($, `MTG_TOPIC$${index}`)) {
    const [s, e] = line.split(' - ').map(p => p.trim());
    starts.push(s ?? '');
    ends.push(e ?? '');
  }
  return { date_start: starts.join(' | '), date_end: ends.join(' | ') };
}

// Parses "X00-DGDSession A" or "SLC2-SEMTerm" into its three parts.
// Section code is everything before the first "-". Component is all-caps
// letters after it; session starts where we first see uppercase+lowercase.
function parseClassName(raw: string): { section_code: string; component: string; session: string } {
  const dashIdx = raw.indexOf('-');
  if (dashIdx < 0) return { section_code: raw.trim(), component: '', session: '' };

  const section_code = raw.slice(0, dashIdx);
  const rest         = raw.slice(dashIdx + 1);

  const sessionIdx = rest.search(/[A-Z][a-z]/);
  const component  = (sessionIdx >= 0 ? rest.slice(0, sessionIdx) : rest).trim();
  const session    = (sessionIdx >= 0 ? rest.slice(sessionIdx) : '').trim();

  return { section_code, component, session };
}

// Extracts the course code from a group header like "ADM 1100 - Introduction to Business".
function parseCourseCode(headerText: string): string | null {
  const match = headerText.match(/\b([A-Z]{2,6}\s+\d{4}[A-Z]?)\s+-\s+/);
  return match ? match[1].replace(/\s+/g, ' ').trim() : null;
}

