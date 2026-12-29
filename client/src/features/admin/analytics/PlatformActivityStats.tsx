// The last set of the Platform stats (Shradha, 28 Dec 2026): who went quiet or left, returning attendees, messages,
// pods, invites and unsubscribes.
import { Link } from 'react-router-dom';
import type { PlatformActivity, PlatformStatsMember } from '@rsn/shared';
import Card from '@/components/ui/Card';
import { leftLine, rate, statsDay } from './platform-stats';
import { Row, Section } from './stats-parts';

const NAME_LINK = 'inline-flex min-h-11 items-center underline-offset-2 hover:underline';
const SHOWN_FIRST = 10;

function Names({ items, total, empty, testId }: { items: Array<{ key: string; to: string; name: string; sub: string; said?: string | null }>; total: number; empty: string; testId: string }) {
  if (items.length === 0) return <p className="px-4 py-6 text-sm text-gray-600">{empty}</p>;
  const row = (i: (typeof items)[number]) => <Row key={i.key} name={<Link to={i.to} className={NAME_LINK}>{i.name}</Link>} sub={i.sub} said={i.said} figures={[]} />;
  const rest = items.slice(SHOWN_FIRST);
  return (
    <div data-testid={testId}>
      <ul>{items.slice(0, SHOWN_FIRST).map(row)}</ul>
      {rest.length > 0 && (
        <details className="border-t border-gray-100">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium text-gray-900">Show {rest.length} more</summary>
          <ul>{rest.map(row)}</ul>
          {total > items.length && <p className="px-4 py-3 text-[13px] text-gray-600">The latest {items.length} of {total} are listed.</p>}
        </details>
      )}
    </div>
  );
}
const person = (p: PlatformStatsMember, sub: string) => ({ key: p.id, to: `/admin/users/${p.id}`, name: p.name, sub });

export default function PlatformActivityStats({ d }: { d: PlatformActivity }) {
  return (
    <>
      <Section title="Event attendees" note="Returning means they had been to an event before.">
        <Card className="!p-0"><ul data-testid="stats-attendees">
          <Row name="First time" figures={[['People', d.attendees.firstTime]]} />
          <Row name="Returning" figures={[['People', d.attendees.returning]]} />
        </ul></Card>
      </Section>
      <Section title="Messages" note="Between members. Answered means the other person has written back.">
        <Card className="!p-0"><ul data-testid="stats-messages">
          <Row name="Messages sent" figures={[['Messages', d.messages.sent]]} />
          <Row name="New conversations" figures={[['Started', d.messages.started], ['Answered', `${d.messages.answered}${rate(d.messages.answered, d.messages.started)}`]]} />
        </ul></Card>
      </Section>
      <Section title="Pods, circles and invites" note="Made or sent in this period.">
        <Card className="!p-0"><ul data-testid="stats-made">
          <Row name="New pods" figures={[['Pods', d.made.pods]]} />
          <Row name="New circles" figures={[['Circles', d.made.circles]]} />
          <Row name="Invites" figures={[['Sent', d.invites.sent], ['Joined', `${d.invites.joined}${rate(d.invites.joined, d.invites.sent)}`]]} />
        </ul></Card>
      </Section>
      <Section title="Unsubscribed from emails" note="From the link in the email. Counted from 29 Dec 2026.">
        <Card className="!p-0"><ul data-testid="stats-unsubscribes">
          <Row name="Your week on REASON" figures={[['People', d.unsubscribes.weekly]]} />
          <Row name="People worth meeting" figures={[['People', d.unsubscribes.suggestions]]} />
        </ul></Card>
      </Section>
      <Section title={`Members who left or were removed: ${d.left.count}`} note="In this period. Records start on 23 Sep 2026.">
        <Card className="!p-0">
          <Names testId="stats-left" total={d.left.count} empty="Nobody in this period." items={d.left.people.map((p) => ({ ...person(p, leftLine(p)), said: p.reason }))} />
        </Card>
      </Section>
      <Section title={`Not active for 30 days: ${d.inactive.count}`} note="As of today, whichever period is chosen above.">
        <Card className="!p-0">
          <Names testId="stats-inactive" total={d.inactive.count} empty="Everyone has been here in the last 30 days."
            items={d.inactive.people.map((p) => person(p, p.lastActiveAt ? `Last here ${statsDay(p.lastActiveAt)}` : 'Has not been here yet'))} />
        </Card>
      </Section>
      <Section title={`Pods quiet for 14 days: ${d.quietPods.length}`} note="As of today: nobody joined, wrote or posted, and no event was set up or held.">
        <Card className="!p-0">
          <Names testId="stats-quiet-pods" total={d.quietPods.length} empty="Every pod has had something happen."
            items={d.quietPods.map((p) => ({ key: p.id, to: `/pods/${p.id}`, name: p.name, sub: `Last activity ${statsDay(p.lastActivityAt)}` }))} />
        </Card>
      </Section>
    </>
  );
}
