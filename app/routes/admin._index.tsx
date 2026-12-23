import { data, useLoaderData } from 'react-router';
import type { Route } from './+types/admin._index';
import { requireAdmin } from '~/lib/admin-guard.server';
import { db } from '~/lib/db.server';
import { getAdminHomeKpis, listRecentActivity } from '~/lib/admin-queries.server';
import { PageHead } from '~/components/PageHead';
import { KpiCard } from '~/components/KpiCard';
import { QuickLinks } from '~/components/QuickLinks';
import { RecentActivity, type ActivityEntry } from '~/components/RecentActivity';
import { greetingFor, formatActivityTime } from '~/lib/format';

export const meta: Route.MetaFunction = () => [{ title: 'Admin Home — Equus' }];

/**
 * Derive a display first name from an email. Strips the domain, takes the
 * local-part before any `.` or `+` separator, and uppercases.
 * e.g. `admin@example.com` -> `ADMIN`, `kortney.bayer@equus.example` ->
 * `KORTNEY`. Falls back to "ADMIN" if nothing is left.
 */
function deriveFirstName(email: string): string {
  const local = email.split('@')[0] ?? '';
  const token = local.split(/[.+_-]/)[0] ?? '';
  const cleaned = token.trim();
  return (cleaned.length > 0 ? cleaned : 'ADMIN').toUpperCase();
}

export async function loader({ request }: Route.LoaderArgs) {
  const { auth, headers } = await requireAdmin(request);
  const [kpis, activity] = await Promise.all([getAdminHomeKpis(db), listRecentActivity(db, 5)]);
  const firstName = deriveFirstName(auth.email);
  // Evaluated server-side in the program's timezone and passed down, so SSR and
  // hydration can never disagree about the time of day.
  const greeting = greetingFor();
  return data({ kpis, activity, firstName, greeting }, { headers });
}

function activityLabel(type: string, phase: string | null): string {
  if (type === 'competency') return `completed Competency phase ${phase ?? ''}`.trim();
  if (type === 'personal-goals') return 'submitted Personal Goals';
  if (type === 'midpoint-reflection') return 'submitted Midpoint Reflection';
  if (type === 'participant-feedback') return 'submitted Participant Feedback';
  if (type === 'exit-employer-survey') return 'Exit Employer Survey submitted';
  return `submitted ${type}`;
}

// Quick Links — verbatim from admin.html (Assessments → Interns → Employers).
const QUICK_LINKS = [
  { to: '/admin/assessments', label: 'Assessments' },
  { to: '/admin/interns', label: 'Interns' },
  { to: '/admin/settings/employers', label: 'Employers' },
] as const;

export default function AdminHome() {
  const { kpis, activity, firstName, greeting } = useLoaderData<typeof loader>();
  const pad2 = (n: number) => String(n).padStart(2, '0');

  const entries: ActivityEntry[] =
    activity.length === 0
      ? []
      : activity.map((a) => ({
          actor: a.internCode,
          body: (
            <>
              {activityLabel(a.type, a.phase)} &mdash; {a.cohortName}
            </>
          ),
          time: formatActivityTime(a.submittedAt),
        }));

  return (
    <>
      <PageHead
        breadcrumb="ADMIN / HOME / 2026"
        title={
          <>
            {greeting.toUpperCase()},
            <br />
            {firstName}.
          </>
        }
        sub="Program overview for the 2026 cohort cycle. Data reflects the current demo dataset."
      />

      {/* KPI grid — 3 cards: Active Cohorts (default navy rail), Active
          Interns (cyan), 90-Day Outcomes (success). Mirrors admin.html. */}
      <section>
        <div className="container">
          <div className="kpi-grid">
            <KpiCard
              label="Active Cohorts"
              value={pad2(kpis.activeCohorts)}
              delta="ALL 2026 CYCLE"
            />
            <KpiCard
              label="Active Interns"
              value={pad2(kpis.activeInterns)}
              delta={kpis.activeCohorts > 0 ? `ACROSS ${kpis.activeCohorts} COHORTS` : 'NO COHORTS'}
              variant="cyan"
            />
            <KpiCard
              label="90-Day Outcomes"
              value={pad2(kpis.outcomes90Day)}
              delta={`OF ${kpis.activeInterns} CONFIRMED`}
              variant="success"
            />
          </div>
        </div>
      </section>

      {/* Quick Links — row of navy pill links with trailing arrow glyph. */}
      <section>
        <div className="container">
          <div className="detail-header">
            <h2 className="detail-header__title">Quick Links</h2>
            <span className="micro-label">JUMP TO SECTION</span>
          </div>
          <QuickLinks items={QUICK_LINKS} />
        </div>
      </section>

      {/* Recent Activity — last 5 submissions with mono timestamps. */}
      <section>
        <div className="container">
          <div className="detail-header">
            <h2 className="detail-header__title">Recent Activity</h2>
            <span className="micro-label">LAST 5 SUBMISSIONS</span>
          </div>
          {entries.length === 0 ? (
            <div className="activity-list">
              <div className="activity-row">
                <span style={{ color: 'var(--muted)' }}>No recent activity yet.</span>
              </div>
            </div>
          ) : (
            <RecentActivity entries={entries} />
          )}
        </div>
      </section>
    </>
  );
}
