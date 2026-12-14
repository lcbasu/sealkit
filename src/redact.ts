/**
 * Strip secret values from any text before it reaches the model, a log line or
 * an error. Two layers: the exact values Sealkit loaded (keys from .env), and
 * patterns for credential formats seen in Terminal 3 and vendor docs, so a
 * secret Sealkit never loaded (say, echoed by an upstream) is still masked.
 */
const PATTERNS: readonly RegExp[] = [
  /0x[0-9a-fA-F]{64}/g, // Ethereum private key (the T3N_API_KEY format)
  /t3n_key_[A-Za-z0-9_-]+/g, // Terminal 3 org-agent API key
  /duffel_(?:test|live)_[A-Za-z0-9_-]+/g, // Duffel access token
  /sk_(?:test|live)_[A-Za-z0-9]+/g, // Stripe-style secret key
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/g,
];

export const REDACTED = "[redacted]";

export class Redactor {
  private readonly secrets = new Set<string>();

  /** Register a value to mask. Values shorter than 8 characters are ignored to avoid masking ordinary words. */
  add(value: string | undefined): void {
    if (value === undefined) return;
    const v = value.trim();
    if (v.length >= 8) this.secrets.add(v);
  }

  redact(text: string): string {
    let out = text;
    // Longest first, so a secret that contains another is masked whole.
    for (const s of [...this.secrets].sort((a, b) => b.length - a.length)) {
      out = out.split(s).join(REDACTED);
    }
    for (const re of PATTERNS) out = out.replace(re, REDACTED);
    return out;
  }

  /** Deep-redact any JSON-serialisable value by round-tripping through text. */
  redactValue<T>(value: T): T {
    if (value === undefined) return value;
    return JSON.parse(this.redact(JSON.stringify(value))) as T;
  }
}
