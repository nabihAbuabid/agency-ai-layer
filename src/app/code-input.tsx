import { codeChannel, type Contact } from "@/auth/code-channel";
import { maskPhone } from "@/auth/phone";

export const CodeSent = ({ to }: { to: Contact }) => (
  <p>{codeChannel() === "sms"
    ? <>שלחנו קוד במסרון לטלפון <span className="ltr">{maskPhone(to.phone)}</span>. הוא בתוקף ל-5 דקות.</>
    : <>שלחנו קוד למייל <span className="ltr">{to.email}</span>. הוא בתוקף ל-5 דקות. לא רואים אותו? כדאי לבדוק בספאם.</>}</p>
);

export const CodeInput = () => (
  <label>הקוד שקיבלת<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="ltr" required /></label>
);
