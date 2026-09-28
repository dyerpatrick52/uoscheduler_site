import { scrapeTerms } from './src/scraper/terms';
import { scrapeSubjects } from './src/scraper/subjects';
import { scrapeCoursesForSubject } from './src/scraper/courses';
import { scrapeSectionsForSubject } from './src/scraper/sections';

// Smoke test: scrapes one subject end to end and prints what it found,
// without touching the database. Usage: TEST_SUBJECT=SEG npm run test:scrape
const TEST_SUBJECT = process.env.TEST_SUBJECT ?? 'CSI';

async function runTestScrape(): Promise<void> {
  const subjects = await scrapeSubjects();
  const subject  = subjects.find(s => s.subject_code === TEST_SUBJECT);
  if (!subject) throw new Error(`Subject ${TEST_SUBJECT} not found in catalogue`);
  console.log(`[test] ${subjects.length} subjects in catalogue — using ${subject.subject_code} (${subject.subject_name})`);

  const courses = await scrapeCoursesForSubject(TEST_SUBJECT);
  console.log(`[test] ${courses.length} catalogue courses, e.g. ${courses[0]?.course_code} — ${courses[0]?.course_title}`);

  const terms = await scrapeTerms();
  console.log(`[test] Terms: ${terms.map(t => `${t.term_name} (${t.term_code})`).join(', ')}`);

  for (const term of terms) {
    const results  = await scrapeSectionsForSubject(term.term_code, TEST_SUBJECT);
    const sections = results.flatMap(r => r.sections);
    console.log(`[test] ${term.term_name}: ${results.length} courses, ${sections.length} sections`);
    if (sections[0]) console.log(`[test]   e.g. ${results[0].course_code} ${JSON.stringify(sections[0])}`);
  }
}

runTestScrape().catch(err => {
  console.error('[test] Fatal:', err);
  process.exit(1);
});
