const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

export const dayLabel = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function people(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Small words travel with the next one, so a stacked prompt doesn't leave "a" alone on a line. */
export function stack(prompt: string): string[] {
  const lines: string[] = [];
  let carry = "";
  for (const word of prompt.split(/\s+/).filter(Boolean)) {
    if (word.length <= 2 && !carry) {
      carry = word;
      continue;
    }
    lines.push(carry ? `${carry}\u00a0${word}` : word);
    carry = "";
  }
  if (carry) lines.push(carry);
  return lines;
}
