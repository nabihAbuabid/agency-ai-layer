import type { BrowserContext, FileChooser, Page, Route } from "playwright";
import { JobError } from "@/queue/runner";

export type UploadFile = { name: string; mimeType: string; buffer: Buffer };

/**
 * הדפדפן שבו פתוחה שורנס. הוא אוכף גבולות שלא תלויים במה שהמודל בוחר לעשות:
 * - אין גלישה מחוץ לכתובת של שורנס.
 * - בקשה שכותבת נתונים נחסמת, אלא אם פתחנו במפורש חלון כתיבה.
 * - בקשת מחיקה נחסמת תמיד.
 * - אפשר להעלות רק את הקובץ שהמערכת הכינה.
 */
export class Computer {
  private writesOpen = false;
  private blockedWrite = false;
  private down = false;
  private upload: UploadFile | null = null;
  /** מעבר דף שהתחיל והדף החדש עוד לא הופיע. */
  private navigating = false;
  private constructor(readonly page: Page, readonly baseUrl: URL, private readonly waitForIdle: boolean) {}

  /** waitForIdle: להמתין שהרשת תשקוט אחרי כל צעד. נחוץ באתר שטוען נתונים ברקע, ומיותר מול מסכי הדמה. */
  static async attach(context: BrowserContext, baseUrl: string, { waitForIdle = true } = {}): Promise<Computer> {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const computer = new Computer(page, new URL(baseUrl), waitForIdle);
    await page.route("**/*", (route) => computer.gate(route));
    page.on("filechooser", (chooser) => void computer.choose(chooser));
    page.on("dialog", (dialog) => void dialog.dismiss());
    page.on("popup", (popup) => void popup.close());
    page.on("request", (r) => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) computer.navigating = true;
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) computer.navigating = false;
    });
    page.on("response", (r) => {
      if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) computer.down = r.status() >= 500;
    });
    page.on("requestfailed", (r) => {
      if (!r.isNavigationRequest() || r.frame() !== page.mainFrame()) return;
      computer.navigating = false;
      if (!computer.blockedWrite) computer.down = true;
    });
    return computer;
  }

  private async gate(route: Route): Promise<void> {
    const request = route.request();
    const sameSite = new URL(request.url()).origin === this.baseUrl.origin;
    const reads = ["GET", "HEAD", "OPTIONS"].includes(request.method());
    if (request.method() === "DELETE" || (!sameSite && (request.isNavigationRequest() || !reads))) return route.abort("blockedbyclient");
    if (!reads && !this.writesOpen) {
      this.blockedWrite = true;
      return route.abort("blockedbyclient");
    }
    return route.continue();
  }

  private async choose(chooser: FileChooser): Promise<void> {
    if (this.upload) await chooser.setFiles(this.upload);
  }

  async home(): Promise<void> {
    this.down = false;
    this.blockedWrite = false;
    await this.page.goto(this.baseUrl.toString()).catch(() => (this.down = true));
    this.assertUp();
  }

  /** שורנס לא זמינה היא תקלה זמנית, בשונה ממסך לא מוכר. */
  assertUp(): void {
    if (this.down) throw new JobError("SURENSE_DOWN", "שורנס לא זמינה", false);
    if (this.blockedWrite) throw new JobError("WRITE_BLOCKED", "נחסם ניסיון לשמור בשורנס לפני שהערך נבדק", true);
  }

  async allowWrites<T>(fn: () => Promise<T>, upload: UploadFile | null = null): Promise<T> {
    this.writesOpen = true;
    this.upload = upload;
    try {
      const result = await fn();
      await this.settle();
      return result;
    } finally {
      this.writesOpen = false;
      this.upload = null;
    }
  }

  async settle(): Promise<void> {
    // אחרי שמירה הדף הישן עדיין "טעון" עד שהחדש מופיע. בלי ההמתנה, הצעד הבא מתנגש במעבר ונראה כאילו שורנס נפלה.
    for (const until = Date.now() + 5000; this.navigating && Date.now() < until;) await this.page.waitForTimeout(10);
    await this.page.waitForLoadState("load").catch(() => {});
    if (this.waitForIdle) await this.page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  }

  async screenshot(): Promise<string> {
    return (await this.page.screenshot({ type: "png" })).toString("base64");
  }

  /** קישורים שמוצגים במסך, מתוך הדף עצמו. קריאה של קישור ארוך מתמונה עלולה לטעות בתו. */
  async visibleUrls(): Promise<string[]> {
    const found = await this.page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("input, textarea, a, p, span, div")]
        .filter((e) => e.checkVisibility())
        .map((e) => (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.value
          : e.childElementCount === 0 ? (e.textContent ?? "") : "").trim())
        .filter((t) => /^https:\/\/\S+$/.test(t)));
    return [...new Set(found)];
  }

  close = () => this.page.close();
}
