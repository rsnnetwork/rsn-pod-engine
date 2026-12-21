import { Link } from 'react-router-dom';
import PublicLayout from './PublicLayout';
import PublicStory, { STORY_LINK, StartConversation, StoryRow } from './PublicStory';

export default function HowItWorksPage() {
  return (
    <PublicLayout title="How it works">
      {() => (
        <PublicStory
          tag="How it works"
          heading="It starts with a question."
          lead="Who would you like to meet? If you’re unsure, tell us what you’re trying to do. We can work from there."
          actions={<><StartConversation /><Link to="/events" className={STORY_LINK}>Explore events</Link></>}
        >
          <StoryRow title="01 / Tell us why">“I want to meet someone in Poland” is a start. “I’m hiring my first salesperson in Poland” gives us a reason to look for someone who has made that hire before.</StoryRow>
          <StoryRow title="02 / Check the fit">You might want a founder who has just hired locally. They might want to compare how you pay commission. We’ll explain why the conversation could matter to each of you.</StoryRow>
          <StoryRow title="03 / You both decide">You choose whether to meet and what to share. If the timing is wrong, you can pass and keep looking. You decide when you’ve found what you came for.</StoryRow>
        </PublicStory>
      )}
    </PublicLayout>
  );
}
