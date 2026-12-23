export type PositiveNumberInput =
  { type: "empty" } | { type: "invalid" } | { type: "valid"; value: number };

/** A plain positive decimal, with either a decimal point or comma and no grouping or units. */
export function parsePositiveNumberInput(input: string): PositiveNumberInput {
  const text = input.trim();
  if (!text) return { type: "empty" };
  if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text)) return { type: "invalid" };
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) && value > 0
    ? { type: "valid", value }
    : { type: "invalid" };
}

/** Keep saved numbers editable as plain decimals even when String(value) uses an exponent. */
export function formatPositiveNumberInput(value: number): string {
  const text = String(value);
  if (!Number.isFinite(value) || value <= 0) return text;
  const [coefficient, exponent] = text.split("e");
  if (exponent === undefined) return text;
  const [integer, fraction = ""] = coefficient.split(".");
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  // Number.toString uses a positive exponent only at 1e21 and above, beyond its significant
  // digits; negative exponents place the point before the coefficient (handled above).
  return digits + "0".repeat(point - digits.length);
}
