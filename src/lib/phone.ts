/** Same rules as the backend's phoneValidator.js. Returns a message to show, or null when fine. */
export const phoneError = (input: string): string | null => {
  const s = String(input || "").trim().replace(/[\s\-()]/g, "");
  if (!s) return "Enter your phone number.";
  if (s.startsWith("+") && !s.startsWith("+91")) {
    return /^\+\d{7,14}$/.test(s) ? null : "Enter a valid phone number with its country code.";
  }
  let core = s;
  if (s.startsWith("+91")) core = s.slice(3);
  else if (s.startsWith("91") && s.length === 12) core = s.slice(2);
  else if (s.startsWith("0") && s.length === 11) core = s.slice(1);
  if (!/^\d{10}$/.test(core)) return "Enter a 10-digit mobile number.";
  if (!/^[6-9]/.test(core)) return "Indian mobile numbers start with 6, 7, 8 or 9.";
  if (/^(\d)\1{9}$/.test(core)) return "Enter your real mobile number.";
  return null;
};
