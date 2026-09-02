// Sends the report via Resend. Imported dynamically so the rest of the service
// (and --dry-run) needs no dependency installed.

export async function sendEmail({ apiKey, from, to, subject, html, text }) {
  const { Resend } = await import('resend');
  const resend = new Resend(apiKey);
  const { data, error } = await resend.emails.send({ from, to, subject, html, text });
  if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
  return data;
}
