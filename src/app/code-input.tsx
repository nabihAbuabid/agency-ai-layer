export const CodeInput = () => (
  <label>הקוד מהמסרון<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="ltr" required /></label>
);
