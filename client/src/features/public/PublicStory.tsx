// The shape How it works, Events and About share (Stefan's preview): a tag, a heading, a line, the ways on, then rows.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

export const STORY_CTA = 'inline-flex min-h-[44px] items-center justify-center rounded-md bg-rsn-red px-5 text-[15px] font-semibold text-white hover:bg-rsn-red-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#101010]';
export const STORY_LINK = 'inline-flex min-h-[44px] items-center text-[16px] underline underline-offset-4 hover:text-rsn-red';

interface Props {
  tag: string;
  heading: ReactNode;
  lead: string;
  actions: ReactNode;
  children: ReactNode;
}

export default function PublicStory({ tag, heading, lead, actions, children }: Props) {
  return (
    <div className="mx-auto w-full max-w-[1130px] px-5 py-12 md:px-8 md:py-[clamp(54px,7vw,100px)]">
      <img src="/rsn-sheep.png" alt="" width={64} height={49} className="float-right ml-3 h-auto w-16 md:mr-[3vw] md:w-[clamp(100px,14vw,170px)]" />
      <p className="text-[12px] font-bold uppercase tracking-[.12em] text-rsn-red-hover">{tag}</p>
      <h1 className="mb-7 mt-6 max-w-[19ch] text-balance text-[min(9.2vw,48px)] font-bold uppercase leading-[.99] tracking-[-.035em] max-md:clear-both md:text-[clamp(44px,6vw,82px)]">{heading}</h1>
      <p className="max-w-[660px] text-[clamp(17px,1.6vw,22px)] leading-[1.45] text-[#505050]">{lead}</p>
      <div className="mb-11 mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">{actions}</div>
      {children}
    </div>
  );
}

export function StoryRow({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('clear-both grid gap-2.5 border-t border-[#ddd] py-7 md:grid-cols-[35%_1fr] md:gap-5', className)}>
      <h2 className="text-[21px] font-bold tracking-[-.02em] md:text-[23px]">{title}</h2>
      <div className="text-[17px] leading-[1.45] text-[#505050] md:text-[18px]">{children}</div>
    </section>
  );
}

export const StartConversation = () => <Link to="/" className={STORY_CTA}>Start a conversation</Link>;
