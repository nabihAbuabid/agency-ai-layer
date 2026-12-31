/** קורא את גוף הבקשה, ומפסיק ברגע שעברו את המגבלה, גם אם הדפדפן לא הצהיר על גודל נכון. null = גדול מדי. */
export async function readBody(request: Request, max: number): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length")) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
