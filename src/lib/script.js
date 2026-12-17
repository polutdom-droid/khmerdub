// Thai, Lao, Burmese, Chinese, Japanese and Korean letters: Gemini sometimes slips them into Khmer text.
const FOREIGN = /[฀-໿က-႟ᄀ-ᇿ぀-ヿ㐀-鿿가-힯豈-﫿]/;

export const hasForeignScript = (text) => FOREIGN.test(text || '');

/** Is there anything a Khmer voice can say? Not in "...", "♪", "ៗ" or a line written only in Thai. */
export const isSpeakable = (text) => /[ក-ឳ០-៩A-Za-z0-9]/.test(text || '');
