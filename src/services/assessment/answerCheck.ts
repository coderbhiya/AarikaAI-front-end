import type { Question } from "./AssessmentQuestionRepository";

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
// "B) Paris" / "(b) paris" -> "paris"
const bare = (s: unknown) => norm(s).replace(/^\(?[a-d][.):]\s*/, "").trim();

/**
 * The option text an answer key points to. Keys are normally the exact option
 * text; older questions may have "B", "B) Paris" or the text with a label.
 */
export const resolveCorrectOption = (q: Pick<Question, "options" | "correctAnswer"> | null | undefined): string | null => {
  const key = q?.correctAnswer;
  const options = q?.options || [];
  if (!key) return null;
  const exact = options.find((o) => norm(o) === norm(key));
  if (exact !== undefined) return exact;
  const letter = norm(key).match(/^(?:option\s*)?\(?([a-d])\)?[.):]?$/);
  if (letter) return options[letter[1].charCodeAt(0) - 97] ?? null;
  const same = options.filter((o) => bare(o) && bare(o) === bare(key));
  return same.length === 1 ? same[0] : null;
};

/**
 * Is the chosen option the right one? Whole options are compared, never
 * prefixes: "10" is not "100", and option A is not right just because the
 * correct text starts with the letter "a".
 */
export const isMcqCorrect = (userAnswer: string | undefined, q: Pick<Question, "options" | "correctAnswer"> | null | undefined): boolean => {
  if (!q || !userAnswer || userAnswer === "Not Answered") return false;
  const correct = resolveCorrectOption(q);
  return correct !== null ? norm(userAnswer) === norm(correct) : norm(userAnswer) === norm(q.correctAnswer);
};

const words = (t: string) => String(t || "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const FILLER = new Set(["the", "a", "an", "is", "are", "of", "to", "in", "and", "if", "what", "which", "will", "be", "then", "find", "their", "his", "her", "there", "that", "this", "it", "for", "with", "by", "from", "at", "on", "as"]);

/** Same question with small rewording. Mirrors isSameQuestion in the backend's examQuestionQuality.js. */
export const isSameQuestion = (a: string, b: string): boolean => {
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return false;
  if (wa.join(" ") === wb.join(" ")) return true;
  const nums = (w: string[]) => w.filter((x) => /\d/.test(x)).sort().join(",");
  if (nums(wa) !== nums(wb)) return false;
  const sa = new Set(wa.filter((w) => !FILLER.has(w))), sb = new Set(wb.filter((w) => !FILLER.has(w)));
  const common = [...sa].filter((w) => sb.has(w)).length;
  return common / new Set([...sa, ...sb]).size >= (nums(wa) ? 0.6 : 0.8);
};
