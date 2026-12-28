// The platform's first stats (Shradha's review of 28 Dec 2026, part 2): new users, logins, active users, registrations
// and attendance per event, and email clicks, for 7 days, 30 days or all time. Phone first: the tables are lists there.
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { STATS_PERIODS, formatEventTime, type EmailKind, type PlatformStats, type SignupSource, type StatsPeriod } from '@rsn/shared';
import Card from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { E } from '@/realtime/entities';
import { cn } from '@/lib/utils';
import api from '@/lib/api';
import { changeLine, rate, sinceLine } from './platform-stats';

const PERIOD_LABEL: Record<StatsPeriod, string> = { '7': 'Last 7 days', '30': 'Last 30 days', all: 'All time' };
const KIND_LABEL: Record<EmailKind, string> = {
  'sign-in': 'Sign in links and codes', invite: 'Invites', event: 'Events', meeting: '1:1 meetings', messages: 'Messages',
  suggestion: 'Someone to meet', digest: 'Daily and weekly round ups', application: 'Asking to join', staff: 'To the team',
};

const SOURCE_LABEL: Record<SignupSource, string> = {
  luma: 'Luma', linkedin: 'LinkedIn', whatsapp: 'WhatsApp', email: 'Email', invite: 'Invited by a member', search: 'A search engine',
  website: 'rsn.network', other: 'Another site', direct: 'Opened the address themselves',
};

function Figure({ label, value, children }: { label: string; value: number; children?: ReactNode }) {
  return (
    <Card className="!p-4">
      <h3 className="text-[13px] font-medium text-gray-600">{label}</h3>
      <p className="mt-1 text-2xl font-bold tabular-nums text-gray-900">{value.toLocaleString('en-GB')}</p>
      {children && <div className="mt-1 text-[13px] text-gray-600">{children}</div>}
    </Card>
  );
}

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="text-base font-semibold text-gray-900">{title}</h3>
      <p className="mb-2 text-[13px] text-gray-600">{note}</p>
      {children}
    </section>
  );
}

