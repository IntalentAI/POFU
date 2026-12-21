import { dateOnly } from "./types";

// Zoho People reads and writes dates in the organisation's date format; this module has no
// server-only imports so the settings form can use the list of formats.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Date formats a Zoho People organisation can use (Settings → Company details). */
export const ZOHO_DATE_FORMATS = ["dd-MMM-yyyy", "dd MMM yyyy", "yyyy-MM-dd", "dd/MM/yyyy", "MM/dd/yyyy", "dd-MM-yyyy", "MM-dd-yyyy", "dd.MM.yyyy"] as const;

/** Format YYYY-MM-DD in one of Zoho's organisation date formats. */
export function zohoDate(iso: string, format = "dd-MMM-yyyy") {
  const [y, m, d] = iso.split("-");
  const mon = MONTHS[Number(m) - 1];
  switch (format) {
    case "yyyy-MM-dd": return iso;
    case "dd/MM/yyyy": return `${d}/${m}/${y}`;
    case "MM/dd/yyyy": return `${m}/${d}/${y}`;
    case "dd-MM-yyyy": return `${d}-${m}-${y}`;
    case "MM-dd-yyyy": return `${m}-${d}-${y}`;
    case "dd.MM.yyyy": return `${d}.${m}.${y}`;
    case "dd MMM yyyy": return `${d} ${mon} ${y}`;
    default: return `${d}-${mon}-${y}`;
  }
}

/** Read a Zoho date back to YYYY-MM-DD: "21-Jan-2020", ISO, or numeric in the configured format. */
export function parseZohoDate(value: unknown, format = "dd-MMM-yyyy"): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const v = value.trim();
  const iso = dateOnly(v);
  if (iso) return iso;
  const pad = (n: string) => n.padStart(2, "0");
  const named = /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})/.exec(v);
  if (named) {
    const mi = MONTHS.findIndex((x) => x.toLowerCase() === named[2].toLowerCase());
    return mi < 0 ? null : `${named[3]}-${pad(String(mi + 1))}-${pad(named[1])}`;
  }
  const num = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(v);
  if (num) {
    const monthFirst = format.startsWith("MM");
    const [d, m] = monthFirst ? [num[2], num[1]] : [num[1], num[2]];
    return `${num[3]}-${pad(m)}-${pad(d)}`;
  }
  return null;
}
