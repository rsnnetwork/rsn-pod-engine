// An admin's choice to repeat an event every month on the date's own weekday (Shradha, 22 Dec 2026), and to tell every
// member about each month's dates. The server makes the later dates and sends the one notification.
import { monthlyRuleLabel, monthlyRuleOf, type EventVisibility } from '@rsn/shared';

export interface RepeatChoice { on: boolean; tellEveryone: boolean }
export type RepeatBody = { every: 'month'; tellEveryone: boolean };

const isPublic = (v: EventVisibility) => v === 'public' || v === 'public_with_approval';

/** What the create body carries; nothing when the event does not repeat. */
export function repeatBody(choice: RepeatChoice, visibility: EventVisibility): { repeat?: RepeatBody } {
  return choice.on ? { repeat: { every: 'month', tellEveryone: choice.tellEveryone && isPublic(visibility) } } : {};
}

const ROW = 'flex min-h-[44px] cursor-pointer items-start gap-3 py-2';
const BOX = 'mt-0.5 h-5 w-5 shrink-0 accent-rsn-red';

interface Props {
  /** The form's date and time on the event's clock ("2027-01-07T13:00"). */
  startsAt: string;
  visibility: EventVisibility;
  value: RepeatChoice;
  onChange: (next: RepeatChoice) => void;
}

export default function EventRepeatField({ startsAt, visibility, value, onChange }: Props) {
  const rule = monthlyRuleOf(startsAt);
  const open = isPublic(visibility);
  return (
    <fieldset data-testid="event-repeat-field">
      <legend className="mb-1 block text-sm font-medium text-gray-700">Repeat</legend>
      <label className={ROW}>
        <input type="checkbox" className={BOX} checked={value.on} onChange={(e) => onChange({ ...value, on: e.target.checked })} />
        <span className="min-w-0 text-sm text-gray-900">
          <span className="font-semibold">{rule ? `Every month on the ${monthlyRuleLabel(rule)}` : 'Every month'}</span>
          <span className="block text-xs text-gray-500">At the same time each month. The next dates are added for you, about two months ahead.</span>
        </span>
      </label>
      {value.on && (
        <label className={ROW}>
          <input type="checkbox" className={BOX} disabled={!open} checked={open && value.tellEveryone} onChange={(e) => onChange({ ...value, tellEveryone: e.target.checked })} />
          <span className="min-w-0 text-sm text-gray-900">
            <span className="font-semibold">Tell every member</span>
            <span className="block text-xs text-gray-500">
              {open
                ? 'A notification two weeks before each date and again one week before. Events on the same day share one.'
                : 'Choose Public or Public with approval above to use this.'}
            </span>
          </span>
        </label>
      )}
    </fieldset>
  );
}
