// Thai, Lao, Burmese, Chinese, Japanese and Korean letters, and Chinese/Japanese punctuation
// (。，！？「」 and full-width forms): Gemini sometimes slips them into Khmer text.
const FOREIGN = /[฀-໿က-႟ᄀ-ᇿ⺀-⿟　-ヿ㐀-鿿ꥠ-꥿가-힯豈-﫿︰-﹏＀-￯]|[\uD840-\uD87F][\uDC00-\uDFFF]/;
const KHMER = /[ក-ឳ]/;
const LETTER = /\p{L}/u;

export const hasForeignScript = (text) => FOREIGN.test(text || '');

/**
 * What is wrong with a line's Khmer text, or '' when it looks fine:
 * 'empty' — nothing was translated; 'foreign' — Thai/Chinese/… letters;
 * 'untranslated' — letters but not one Khmer letter (the original was copied instead of translated).
 */
export function lineProblem(s) {
  const k = (s?.khmer || '').trim();
  if (!k) return (s?.original || '').trim() ? 'empty' : '';
  if (hasForeignScript(k)) return 'foreign';
  if (!KHMER.test(k) && LETTER.test(k) && k.replace(/[^\p{L}]/gu, '').length > 3) return 'untranslated';
  return '';
}

export const PROBLEM_TEXT = {
  empty: 'មិនទាន់បានបកប្រែ',
  foreign: 'មានអក្សរមិនមែនខ្មែរ',
  untranslated: 'មិនទាន់បកប្រែជាខ្មែរ',
};

/** Is there anything a Khmer voice can say? Not in "...", "♪", "ៗ" or a line written only in Thai. */
export const isSpeakable = (text) => /[ក-ឳ០-៩A-Za-z0-9]/.test(text || '');
