import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { PROFILE_LINE_MAX, profileLineOf } from '@rsn/shared';
import { useForm } from 'react-hook-form';
import { useAuthStore } from '@/stores/authStore';
import LinkedinPhotoOffer, { useLinkedinPhoto } from '@/features/onboarding/LinkedinPhotoOffer';
import { useToastStore } from '@/stores/toastStore';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import Card from '@/components/ui/Card';
import Avatar from '@/components/ui/Avatar';
import { X, User, Briefcase, MapPin, Globe, Languages, Sparkles, Info, Target, Heart, HelpCircle, Users, MessageSquare, ArrowLeft } from 'lucide-react';
import api from '@/lib/api';
import OnboardingWelcomeModal from '@/features/onboarding/OnboardingWelcomeModal';
import { Skeleton } from '@/components/ui/Spinner';
import { useOnboardingV2State } from '@/features/onboarding/useOnboardingV2';
import { EDIT_ANSWERS_TO, answerLines } from '@/features/reason/profile/your-profile-text';
import { LINKEDIN_LINK_HELP } from '@/features/auth/linkedin-link';
import { linkedinBoxValue, linkedinSave } from './linkedin-box';
import { SOCIAL_FIELDS, socialSave, type SocialField } from './social-links-box';
import PencilButton from '@/components/picture/PencilButton';
import PictureEditor from '@/components/picture/PictureEditor';
import { useMemberPicture } from '@/components/picture/useMemberPicture';
import { LOCATION, locationProblem } from '@/features/onboarding/flow';
import { LOCATION_SUGGESTIONS } from '@/lib/location-suggestions';
import MeetRequestSection from './MeetRequestSection';
import OpenTimesSection from './OpenTimesSection';

interface ProfileForm {
  displayName: string;
  profileLine: string;
  firstName: string;
  lastName: string;
  bio: string;
  company: string;
  jobTitle: string;
  industry: string;
  location: string;
  linkedinUrl: string;
  websiteUrl: string;
  instagramUrl: string;
  xUrl: string;
  facebookUrl: string;
  timezone: string;
  phone: string;
  expertiseText: string;
  whatICareAbout: string;
  whyIWantToMeet: string;
}

// What the member can offer, would like to meet and is hoping to find come from their answers to the onboarding
// questions, and the next save of those answers writes over them (final review, 21 Oct 2026): a change made here was
// lost, and no search reads them. So the answers themselves are shown, as Your profile shows them (the short labels,
// their own words in quotes), never the wording the matcher keeps for them, with the way to change them.
const ANSWER_ROWS = [
  { label: 'What I can help with', icon: HelpCircle, step: 'q3' },
  { label: 'Who I want to meet', icon: Users, step: 'q1' },
  { label: 'My intent', icon: Target, step: 'q2' },
] as const;

function FromYourAnswers() {
  // The onboarding's own state (user:<you>), which a changed answer on any of your devices refreshes.
  const state = useOnboardingV2State();
  return (
    <section aria-labelledby="from-your-answers" className="rounded-xl border border-gray-200 bg-gray-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h3 id="from-your-answers" className="text-sm font-semibold text-gray-800">From your answers</h3>
        <Link to={EDIT_ANSWERS_TO} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-rsn-red hover:text-rsn-red-hover">Edit answers</Link>
      </div>
      <p className="text-xs text-gray-600">These come from your answers to the questions. Change them there.</p>
      {state.data ? (
        <dl className="mt-3 space-y-3">
          {ANSWER_ROWS.map(({ label, icon: Icon, step }) => {
            const lines = answerLines(step, state.data.answers);
            return (
              <div key={label}>
                <dt className="flex items-center gap-2 text-sm font-medium text-gray-600">
                  <Icon className="h-4 w-4 text-gray-400" aria-hidden /> {label}
                </dt>
                {(lines.length ? lines : ['Not answered yet.']).map((line, i) => (
                  <dd key={`${i}-${line}`} className="mt-1 text-sm leading-relaxed text-[#1a1a2e] [overflow-wrap:anywhere]">{line}</dd>
                ))}
              </div>
            );
          })}
        </dl>
      ) : state.isError ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-gray-700">We could not load your answers just now.</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void state.refetch()} className="min-h-[44px]">Try again</Button>
        </div>
      ) : (
        <div className="mt-3 space-y-3" aria-busy="true">
          <span className="sr-only" role="status">Loading your answers</span>
          {ANSWER_ROWS.map(({ label }) => <Skeleton key={label} className="h-[44px] rounded-lg" />)}
        </div>
      )}
    </section>
  );
}

