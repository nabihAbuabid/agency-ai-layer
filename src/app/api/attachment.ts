/** תמיד הורדה ולא פתיחה בדפדפן, כדי שקובץ לא יוכל להריץ קוד בתוך האתר. */
export function attachment(name: string, content: Buffer): Response {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(new Uint8Array(content), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`, "Cache-Control": "no-store" },
  });
}
