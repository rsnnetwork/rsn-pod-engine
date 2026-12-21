// Who changed what about a person, newest first. Staff only.
import type { PersonHistoryEntry } from '@rsn/shared';
import { Section } from './parts';
import { blankOr, historyTitle } from './people-text';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function PersonHistory({ entries }: { entries: PersonHistoryEntry[] }) {
  return (
    <Section title="History" line="Every change, who made it and where it came from. Nothing here can be edited." testId="person-history">
      {entries.length === 0 ? <p className="text-sm text-gray-500">No changes yet.</p> : (
        <ol className="space-y-3">
          {entries.map((e) => (
            <li key={e.id} className="border-l-2 border-gray-200 pl-3 text-sm">
              <p className="font-medium text-[#1a1a2e]">{historyTitle(e)}</p>
              {e.field && (
                <p className="mt-0.5 text-gray-600 [overflow-wrap:anywhere]">
                  <span className="text-gray-500 line-through">{blankOr(e.previousValue)}</span> <span aria-hidden="true">→</span><span className="sr-only">became</span> {blankOr(e.newValue)}
                </p>
              )}
              {e.source && <p className="mt-0.5 text-gray-500 [overflow-wrap:anywhere]">Source: {e.source}</p>}
              {e.reason && <p className="mt-0.5 text-gray-500 [overflow-wrap:anywhere]">Reason: {e.reason}</p>}
              <p className="mt-0.5 text-xs text-gray-500">{e.actorName ?? 'Someone no longer here'}{e.actorKind === 'member' ? ' (the member)' : ''}, {when(e.createdAt)}</p>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
