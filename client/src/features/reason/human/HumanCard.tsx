// client/src/features/reason/human/HumanCard.tsx
// The one person card used everywhere (Stefan's v4: "Human cards are the
// universal person object"). It sizes itself to the room it is given, not to
// the window (a container query on the card): For You is one list up to
// 1279px and two to a row beside the rail from 1280px. Under 16rem (narrower
// than any place For You gives it today) the photo sits above the name, so the
// name has the card's whole width; from 16rem the phone layout, a 70px photo
// beside the name with the reason under both; from 34rem a 90px photo with
// everything beside it. The buttons sit at the foot, three to a row from 24rem,
// two from 15rem, and one under the other below that, so none clips.
import { useId, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { primaryActionFor, type RelationshipState } from '@rsn/shared';
import Avatar from '@/components/ui/Avatar';
import ProfileBadge from '@/components/ui/ProfileBadge';
import WithdrawRequestButton from '@/features/messages/WithdrawRequestButton';
import { cn } from '@/lib/utils';
import { personName, visibleText } from '../person';
import { BUSY } from './busy';
import { CARD_MOVE_LABEL, cardMovesFor, type CardMove } from './card-moves';
import { PRIMARY_LABEL } from './labels';
import type { KnownSource } from './profile-text';
import { writeToPath } from '@/features/messages/compose-intent';

export interface HumanCardPerson {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: string | null;
  company: string | null;
  tags: string[];
  reason: string;
  theyCanBring: string | null;
  youAreLookingFor: string | null;
  state: RelationshipState;
  saved: boolean;
  /** The badge an admin gave them (21 Nov 2026, display only), beside the name. Optional: a list that does not send it shows none. */
  profileBadge?: string | null;
}

interface Props {
  person: HumanCardPerson;
  /** Where the card is drawn. The profile shows it as "You found them through ...", and only knows these places. */
  source: KnownSource;
  onMeet: (p: HumanCardPerson) => void;
  onToggleSave: (p: HumanCardPerson) => void;
  /** Already met and Not for me (Shradha, 11 Dec 2026). Only For You hands this in; without it the card keeps its three buttons. */
  onCardMove?: (p: HumanCardPerson, move: CardMove) => void;
  busy?: boolean;
}

export default function HumanCard({ person, source, onMeet, onToggleSave, onCardMove, busy }: Props) {
  const navigate = useNavigate();
  const headingId = useId();
  const profileUrl = `/people/${person.userId}?from=${encodeURIComponent(source)}`;
  const action = primaryActionFor(person.state);
  const inert = action === 'requested' || action === 'declined';
  const moves = onCardMove ? cardMovesFor(person.state) : [];
  // While a request is on its way the buttons say so (aria-disabled), show the busy look and ignore presses. They
  // are not `disabled`: a disabled button drops the keyboard focus that is on it, and a Save made from the keyboard
  // would leave the member on nothing. The same goes for Request sent and Request declined: the Meet sheet gives
  // focus back to the button that opened it, and by then that button has become one of them. The busy look is shared
  // with the profile's bar (busy.ts).
  const press = (fn: () => void) => () => { if (!busy) fn(); };

  // Any of these can arrive empty or as spaces. A field with nothing to read is left out, not drawn blank,
  // and a blank name is worded here, so no page has to remember to.
  const name = personName(person.displayName);
  const role = visibleText(person.role);
  const company = visibleText(person.company);
  const reason = visibleText(person.reason);
  const bring = visibleText(person.theyCanBring);
  const looking = visibleText(person.youAreLookingFor);
  const tags = person.tags.map(visibleText).filter((t): t is string => t !== null).slice(0, 3);

  const onPrimary = () => {
    if (action === 'meet') onMeet(person);
    else if (action === 'continue') navigate(writeToPath(person.userId));
    else if (action === 'respond') navigate(profileUrl);
  };
  const openProfile = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    navigate(profileUrl);
  };

  return (
    <article
      data-person-id={person.userId}
      aria-labelledby={headingId}
      aria-busy={busy || undefined}
      onClick={openProfile}
      className="flex cursor-pointer flex-col overflow-hidden rounded-[15px] border border-reason-line bg-white p-[11px] transition [container-type:inline-size] hover:shadow-[0_10px_28px_rgba(16,18,24,.06)] min-[721px]:p-3"
    >
      <div className="grid grid-cols-1 items-start gap-2.5 [@container(min-width:16rem)]:grid-cols-[70px_minmax(0,1fr)] [@container(min-width:34rem)]:grid-cols-[90px_minmax(0,1fr)] [@container(min-width:34rem)]:gap-3.5">
        <Link to={profileUrl} aria-hidden="true" tabIndex={-1} className="block">
          {/* The photo is a tap target only: the name link and View profile go to the same page, so a keyboard
              and a screen reader do not meet a third link. Avatar shows the initials when there is no photo and
              when the photo fails to load, including one that fails at once. */}
          <Avatar
            src={person.avatarUrl}
            name={name}
            size="xl"
            className="h-14 w-14 rounded-xl [@container(min-width:16rem)]:h-[70px] [@container(min-width:16rem)]:w-[70px] [@container(min-width:34rem)]:h-[88px] [@container(min-width:34rem)]:w-[90px]"
          />
        </Link>

        <div className="min-w-0">
          <h3 id={headingId} className="text-[16px] font-bold leading-tight [overflow-wrap:anywhere] min-[721px]:text-[17px]">
            <Link to={profileUrl} className="hover:underline">{name}</Link>
            <ProfileBadge badge={person.profileBadge} className="ml-1.5" />
          </h3>
          {role && <p className="mt-0.5 text-[12px] text-[#677080] [overflow-wrap:anywhere] min-[721px]:text-[13px]">{role}</p>}
          {company && <p className="mt-1.5 text-[12px] font-bold [overflow-wrap:anywhere] min-[721px]:text-[13px]">{company}</p>}
          {tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.map((t, i) => (
                <span key={`${i}-${t}`} className="max-w-full rounded-full bg-[#f3f4f6] px-2 py-1 text-[10px] text-[#68707e] [overflow-wrap:anywhere]">{t}</span>
              ))}
            </div>
          )}
        </div>

        {(reason || bring || looking) && (
          <div className="min-w-0 border-t border-[#f0f1f3] pt-2.5 [@container(min-width:16rem)]:col-span-2 [@container(min-width:34rem)]:col-span-1 [@container(min-width:34rem)]:col-start-2 [@container(min-width:34rem)]:border-0 [@container(min-width:34rem)]:pt-0">
            {reason && (
              <>
                <strong className="block text-[12px]">Why you should meet</strong>
                <p className="mt-1 text-[12px] leading-snug text-[#626a78] [overflow-wrap:anywhere]">{reason}</p>
              </>
            )}
            {(bring || looking) && (
              <div className={cn('grid grid-cols-1 gap-2.5 [@container(min-width:20rem)]:grid-cols-2', reason && 'mt-2.5')}>
                {bring && (
                  <div className="min-w-0 text-[11px] text-[#697180] [overflow-wrap:anywhere]"><b className="block text-[#282c34]">They can bring</b>{bring}</div>
                )}
                {looking && (
                  <div className="min-w-0 text-[11px] text-[#697180] [overflow-wrap:anywhere]"><b className="block text-[#282c34]">You are looking for</b>{looking}</div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* At the foot of the card, so two cards side by side have their buttons on one line. From 34rem they sit
          under the text, beside the photo, as the reason does. */}
      <div className="mt-auto grid grid-cols-1 gap-2 pt-2.5 [@container(min-width:15rem)]:grid-cols-2 [@container(min-width:24rem)]:grid-cols-3 [@container(min-width:34rem)]:pl-[104px] [@container(min-width:34rem)]:pt-3.5">
        {/* A link: it goes somewhere. The name says whose profile, for anyone who hears the links one by one. */}
        <Link
          to={profileUrl}
          aria-label={`View profile of ${name}`}
          className="flex min-h-[44px] items-center justify-center rounded-[11px] bg-[#f5f6f7] px-3 text-center text-[13px] font-bold text-[#2d3440] hover:bg-[#eceef1]"
        >
          View profile
        </Link>
        <button
          type="button"
          onClick={press(onPrimary)}
          aria-disabled={busy || inert || undefined}
          className={cn('min-h-[44px] rounded-[11px] px-3 text-[13px] font-bold transition',
            inert ? 'bg-[#f5f6f7] text-[#646a77] cursor-default' : 'bg-reason-red text-white shadow-[0_7px_18px_rgba(222,50,46,.18)] enabled:hover:bg-reason-red-hover',
            busy && !inert && BUSY)}
        >
          {PRIMARY_LABEL[action]}
        </button>
        {/* The label carries the state ("Save" / "Saved"), so there is no aria-pressed: a screen reader would say it twice. */}
        <button
          type="button"
          onClick={press(() => onToggleSave(person))}
          aria-disabled={busy || undefined}
          className={cn('min-h-[44px] rounded-[11px] bg-[#f5f6f7] px-3 text-[13px] font-bold text-[#2d3440] [@container(min-width:15rem)]:col-span-2 [@container(min-width:24rem)]:col-span-1', busy && BUSY)}
        >
          {person.saved ? 'Saved' : 'Save'}
        </button>
        {/* 10 Nov 2026: a request the member sent can be taken back, here, on its own row under the three. */}
        {action === 'requested' && <WithdrawRequestButton userId={person.userId} className="col-span-full" />}
        {/* 11 Dec 2026 (Shradha, from the last event): the two quieter answers, on their own row under the three, in
            outline so Meet stays the one red button. Each takes the person off For You; the profile undoes it. */}
        {moves.length > 0 && (
          <div className="col-span-full grid grid-cols-2 gap-2">
            {moves.map((move) => (
              <button
                key={move}
                type="button"
                onClick={press(() => onCardMove!(person, move))}
                aria-disabled={busy || undefined}
                aria-label={`${CARD_MOVE_LABEL[move]}: ${name}`}
                className={cn('min-h-[44px] rounded-[11px] border border-reason-line bg-white px-3 text-[13px] font-bold text-[#555d69] hover:bg-[#f5f6f7]', busy && BUSY)}
              >
                {CARD_MOVE_LABEL[move]}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
