// A local extractive title keeps pending, failed and historical tasks identifiable.
// It only labels the card. The session always receives the complete instruction.
const filler = new Set(
  'a about an and are as at be by can could do for from hello help hi hoping i if in is it like me my of on or our please so some something thank thanks that the then these this those to was we were with would you your'.split(
    ' ',
  ),
);

export function validTitle(value) {
  if (typeof value !== 'string') return null;
  const title = value.trim().replace(/\s+/gu, ' ');
  const count = title.split(' ').filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return count >= 5 && count <= 10 && title.length <= 150 ? title : null;
}

export function provisionalTitle(instruction = '', section = '') {
  const clauses = instruction.split(/(?:[.!?;:,]\s+|\n+)/u);
  let best = [];
  let highScore = -Infinity;
  for (const clause of clauses) {
    const words =
      clause
        .replace(/^(?:(?:could|would|can) you (?:please )?|please )/i, '')
        .match(/[\p{L}\p{N}]+(?:[’'._/-][\p{L}\p{N}]+)*/gu) ?? [];
    if (!words.length) continue;
    // Prefer a complete clause, otherwise extract the most informative ten-word span.
    const width = Math.min(10, words.length);
    for (let start = 0; start <= words.length - width; start++) {
      const span = words.slice(start, start + width);
      const significant = span.filter((word) => !filler.has(word.toLowerCase())).length;
      const score =
        significant / Math.max(5, width) +
        Math.min(significant, 5) / 10 +
        (start === 0 ? 0.15 : 0) +
        (width === words.length ? 0.2 : 0) -
        (filler.has(span.at(-1).toLowerCase()) ? 0.25 : 0);
      if (score > highScore) {
        best = span;
        highScore = score;
      }
    }
  }
  if (!best.length) return 'Request for the selected note passage';
  const phrase = best.map((word) => (word.length > 32 ? word.slice(0, 31) + '…' : word)).join(' ');
  if (best.length < 5) {
    const heading = section.split('\n').at(-1).trim();
    const subject = heading
      .split(/\s+/u)
      .slice(0, 7 - best.length)
      .join(' ');
    return (
      (subject && validTitle(phrase + ' in the section “' + subject + '”')) ||
      'Request for this passage: ' + phrase
    );
  }
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}
