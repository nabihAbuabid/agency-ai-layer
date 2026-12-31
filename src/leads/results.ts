import type { Role, Tx } from "@/db/context";

/** כמה השאירו פרטים וכמה הפכו ללקוחות, לפי מקום הפרסום. כל אחד רואה רק את הלידים שמותר לו לראות, כי המסד מסנן. */
export const RESULT_ROLES = ["owner", "agent"] as const satisfies Role[];
export const PERIODS = { all: null, year: "1 year", quarter: "3 months", month: "1 month" } as const;
export type Period = keyof typeof PERIODS;
export const parsePeriod = (v: unknown): Period => (typeof v === "string" && Object.hasOwn(PERIODS, v) ? (v as Period) : "all");

export type Counts = { leads: number; customers: number; open: number; not_relevant: number };
export type LinkResult = Counts & { link_id: string; name: string | null; active: boolean | null };
export type SourceResult = Counts & { source: string; links: LinkResult[] };

const add = (a: Counts, b: Counts): Counts => ({ leads: a.leads + b.leads, customers: a.customers + b.customers, open: a.open + b.open, not_relevant: a.not_relevant + b.not_relevant });
const ZERO: Counts = { leads: 0, customers: 0, open: 0, not_relevant: 0 };
/** מי שהביא יותר לקוחות קודם, ואז מי שהביא יותר לידים. */
const best = (a: Counts, b: Counts) => b.customers - a.customers || b.leads - a.leads;

/** אחוז הלידים שהפכו ללקוחות, או null כשאין לידים. */
export const rate = (c: Counts): number | null => (c.leads === 0 ? null : Math.round((c.customers / c.leads) * 100));

export async function getResults(tx: Tx, period: Period): Promise<{ total: Counts; sources: SourceResult[] }> {
  // המקור נלקח מהליד, כפי שהיה כשהפרטים מולאו. קישור פעיל שעוד לא הגיע ממנו אף אחד מופיע עם אפס.
  const { rows } = await tx.query<LinkResult & { source: string }>(
    `with counted as (
       select link_id, source, count(*)::int as leads, (count(*) filter (where status = 'customer'))::int as customers,
              (count(*) filter (where status in ('new', 'in_progress')))::int as open, (count(*) filter (where status = 'not_relevant'))::int as not_relevant
       from leads where $1::interval is null or created_at >= now() - $1::interval group by link_id, source)
     select c.link_id, c.source, k.name, k.active, c.leads, c.customers, c.open, c.not_relevant from counted c left join marketing_links k on k.id = c.link_id
     union all
     select k.id, k.source, k.name, k.active, 0, 0, 0, 0 from marketing_links k where k.active and not exists (select from counted c where c.link_id = k.id)
     order by 3, 1`, [PERIODS[period]]);
  const sources = new Map<string, SourceResult>();
  for (const { source, ...link } of rows) {
    const group = sources.get(source) ?? { ...ZERO, source, links: [] };
    sources.set(source, { ...group, ...add(group, link), links: [...group.links, link] });
  }
  const list = [...sources.values()].map((s) => ({ ...s, links: s.links.sort(best) })).sort(best);
  return { total: list.reduce<Counts>(add, ZERO), sources: list };
}
