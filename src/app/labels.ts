export const ROLE = { owner: "בעל סוכנות", agent: "סוכן", referent: "רפרנט", billing: "גבייה", platform_admin: "מנהל מערכת" } as const;
export const USER_STATUS = { invited: "ממתין להצטרפות", active: "פעיל", disabled: "מושבת" } as const;
export const PAYMENT = { unknown: "לא ידוע", ok: "תקין", overdue: "חוב פתוח" } as const;
export const ACTOR = { user: "עובד", model: "מודל", system: "מערכת" } as const;

export const LABELS: Record<string, string> = {
  car: "רכב", home: "דירה", business: "עסק", personal: "פרט", pension: "פנסיוני",
  duplicate: "כפל אפשרי", missing: "כיסוי חסר", price: "מחיר חריג",
  pending: "ממתין", approved: "אושר", rejected: "נדחה", denied: "נדחה", signed: "נחתם", revoked: "בוטל",
  new: "חדש", in_progress: "בטיפול", closed: "נסגר",
  sold: "נמכר", not_relevant: "לא רלוונטי", declined: "הלקוח סירב",
  maslaka: "מסלקה", policies: "פוליסות", har_habituach: "הר הביטוח", marketing: "דיוור",
  surense: "שורנס", policy_pdf: "פוליסה", manual: "הזנה ידנית", policy: "פוליסה", signed_consent: "הרשאה חתומה", id_card: "צילום ת\"ז", other: "אחר",
  read: "נקרא", unclear: "לא ברור", failed: "נכשל", whatsapp: "וואטסאפ", sms: "מסרון", email: "מייל", phone: "טלפון",
  draft: "טיוטה", queued: "בתור", sent: "נשלח", received: "התקבל", handled: "טופל", running: "בביצוע", cancelled: "בוטל",
  "surense.read_case": "קריאת תיק משורנס", "surense.update_field": "עדכון פרט בשורנס", "surense.signature_link": "קישור חתימה בשורנס",
  "surense.upload_document": "העלאת מסמך לשורנס", "surense.finding_status": "סטטוס ממצא בשורנס",
};
export const label = (key: unknown) => LABELS[String(key)] ?? String(key ?? "");

export const ACTIONS: Record<string, string> = {
  view: "צפייה בתיק", view_list: "צפייה ברשימה", insert: "יצירה", update: "שינוי", delete: "מחיקה", send: "שליחה", download: "הורדת קובץ",
  login: "כניסה", login_failed: "כניסה שנכשלה", logout: "יציאה", invite: "הזמנת עובד", sms_code: "שליחת קוד אימות",
  job_queued: "משימה נכנסה לתור", job_retry: "משימה נכשלה, ינוסה שוב", job_failed: "משימה עברה לכשלים", job_succeeded: "משימה הושלמה",
  job_retried_by_user: "ניסיון חוזר ביוזמת עובד", job_resolved_by_user: "כשל טופל ידנית", job_cancelled: "משימה בוטלה כי הלקוח ביטל הרשאה",
};

/** שמות הטבלאות והשדות כפי שהם מוצגים בעמודת הפירוט של היומן. */
const TERMS: Record<string, string> = {
  customers: "פרטי קשר", customer_identity: "פרטי זיהוי", customer_assignments: "שיוך רפרנט", documents: "מסמך", file_name: "שם קובץ", sha256: "טביעת קובץ", read_status: "מצב קריאה", uploaded_by: "מי העלה", consents: "הסכמה",
  policies: "פוליסה", findings: "ממצא", communications: "פנייה", access_grants: "גישת מנהל מערכת", users: "עובד", jobs: "משימה",
  chat_conversations: "שיחה בצ'אט", chat_messages: "הודעה בצ'אט", chat_actions: "פעולה מהצ'אט", chat: "דרך הצ'אט", customer_ids: "לקוחות", author: "כותב", body: "תוכן",
  conversation_id: "שיחה", message_id: "שאלה", kind: "סוג", payload: "פרטים", delete_after: "מועד מחיקה", asked_at: "מועד שאלה", seq: "מספר",
  marketing_links: "קישור קבוע", token: "כתובת", name: "שם", source: "מקור", active: "פעיל", manager_id: "מת\"ל", proxy_maslaka: "ייפוי כוח למסלקה",
  proxy_har_habituach: "ייפוי כוח להר הביטוח", proxy_policies: "ייפוי כוח לפוליסות", maslaka_account: "חשבון מסלקה", license_holder_id: "בעל רישיון",
  documents_step: "שלב מסמכים", family_step: "שלב בני משפחה", auto_lead: "הקמת ליד", lead_type: "סוג ליד ראשי", lead_subtype: "סוג ליד משני", handler_id: "גורם מטפל",
  employer_field: "שדה מעסיק", notes_field: "שדה הערות", created_by: "מי יצר",
  leads: "ליד", lead_family: "בן משפחה של ליד", lead_files: "צילום ת\"ז של ליד", lead_ids: "לידים", link_id: "קישור", lead_id: "ליד", gender: "מגדר", employer: "מקום עבודה",
  notes: "הערות", consent_version: "נוסח האישור", consented_at: "מועד האישור", key_hash: "מפתח הטופס", relation: "קרבה", side: "צד",
  branch_settings: "הגדרות תחום", branch: "תחום", assigned_to: "הוקצה לסוכן", work_status: "מצב טיפול", closed_at: "מועד סגירה", priority: "עדיפות",
  priority_missing: "עדיפות כיסוי חסר", priority_duplicate: "עדיפות כפל", priority_price: "עדיפות מחיר חריג",
  audit_log: "יומן פעולות", surense: "שורנס", full_name: "שם", phone: "טלפון", email: "מייל", preferred_channel: "ערוץ מועדף",
  payment_status: "מצב תשלום", agent_id: "סוכן מטפל", user_id: "עובד", id_number: "תעודת זהות", id_issue_date: "תאריך הנפקה", birth_date: "תאריך לידה",
  role: "תפקיד", status: "מצב", reason: "סיבה", decision: "החלטה", decision_reason: "נימוק", decided_by: "מי החליט", decided_at: "מועד החלטה", finding_id: "ממצא", outcome: "תוצאה", expires_at: "תוקף",
  scope: "היקף", wording_version: "נוסח", signed_at: "מועד חתימה", valid_until: "תוקף", revoked_at: "מועד ביטול", revoked_by: "מי רשם את הביטול", revoked_by_link: "בוטל מהקישור האישי",
  surense_done_at: "מועד הביטול בשורנס", surense_done_by: "מי ביטל בשורנס", optout_links: "קישור אישי לביטול",
  started: "התחילה", finished: "הסתיימה", stopped: "נעצרה",
};
export const term = (key: string) => TERMS[key] ?? key;

const zone = { timeZone: "Asia/Jerusalem" } as const;
export const dateTime = (d: unknown) => d ? new Date(d as string).toLocaleString("he-IL", { ...zone, dateStyle: "short", timeStyle: "short" }) : "";
export const date = (d: unknown) => d ? new Date(d as string).toLocaleDateString("he-IL", zone) : "";
