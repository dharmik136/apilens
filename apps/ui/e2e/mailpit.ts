// Reads sign-in codes from the dev Mailpit (APILENS_E2E_MAILPIT_URL, default http://localhost:8025).

const MAILPIT = (process.env.APILENS_E2E_MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");

/** The 6-digit code in the body of Mailpit message `id`; the email shows it as "123 456". */
export async function codeInMail(id: string): Promise<string> {
  const res = await fetch(`${MAILPIT}/api/v1/message/${id}`);
  if (!res.ok) throw new Error(`mailpit message: HTTP ${res.status}`);
  const { Text } = (await res.json()) as { Text: string };
  const code = Text.match(/^\s*(\d{3}) (\d{3})\s*$/m);
  if (!code) throw new Error(`no code in the email: ${Text}`);
  return code[1] + code[2];
}