/** Two numbers beside a name, on one line where there is room. */
function Row({ name, sub, figures }: { name: ReactNode; sub?: string; figures: Array<[string, string | number]> }) {
  return (
    <li className="flex flex-col gap-1 border-t border-gray-100 px-4 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div className="text-sm font-medium text-gray-900 [overflow-wrap:anywhere]">{name}</div>
        {sub && <div className="text-[13px] text-gray-600">{sub}</div>}
      </div>
      <dl className="flex shrink-0 gap-5">
        {figures.map(([label, value]) => (
          <div key={label} className="sm:w-20 sm:text-right">
            <dt className="text-[12px] text-gray-600">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums text-gray-900">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

function Stats({ d }: { d: PlatformStats }) {
  const a = d.active;
  return (
    <>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3">
        <Figure label="New users" value={d.newUsers.count}>{changeLine(d.newUsers, d.period)}</Figure>
        <Figure label="Logins" value={d.logins.count}>
          <p>{d.logins.people} {d.logins.people === 1 ? 'person' : 'people'}</p>
          <p>{sinceLine(d.logins.since)}</p>
        </Figure>
        <Figure label="Active users" value={a.people}>Did at least one of the four below</Figure>
      </div>
      <Section title="What active users did" note="People, not times. One person can be in more than one.">
        <Card className="!p-0"><ul>
          <Row name="Sent a message" figures={[['People', a.sentMessage]]} />
          <Row name="Joined a pod" figures={[['People', a.joinedPod]]} />
          <Row name="Registered for an event" figures={[['People', a.registeredForEvent]]} />
          <Row name="Had a 1:1 meeting" sub="Both people joined the call" figures={[['People', a.hadMeeting]]} />
        </ul></Card>
      </Section>
      {d.meetings && (
        <Section title="1:1 meetings" note="Took place means both people joined, calls started on the spot included.">
          <Card className="!p-0"><ul data-testid="stats-meetings">
            <Row name="Booked" sub={d.meetings.cancelled ? `${d.meetings.cancelled} of them cancelled` : undefined} figures={[['Meetings', d.meetings.booked]]} />
            <Row name="Took place" figures={[['Meetings', d.meetings.held]]} />
            <Row name="Members who had at least one" figures={[['People', d.meetings.members]]} />
          </ul></Card>
        </Section>
      )}
      {d.signup && (
        <Section title="Sign up steps" note="Of the people who joined in this period, how far each has got.">
          <Card className="!p-0"><ul data-testid="stats-signup">
            <Row name="Made an account" figures={[['People', d.signup.joined]]} />
            <Row name="Started their profile" figures={[['People', `${d.signup.started}${rate(d.signup.started, d.signup.joined)}`]]} />
            <Row name="Finished their profile" figures={[['People', `${d.signup.finished}${rate(d.signup.finished, d.signup.joined)}`]]} />
            <Row name="Then did one thing" sub="A message, a pod, an event or a meeting" figures={[['People', `${d.signup.didSomething}${rate(d.signup.didSomething, d.signup.joined)}`]]} />
          </ul></Card>
        </Section>
      )}
      {d.sources && (
        <Section title="Where new users came from" note="Member invites are counted from the start. The rest is counted from 29 Dec 2026.">
          <Card className="!p-0">
            {d.sources.length === 0 ? <p className="px-4 py-6 text-sm text-gray-600">Nobody joined in this period.</p> : (
              <ul data-testid="stats-sources">
                {d.sources.map((s) => (
                  <Row key={s.source ?? 'unknown'} name={s.source ? SOURCE_LABEL[s.source] : 'Not known'} figures={[['People', `${s.count}${rate(s.count, d.signup.joined)}`]]} />
                ))}
              </ul>
            )}
          </Card>
        </Section>
      )}
      <Section title="Events" note="Attended means they came into the live event. The host is not counted.">
        <Card className="!p-0">
          {d.events.length === 0 ? <p className="px-4 py-6 text-sm text-gray-600">No events in this period.</p> : (
            <ul data-testid="stats-events">
              {d.events.map((e) => (
                <Row
                  key={e.id}
                  name={<Link to={`/sessions/${e.id}`} className="-my-3 inline-block py-3 hover:text-rsn-red hover:underline">{e.title}</Link>}
                  sub={formatEventTime(e.scheduledAt, e.timezone)}
                  figures={[['Registered', e.registered], ['Attended', e.upcoming ? 'Not yet' : `${e.attended}${rate(e.attended, e.registered)}`]]}
                />
              ))}
            </ul>
          )}
        </Card>
      </Section>
      <Section title="Emails" note={`Clicked counts an email once, however often its link is opened. ${sinceLine(d.emails.since)}`}>
        <Card className="!p-0">
          {d.emails.kinds.length === 0 ? <p className="px-4 py-6 text-sm text-gray-600">No emails sent in this period yet.</p> : (
            <ul data-testid="stats-emails">
              {d.emails.kinds.map((k) => (
                <Row key={k.kind} name={KIND_LABEL[k.kind]} figures={[['Sent', k.sent], ['Clicked', `${k.clicked}${rate(k.clicked, k.sent)}`]]} />
              ))}
            </ul>
          )}
        </Card>
      </Section>
    </>
  );
}

export default function PlatformStatsPanel() {
  const [period, setPeriod] = useState<StatsPeriod>('30');
  const { data, isPending, isError, isPlaceholderData, refetch } = useQuery({
    queryKey: ['admin-analytics-platform', period],
    queryFn: async () => (await api.get<{ data: PlatformStats }>('/admin/analytics/platform', { params: { period } })).data.data,
    placeholderData: keepPreviousData,
    meta: { entities: [E.adminAnalytics, E.adminUsers, E.adminSessions] },
  });
  return (
    <div data-testid="platform-stats">
      <div role="group" aria-label="Period" className="mb-4 flex flex-wrap gap-2">
        {STATS_PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={p === period}
            onClick={() => setPeriod(p)}
            className={cn('min-h-[44px] rounded-full border px-4 text-sm font-medium', p === period ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-gray-500')}
          >
            {PERIOD_LABEL[p]}
          </button>
        ))}
      </div>
      {isPending && <div className="flex justify-center py-12"><Spinner /></div>}
      {isError && !data && (
        <Card className="text-center">
          <p className="text-sm text-gray-700">We could not load the stats just now.</p>
          <Button className="mt-3" onClick={() => void refetch()}>Try again</Button>
        </Card>
      )}
      {data && <div aria-busy={isPlaceholderData} className={cn(isPlaceholderData && 'opacity-60')}><Stats d={data} /></div>}
    </div>
  );
}