function TagInput({ label, tags, setTags, placeholder, icon: Icon }: {
  label: string; tags: string[]; setTags: (t: string[]) => void; placeholder: string; icon?: any;
}) {
  const [input, setInput] = useState('');
  const add = () => {
    const t = input.trim().toLowerCase();
    if (t && !tags.includes(t)) setTags([...tags, t]);
    setInput('');
  };
  return (
    <div>
      <label className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
        {Icon && <Icon className="h-4 w-4 text-gray-400" />}
        {label}
      </label>
      <div className="flex gap-2 mb-2 flex-wrap min-h-[28px]">
        {tags.map(t => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-rsn-red-light text-rsn-red px-3 py-1 text-xs font-medium animate-scale-in">
            {t}
            <button type="button" onClick={() => setTags(tags.filter(x => x !== t))} className="hover:text-red-400 transition-colors"><X className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          value={input} onChange={e => setInput(e.target.value)}
          placeholder={placeholder}
          onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), add())}
        />
        <Button type="button" variant="secondary" size="sm" onClick={add}>Add</Button>
      </div>
    </div>
  );
}

export default function ProfilePage() {
  const { user, checkSession } = useAuthStore();
  const { addToast } = useToastStore();

  // 7 Sep 2026 (Ali: "where is the card on my profile?"): the same Google
  // photo tap as the onboarding card, from the profile page, with the
  // outcome read back from the URL on return.
  const [googlePhotoBusy, setGooglePhotoBusy] = useState(false);
  // 23 Sep 2026: the LinkedIn photo is a choice, never applied for them. Here
  // it is one tap from the profile for anyone who skipped it at sign-up.
  const { data: linkedinPhoto } = useLinkedinPhoto();
  const [linkedinOpen, setLinkedinOpen] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const photo = params.get('photo');
    if (!photo) return;
    params.delete('photo');
    const rest = params.toString();
    // The entry keeps its own state: the router counts the app's pages in it, and a profile's Back reads that count.
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
    if (photo === 'done') { void checkSession(); addToast('Photo added from your Google account.', 'success'); }
    else if (photo === 'none') addToast('That Google account has no photo.', 'info');
    else if (photo === 'cancelled') addToast('No problem, nothing changed.', 'info');
    else addToast('Could not fetch the Google photo.', 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function useGooglePhoto() {
    if (googlePhotoBusy) return;
    setGooglePhotoBusy(true);
    try {
      // The form lives at /profile/edit (21 Oct 2026), and the outcome is read here, so Google brings you back here.
      const res = await api.post('/auth/google/photo-state', { redirect: '/profile/edit' });
      window.location.href = res.data?.data?.url;
    } catch {
      setGooglePhotoBusy(false);
      addToast('Google sign-in is not available right now.', 'error');
    }
  }
  const [interests, setInterests] = useState<string[]>([]);
  const [reasons, setReasons] = useState<string[]>([]);
  const [languages, setLanguages] = useState<string[]>([]);
  // The pencil on the photo (30 Oct review, T3a): the same editor as on your profile, which keeps the picture you
  // chose and where you placed it. It replaced a camera that showed only on hover, so a phone never had it.
  const photo = useMemberPicture('avatar');

  // Your profile's "connect LinkedIn" card links to /profile/edit#linkedin: bring the field into view and put the
  // cursor in it (21 Oct 2026). The page area scrolls, not the window, so the field is scrolled into view itself.
  const { hash } = useLocation();
  const userId = user?.id;
  useEffect(() => {
    if (hash === '#linkedin' && userId) {
      const field = document.getElementById('linkedin');
      field?.scrollIntoView({ block: 'center' });
      field?.focus({ preventScroll: true });
    }
  }, [hash, userId]);

  const { register, handleSubmit, reset, setError, formState: { isSubmitting, isDirty, errors, dirtyFields } } = useForm<ProfileForm>();
  const [tagsChanged, setTagsChanged] = useState(false);

  useEffect(() => {
    if (user) {
      reset({
        displayName: user.displayName || '',
        // What shows under the name now: their own line, else their sign-up answer, else their job title.
        profileLine: profileLineOf(user) || '',
        firstName: user.firstName || '',
        lastName: user.lastName || '',
        bio: user.bio || '',
        company: user.company || '',
        jobTitle: user.jobTitle || '',
        industry: user.industry || '',
        location: user.location || '',
        linkedinUrl: linkedinBoxValue(user.linkedinUrl),
        websiteUrl: user.websiteUrl || '',
        instagramUrl: user.instagramUrl || '',
        xUrl: user.xUrl || '',
        facebookUrl: user.facebookUrl || '',
        timezone: user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || '',
        phone: (user as any).phone || '',
        expertiseText: (user as any).expertiseText || '',
        whatICareAbout: (user as any).whatICareAbout || '',
        whyIWantToMeet: (user as any).whyIWantToMeet || '',
      });
      setInterests(user.interests || []);
      setReasons(user.reasonsToConnect || []);
      setLanguages(user.languages || []);
      setTagsChanged(false);
    }
  }, [user]);

  const hasChanges = isDirty || tagsChanged;

  const handleSetInterests = (t: string[]) => { setInterests(t); setTagsChanged(true); };
  const handleSetReasons = (t: string[]) => { setReasons(t); setTagsChanged(true); };
  const handleSetLanguages = (t: string[]) => { setLanguages(t); setTagsChanged(true); };

  const onSubmit = async (data: ProfileForm) => {
    // LinkedIn is checked and sent only when the member changed the box (linkedin-box.ts): then the request form's
    // clean-up makes it https://www.linkedin.com/in/<name>, an emptied box sends '', and anything else is said under the
    // field. An address they did not touch never blocks a save and is never rewritten.
    const { profileLine, linkedinUrl: typedLinkedin, websiteUrl, instagramUrl, xUrl, facebookUrl, ...fields } = data;
    const linkedin = linkedinSave(typedLinkedin, !!dirtyFields.linkedinUrl);
    if (linkedin.kind === 'refuse') {
      setError('linkedinUrl', { message: LINKEDIN_LINK_HELP }, { shouldFocus: true });
      return;
    }
    // The four links under it (10 Nov 2026) follow the same rule: checked and sent only when the member changed the box,
    // a wrong one said under its own field, an emptied one clearing the link.
    const typedSocial: Record<SocialField, string> = { websiteUrl, instagramUrl, xUrl, facebookUrl };
    const socialBody: Partial<Record<SocialField, string | null>> = {};
    let firstRefused = true;
    for (const spec of SOCIAL_FIELDS) {
      const save = socialSave(spec, typedSocial[spec.field], !!dirtyFields[spec.field]);
      if (save.kind === 'send') socialBody[spec.field] = save.url;
      if (save.kind === 'refuse') {
        setError(spec.field, { message: save.message }, { shouldFocus: firstRefused });
        firstRefused = false;
      }
    }
    if (!firstRefused) return;
    try {
      await api.put('/users/me', {
        ...fields,
        ...(linkedin.kind === 'send' ? { linkedinUrl: linkedin.url } : {}),
        ...socialBody,
        // Sent only when they changed the box, so a save never freezes a line that follows their answers.
        ...(dirtyFields.profileLine ? { profileLine } : {}),
        interests,
        reasonsToConnect: reasons,
        languages,
        expertiseText: data.expertiseText || null,
        whatICareAbout: data.whatICareAbout || null,
        whyIWantToMeet: data.whyIWantToMeet || null,
      });
      await checkSession();
      addToast('Profile updated!', 'success');
    } catch {
      addToast('Failed to update profile', 'error');
    }
  };

  if (!user) return null;

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <OnboardingWelcomeModal />
      <div>
        <Link to="/profile" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700">
          <ArrowLeft className="h-4 w-4" /> Back to your profile
        </Link>
        <h1 className="text-2xl font-bold text-[#1a1a2e] animate-fade-in">Profile</h1>
      </div>

      <PictureEditor {...photo.editor} />

      {/* Profile Header Card */}
      <Card className="animate-fade-in-up">
        <div className="flex items-center gap-4 mb-2">
          {/* The photo keeps its round 64px at any width; the pencil on it is always shown (a phone has no hover). */}
          <div className="relative shrink-0">
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt={user.displayName || 'Avatar'} className="h-16 w-16 rounded-full object-cover" />
            ) : (
              <Avatar name={user.displayName || user.email} size="xl" />
            )}
            <PencilButton label="Edit photo" onClick={photo.edit} disabled={photo.busy} className="absolute -bottom-2 -right-3" />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="text-lg font-semibold text-[#1a1a2e]">{user.displayName || 'Set your name'}</p>
            <p className="text-sm text-gray-500">{user.email}</p>
            {user.jobTitle && user.company && (
              <p className="text-xs text-gray-400 mt-0.5">{user.jobTitle} at {user.company}</p>
            )}
            <div className="flex flex-wrap items-center gap-x-4">
              <button
                type="button"
                onClick={photo.edit}
                disabled={photo.busy}
                className="inline-flex min-h-[44px] items-center text-xs text-rsn-red hover:text-rsn-red-hover font-medium"
              >
                {photo.busy ? 'Saving...' : 'Change photo'}
              </button>
              <button
                type="button"
                onClick={useGooglePhoto}
                disabled={googlePhotoBusy}
                className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-[#1a1a2e] disabled:opacity-50"
                data-testid="use-google-photo"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" aria-hidden>
                  <path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4z" />
                  <path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22z" />
                  <path fill="#FBBC05" d="M6.4 14a6 6 0 0 1 0-3.9V7.5H3.1a10 10 0 0 0 0 9l3.3-2.5z" />
                  <path fill="#EA4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A10 10 0 0 0 3.1 7.5L6.4 10c.8-2.3 3-4 5.6-4z" />
                </svg>
                Use my Google photo
              </button>
              {linkedinPhoto && !linkedinOpen && (
                <button
                  type="button"
                  onClick={() => setLinkedinOpen(true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-[#1a1a2e]"
                  data-testid="use-linkedin-photo"
                >
                  Use my LinkedIn photo
                </button>
              )}
            </div>
            {linkedinOpen && (
              <div className="mt-3">
                <LinkedinPhotoOffer
                  onUsed={() => setLinkedinOpen(false)}
                  onDismiss={() => setLinkedinOpen(false)}
                />
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Edit Form */}
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        {/* Basic Info */}
        <Card className="animate-fade-in-up stagger-1">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800 mb-4">
            <User className="h-5 w-5 text-rsn-red" /> Basic Information
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="First Name" {...register('firstName')} placeholder="John" />
            <Input label="Last Name" {...register('lastName')} placeholder="Doe" />
          </div>
          <div className="mt-4">
            <Input label="Display Name" {...register('displayName')} placeholder="How others see you" />
          </div>
          <div className="mt-4">
            <label htmlFor="profile-line" className="block text-sm font-medium text-gray-600 mb-1.5">Line under your name</label>
            <textarea
              id="profile-line"
              {...register('profileLine', {
                validate: (v, all) => v === profileLineOf(user) || v.trim().length <= PROFILE_LINE_MAX
                  || `Keep it to ${PROFILE_LINE_MAX} characters or fewer. It is ${all.profileLine.trim().length} now.`,
              })}
              rows={2}
              placeholder="e.g. Helping people solve expensive problems"
              aria-invalid={errors.profileLine ? true : undefined}
              aria-describedby={errors.profileLine ? 'profile-line-error profile-line-help' : 'profile-line-help'}
              className={`w-full rounded-xl border bg-gray-50 px-4 py-2.5 text-base sm:text-sm leading-relaxed text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 resize-y ${errors.profileLine ? 'border-rsn-red' : 'border-gray-200'}`}
            />
            {errors.profileLine?.message && (
              <p id="profile-line-error" role="alert" className="mt-1 text-xs text-red-700">{errors.profileLine.message}</p>
            )}
            <p id="profile-line-help" className="text-xs text-gray-500 mt-1">
              The first thing members read about you. Changing it does not change your answers. Leave it empty to show how you described yourself when you signed up.
            </p>
          </div>
          <div className="mt-4">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
              Email
            </label>
            <div className="flex items-center gap-2">
              <input
                value={user.email}
                disabled
                className="w-full rounded-xl border border-gray-200 bg-gray-100 px-4 py-2.5 text-sm text-gray-500 cursor-not-allowed"
              />
            </div>
            <p className="flex items-center gap-1 text-xs text-gray-400 mt-1">
              <Info className="h-3 w-3" /> Email cannot be changed. It&apos;s tied to your account identity.
            </p>
          </div>
          <div className="mt-4">
            <Input
              label="Phone / WhatsApp"
              placeholder="+1 234 567 8900"
              {...register('phone')}
            />
            <p className="text-xs text-gray-400 mt-1">Optional — for WhatsApp group invites and direct communication</p>
          </div>
          <div className="mt-4">
            <label className="block text-sm font-medium text-gray-600 mb-1.5">About / Bio</label>
            <textarea
              {...register('bio')}
              rows={6}
              placeholder="Tell others who you are and what you do, so they can understand you before connecting..."
              className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm leading-relaxed text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 resize-y"
            />
          </div>
        </Card>

        {/* Professional Info */}
        <Card className="animate-fade-in-up stagger-2">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800 mb-4">
            <Briefcase className="h-5 w-5 text-rsn-red" /> Professional
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="Job Title" {...register('jobTitle')} placeholder="Product Manager" />
            <Input label="Company" {...register('company')} placeholder="Acme Corp" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <Input label="Industry" {...register('industry')} placeholder="Technology" />
            <div>
              <label htmlFor="linkedin" className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">LinkedIn</label>
              <div className="flex items-center rounded-xl border border-gray-200 bg-gray-50 overflow-hidden focus-within:ring-2 focus-within:ring-[#1a1a2e] transition-all duration-200">
                <span className="pl-4 pr-1 text-sm text-gray-400 whitespace-nowrap select-none">linkedin.com/in/</span>
                <input
                  id="linkedin"
                  {...register('linkedinUrl')}
                  placeholder="your-username"
                  aria-invalid={errors.linkedinUrl ? true : undefined}
                  aria-describedby={errors.linkedinUrl ? 'linkedin-error' : undefined}
                  className="min-w-0 flex-1 bg-transparent px-2 py-2.5 text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none"
                />
              </div>
              {errors.linkedinUrl?.message && (
                <p id="linkedin-error" role="alert" className="mt-1 text-xs text-red-700">{errors.linkedinUrl.message}</p>
              )}
            </div>
          </div>
          {/* Website, Instagram, X and Facebook (10 Nov 2026): shown under the name on your profile beside LinkedIn. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            {SOCIAL_FIELDS.map((spec) => (
              <Input
                key={spec.field}
                label={spec.label}
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={spec.placeholder}
                error={errors[spec.field]?.message}
                {...register(spec.field)}
              />
            ))}
          </div>
        </Card>

        {/* Location & Language */}
        <Card className="animate-fade-in-up stagger-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800 mb-4">
            <Globe className="h-5 w-5 text-rsn-red" /> Location & Language
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              {/* Required (30 Oct review, 1.2): a city and a country. Save is refused, with the words under the field,
                  while it is empty or only a country. */}
              <label htmlFor="location" className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
                <MapPin className="h-4 w-4 text-gray-400" /> Location <span className="text-rsn-red" aria-hidden>*</span>
              </label>
              <input
                id="location"
                {...register('location', { validate: (v) => locationProblem(v ?? '') ?? true })}
                placeholder={LOCATION.placeholder}
                list="location-options"
                aria-required="true"
                aria-invalid={errors.location ? true : undefined}
                aria-describedby={errors.location ? 'location-error' : undefined}
                className={`w-full scroll-mt-32 rounded-xl border bg-gray-50 px-4 py-2.5 text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 ${errors.location ? 'border-rsn-red' : 'border-gray-200'}`}
              />
              {errors.location?.message && (
                <p id="location-error" role="alert" className="mt-1 text-xs text-red-700">{errors.location.message}</p>
              )}
              <datalist id="location-options">
                {LOCATION_SUGGESTIONS.map(city => <option key={city} value={city} />)}
              </datalist>
            </div>
            <Input label="Timezone" {...register('timezone')} placeholder="America/New_York" />
          </div>
          <div className="mt-4">
            <TagInput label="Languages" tags={languages} setTags={handleSetLanguages} placeholder="e.g. english" icon={Languages} />
          </div>
        </Card>

        {/* Tags */}
        <Card className="animate-fade-in-up stagger-4">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800 mb-4">
            <Sparkles className="h-5 w-5 text-rsn-red" /> Interests & Intent
          </h2>
          <div className="space-y-5">
            <TagInput label="Expertise & Interests" tags={interests} setTags={handleSetInterests} placeholder="e.g. react, machine-learning" />
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
                <MessageSquare className="h-4 w-4 text-gray-400" /> Expertise (detailed)
              </label>
              <textarea
                {...register('expertiseText')}
                rows={3}
                placeholder="Describe your expertise in more detail — this helps with AI-based matching..."
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 resize-none"
              />
            </div>
            <TagInput label="Reasons to Connect" tags={reasons} setTags={handleSetReasons} placeholder="e.g. hiring, co-founder search" />
          </div>
        </Card>

        {/* Matching Signals */}
        <Card className="animate-fade-in-up stagger-5">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800 mb-4">
            <Target className="h-5 w-5 text-rsn-red" /> Matching Profile
          </h2>
          <p className="text-xs text-gray-400 mb-4">This information helps us match you with the right people. The more you share, the better your matches.</p>
          <div className="space-y-4">
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
                <Heart className="h-4 w-4 text-gray-400" /> What I care about
              </label>
              <textarea
                {...register('whatICareAbout')}
                rows={2}
                placeholder="What topics, causes, or goals are most important to you?"
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 resize-none"
              />
            </div>
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-600 mb-1.5">
                Why I want to meet them
              </label>
              <textarea
                {...register('whyIWantToMeet')}
                rows={2}
                placeholder="What are you hoping to get out of these connections?"
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] transition-all duration-200 resize-none"
              />
            </div>
            <FromYourAnswers />
          </div>
        </Card>

        <div className="animate-fade-in-up stagger-6">
          <Button type="submit" isLoading={isSubmitting} disabled={!hasChanges} className="w-full sm:w-auto btn-glow">
            Save Changes
          </Button>
        </div>
      </form>

      {/* Stefan, 21 Nov 2026: the message and format a meeting request of yours starts with. Its own form and Save. */}
      <MeetRequestSection />
      <OpenTimesSection />
    </div>
  );
}
