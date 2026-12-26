import { JobError } from "@/queue/runner";
import type { ScreenAgent } from "./agent";
import type { Computer, UploadFile } from "./computer";
import {
  CONSENT_KINDS, WRITABLE_FIELDS,
  type Cell, type ConsentKind, type ScreenData, type ScreenId, type Step, type WritableField,
} from "./screens";

const stop = (code: string, message: string) => new JobError(code, message, true);
const digits = (v: string | null) => (v ?? "").replace(/\D/g, "").padStart(9, "0");
const text = (v: string | null) => (v ?? "").replace(/\s+/g, " ").trim();
const canonical = (field: WritableField, v: string | null) => (field === "phone" ? (v ?? "").replace(/\D/g, "") : text(v));

export type Outcome = "written" | "already_there";
export type FieldWrite = {
  field: WritableField;
  value: string;
  /** אישור אדם לדריסה: הערך הקיים שהוא ראה ואישר להחליף. */
  approvedToReplace?: string;
};

/**
 * הפעולות המותרות בשורנס. הסדר והבדיקות נקבעים כאן בקוד, והמודל רק מבצע צעד אחד
 * או קורא מסך אחד בכל פעם. כל פעולה בטוחה להרצה חוזרת: היא בודקת קודם אם התוצאה כבר קיימת.
 */
export class Surense {
  constructor(
    private readonly computer: Computer,
    private readonly agent: ScreenAgent,
    private readonly idNumber: string,
    private readonly signal: AbortSignal,
  ) {
    if (!/^\d{9}$/.test(idNumber)) throw stop("BAD_ID", "תעודת הזהות של הלקוח חסרה או לא תקינה");
  }

  async readCase() {
    const details = await this.openCase();
    await this.act({ kind: "open_tab", tab: "policies" });
    const policies: ScreenData<"policies">["rows"] = [];
    for (let page = 0; ; page++) {
      if (page === 30) throw stop("TOO_MANY_PAGES", "רשימת הפוליסות ארוכה מהצפוי");
      const { rows, hasMore } = await this.read("policies");
      policies.push(...rows);
      if (!hasMore) break;
      await this.act({ kind: "next_page" });
    }
    return { fullName: details.fullName, fields: details.fields, policies };
  }

  async updateField({ field, value, approvedToReplace }: FieldWrite): Promise<Outcome> {
    const spec = WRITABLE_FIELDS[field];
    if (!spec?.valid(value)) throw stop("VALUE_NOT_ALLOWED", "השדה או הערך לא ברשימת הכתיבה המותרת");
    const same = (cell: Cell, expected: string) => cell.state === "value" && canonical(field, cell.value) === canonical(field, expected);

    const before = (await this.openCase()).fields;
    const current = before[field];
    if (current.state === "unclear") throw stop("UNCLEAR", `לא ניתן לקרוא בוודאות את השדה ${spec.label}`);
    if (same(current, value)) return "already_there";
    if (current.state === "value" && !(approvedToReplace !== undefined && same(current, approvedToReplace))) {
      throw stop("EXISTING_VALUE", `בשדה ${spec.label} כבר רשום ערך אחר. נדרשת הכרעת אדם`);
    }

    await this.act({ kind: "open_edit" });
    await this.read("case_edit");
    await this.act({ kind: "fill_field", field, value });
    const filled = (await this.read("case_edit")).fields;
    for (const key of Object.keys(WRITABLE_FIELDS) as WritableField[]) {
      const ok = key === field ? same(filled[key], value)
        : filled[key].state === before[key].state && canonical(key, filled[key].value) === canonical(key, before[key].value);
      if (!ok) throw stop("FORM_MISMATCH", "הטופס לפני השמירה לא תואם למה שהיה צריך להיכתב. שום דבר לא נשמר");
    }
    await this.commit({ kind: "commit", what: "save_field" });

    if (!same((await this.openCase()).fields[field], value)) {
      throw stop("NOT_SAVED", `אחרי השמירה, השדה ${spec.label} לא מציג את הערך שנכתב`);
    }
    return "written";
  }

