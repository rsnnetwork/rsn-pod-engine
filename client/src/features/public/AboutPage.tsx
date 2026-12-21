import { Link } from 'react-router-dom';
import PublicLayout from './PublicLayout';
import PublicStory, { STORY_LINK, StartConversation, StoryRow } from './PublicStory';

export default function AboutPage() {
  return (
    <PublicLayout title="About RSN">
      {() => (
        <PublicStory
          tag="About RSN"
          heading="Why these two people?"
          lead="RSN started as Raw Speed Networking. I wanted to find out what would happen if we gave two strangers eight minutes together and took away their usual opening lines."
          actions={<><StartConversation /><Link to="/how-it-works" className={STORY_LINK}>How it works</Link></>}
        >
          <StoryRow title="The experiment">I’d spent years building companies and meeting people. I could walk away from a room with a stack of names and still have no idea who I ought to speak to again.</StoryRow>
          <StoryRow title="The question that stuck">Once we started running events, I kept wondering about the people who never got paired. What if the person you most needed to meet was in another room, another country, or only joined us three months later?</StoryRow>
          <StoryRow title="What we’re building">
            <p>That’s why we’re building REASON. You can tell us what matters to you today. With your permission, we can keep looking until there’s a reason for both of you to meet.</p>
            <p className="mt-6"><strong className="text-[#101010]">Stefan Avivson</strong><br />Founder, RSN</p>
          </StoryRow>
        </PublicStory>
      )}
    </PublicLayout>
  );
}
