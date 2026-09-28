import { openSession } from './http';

export interface ScrapedTerm {
  term_code: string;
  term_name: string;
}

// Reads all available terms from the term dropdown on the search page.
// Each <option> has a numeric value (e.g. "2251") and display text
// (e.g. "Winter 2025"). Both are stored so we can label runs in the DB.
export async function scrapeTerms(): Promise<ScrapedTerm[]> {
  const { $ } = await openSession();

  const terms: ScrapedTerm[] = [];

  $('select[id="CLASS_SRCH_WRK2_STRM$35$"] option').each((_, option) => {
    const value = $(option).attr('value') ?? null;
    const text  = $(option).text().trim();

    // Skip the blank placeholder option that appears at the top of the dropdown.
    if (isValidTermOption(value, text)) {
      terms.push({ term_code: value!, term_name: text });
    }
  });

  return terms;
}

// Filters out the empty default option ("Select a term") that has no value.
function isValidTermOption(value: string | null, text: string): boolean {
  return value !== null && value.trim() !== '' && text.length > 0;
}
