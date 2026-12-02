// An agent's mention handle is always made from its name (openspec
// add-agents, design §15): never edited on its own. No database import:
// Setup shows the handle live while the person types the name.
export const HANDLE_MAX = 40;
export const HANDLE_MIN = 2;

// Cuts a handle to `max` characters, at a hyphen where possible.
function cut(slug: string, max: number) {
  if (slug.length <= max) return slug;
  const head = slug.slice(0, max);
  const hyphen = head.lastIndexOf("-");
  // At the last hyphen when the cut falls inside a word; a single word
  // longer than `max` is cut where it is.
  const cutAt = slug[max] === "-" ? max : hyphen >= HANDLE_MIN ? hyphen : max;
  return slug.slice(0, cutAt).replace(/-+$/g, "");
}

// "Release QA assistant" → release-qa-assistant, "Prüfer (Testläufe)" →
// pruefer-testlaeufe. Lowercase; ä/ö/ü/ß → ae/oe/ue/ss; other accents
// dropped (NFKD); everything outside a–z and 0–9 a hyphen; repeated and
// outer hyphens dropped; at most 40 characters, keeping a trailing number
// ("… 2" stays "-2", so a numbered name keeps its numbered handle). May be
// shorter than HANDLE_MIN: such a name is refused (handleProblem).
export function handleFrom(name: string) {
  const slug = name
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= HANDLE_MAX) return slug;
  const number = /-(\d{1,6})$/.exec(slug);
  if (number) {
    const head = cut(slug.slice(0, -number[0].length), HANDLE_MAX - number[0].length);
    if (head) return `${head}${number[0]}`;
  }
  return cut(slug, HANDLE_MAX);
}

// The German errors (English in lib/i18n-errors.ts): too short, taken.
export const HANDLE_TOO_SHORT = "Dieser Name ergibt keinen Erwähnungsnamen: Er braucht mindestens zwei Buchstaben a–z oder Ziffern.";
export const handleTooShort = (handle: string) => handle.length < HANDLE_MIN;
export const handleTaken = (handle: string) => `Ein anderer Agent heißt schon @${handle}.`;