  async signatureLink(consent: ConsentKind): Promise<{ url: string; outcome: Outcome }> {
    if (!(consent in CONSENT_KINDS)) throw stop("VALUE_NOT_ALLOWED", "סוג ההרשאה לא מוכר");
    const pending = async () => {
      await this.openCase();
      await this.act({ kind: "open_tab", tab: "consents" });
      const { rows } = await this.read("consents");
      const mine = rows.filter((r) => r.kind === consent);
      if (mine.some((r) => r.status === "unclear")) throw stop("UNCLEAR", "לא ניתן לקרוא בוודאות את מצב ההרשאה");
      if (mine.some((r) => r.status === "signed")) throw stop("ALREADY_SIGNED", "הלקוח כבר חתם על ההרשאה הזו");
      return mine.some((r) => r.status === "pending");
    };
    const existed = await pending();
    if (!existed) {
      await this.commit({ kind: "commit", what: "create_signature_link", consent });
      if (!(await pending())) throw stop("NOT_SAVED", "קישור החתימה לא מופיע בתיק אחרי שהופק");
    }
    await this.act({ kind: "show_signature_link", consent });
    const shown = await this.read("signature_link");
    if (shown.kind !== consent) throw stop("FORM_MISMATCH", "במסך מוצג קישור להרשאה אחרת");
    const urls = await this.computer.visibleUrls();
    if (urls.length !== 1) throw stop("UNCLEAR", "לא נמצא במסך קישור חתימה אחד ויחיד");
    return { url: urls[0], outcome: existed ? "already_there" : "written" };
  }

  async uploadFile(file: UploadFile): Promise<Outcome> {
    const listed = async () => {
      await this.openCase();
      await this.act({ kind: "open_tab", tab: "documents" });
      return (await this.read("documents")).rows.some((r) => r.name.state === "value" && text(r.name.value) === text(file.name));
    };
    if (await listed()) return "already_there";
    await this.commit({ kind: "commit", what: "upload_file" }, file);
    if (!(await listed())) throw stop("NOT_SAVED", "הקובץ לא מופיע בתיק אחרי ההעלאה");
    return "written";
  }

  /** מוסיף הערה לתיק. ref מזהה אותה, כדי שהרצה חוזרת לא תוסיף אותה פעמיים. */
  async addNote(ref: string, body: string): Promise<Outcome> {
    const note = `${body} [${ref}]`;
    const listed = async () => {
      await this.openCase();
      await this.act({ kind: "open_tab", tab: "notes" });
      return (await this.read("notes")).rows.find((r) => r.text.value?.includes(`[${ref}]`));
    };
    if (await listed()) return "already_there";
    await this.act({ kind: "open_new_note" });
    await this.read("note_edit");
    await this.act({ kind: "fill_note", text: note });
    if (text((await this.read("note_edit")).text.value) !== text(note)) {
      throw stop("FORM_MISMATCH", "ההערה לפני השמירה לא תואמת למה שהיה צריך להיכתב. שום דבר לא נשמר");
    }
    await this.commit({ kind: "commit", what: "save_note" });
    if (text((await listed())?.text.value ?? null) !== text(note)) throw stop("NOT_SAVED", "ההערה לא מופיעה בתיק אחרי השמירה");
    return "written";
  }

  private async openCase(): Promise<ScreenData<"case">> {
    await this.computer.home();
    await this.act({ kind: "open_case", idNumber: this.idNumber });
    return this.read("case");
  }

  private async act(step: Step): Promise<void> {
    this.signal.throwIfAborted();
    await this.agent.act(step, this.signal);
    await this.computer.settle();
    this.computer.assertUp();
  }

  /** נקרא רק מיד אחרי read, שמוודאת שת"ז הלקוח הנכון מוצגת במסך. */
  private async commit(step: Extract<Step, { kind: "commit" }>, upload?: UploadFile): Promise<void> {
    this.signal.throwIfAborted();
    await this.computer.allowWrites(() => this.agent.act(step, this.signal), upload);
    this.computer.assertUp();
  }

  private async read<S extends ScreenId>(screen: S): Promise<ScreenData<S>> {
    const reading = await this.agent.read(screen, this.signal);
    this.signal.throwIfAborted();
    if (reading.at === "login") throw new JobError("LOGGED_OUT", "שורנס מנותקת. עובד הסוכנות צריך להתחבר מחדש", false);
    if (reading.at === "other") throw stop("UNKNOWN_SCREEN", "הופיע מסך לא מוכר");
    const id = reading.data.idNumber;
    if (id.state !== "value" || digits(id.value) !== this.idNumber) {
      throw stop("ID_MISMATCH", "תעודת הזהות במסך לא תואמת ללקוח");
    }
    return reading.data;
  }
}
