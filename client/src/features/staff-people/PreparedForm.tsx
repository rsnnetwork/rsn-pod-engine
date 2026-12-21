// The form behind a prepared profile. Unknowns stay blank; only the name and where the information came from are needed.
// Before it is saved, anyone it may already be is shown, and saving anyway is a second, deliberate press.
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { PERSON_FIELDS, cleanPersonValue, type PersonField, type PossibleDuplicate, type PreparedProfile } from '@rsn/shared';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useToastStore } from '@/stores/toastStore';
import { DuplicateList, FIELD, Section, Select, TextArea } from './parts';
import { duplicatesIn, failureText, fieldErrors, refusalCode } from './people-text';
import { useSavePrepared, useStaffOptions, type PreparedBody } from './useStaffPeople';

type Values = Record<keyof PreparedBody, string>;
const KEYS = [
  'displayName', 'email', 'linkedinUrl', 'jobTitle', 'company', 'location', 'experience', 'meet', 'offer', 'conditions', 'source',
  'ownerId', 'nextAction', 'reviewOn', 'staffNote',
] as const satisfies readonly (keyof PreparedBody)[];
const valuesOf = (p?: PreparedProfile): Values => Object.fromEntries(KEYS.map((k) => [k, p?.[k] ?? ''])) as Values;

/** The shared rule for a person field, as react-hook-form asks it. */
const rule = (field: PersonField) => (raw: string) => {
  const result = cleanPersonValue(field, raw, 'prepared');
  return result.ok || result.message;
};

export default function PreparedForm({ profile, onSaved }: { profile?: PreparedProfile; onSaved: (saved: PreparedProfile) => void }) {
  const addToast = useToastStore((s) => s.addToast);
  const staff = useStaffOptions();
  const save = useSavePrepared(profile?.id);
  // The save this form was opened on. It moves only when this form saves or is asked to show the latest.
  const [opened, setOpened] = useState(profile);
  const [duplicates, setDuplicates] = useState<PossibleDuplicate[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, reset, setError, watch, formState: { errors, isDirty } } = useForm<Values>({ defaultValues: valuesOf(profile) });

  const newer = !!profile && !!opened && profile.version !== opened.version;
  const showLatest = () => { setOpened(profile); reset(valuesOf(profile)); setProblem(null); setDuplicates([]); };
  // Nothing typed here yet: simply follow a save made elsewhere.
  useEffect(() => { if (newer && !isDirty) showLatest(); }, [newer, isDirty]);

  const send = (confirmDuplicates: boolean) => handleSubmit((values) => {
    setProblem(null);
    const body = { ...Object.fromEntries(KEYS.map((k) => [k, values[k].trim() || null])), source: values.source.trim() } as PreparedBody;
    save.mutate({ ...body, ...(opened ? { version: opened.version } : {}), ...(confirmDuplicates ? { confirmDuplicates } : {}) }, {
      onSuccess: (saved) => {
        setDuplicates([]);
        setOpened(saved);
        reset(valuesOf(saved));
        addToast(opened ? 'Saved.' : 'Profile prepared.', 'success');
        onSaved(saved);
      },
      onError: (err) => {
        if (refusalCode(err) === 'POSSIBLE_DUPLICATE') { setDuplicates(duplicatesIn(err)); return; }
        const fields = Object.entries(fieldErrors(err)).filter(([k]) => (KEYS as readonly string[]).includes(k));
        fields.forEach(([k, message]) => setError(k as keyof Values, { message }));
        setProblem(failureText(err));
      },
    });
  });

  const text = (field: PersonField & keyof Values) => ({ ...register(field, { validate: rule(field) }), error: errors[field]?.message });
  // A changed name, email or LinkedIn is a different question about who this is, so the answer to the last one goes.
  const [name, email, linkedin] = watch(['displayName', 'email', 'linkedinUrl']);
  useEffect(() => setDuplicates([]), [name, email, linkedin]);

  return (
    <form onSubmit={(e) => void send(false)(e)} noValidate className="space-y-4">
      {newer && isDirty && (
        <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm">
          <p className="text-[#1a1a2e]">Someone else saved this profile while you were writing. Your changes are not saved.</p>
          <Button type="button" variant="secondary" className="mt-3" onClick={showLatest}>Show the latest</Button>
        </div>
      )}
      <Section title="Who they are" line="Leave anything you do not know blank.">
        <Input label="Name" className={FIELD} autoComplete="off" {...register('displayName', { validate: (v) => (v.trim() ? rule('displayName')(v) : 'A name is needed.') })} error={errors.displayName?.message} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Email" type="email" inputMode="email" className={FIELD} autoComplete="off" {...register('email', { validate: (v) => !v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) || 'Enter a valid email address.' })} error={errors.email?.message} />
          <Input label="LinkedIn" className={FIELD} autoComplete="off" {...text('linkedinUrl')} />
          <Input label="Role" className={FIELD} autoComplete="off" {...text('jobTitle')} />
          <Input label="Company" className={FIELD} autoComplete="off" {...text('company')} />
        </div>
        <Input label="Based in" className={FIELD} autoComplete="off" {...text('location')} />
        <TextArea label={PERSON_FIELDS.experience.label} {...text('experience')} />
        <Input label="Where this came from" className={FIELD} autoComplete="off" placeholder="For example: we spoke at the Copenhagen event" {...register('source', { validate: (v) => !!v.trim() || 'Say where this came from.', maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.source?.message} />
        <p className="!mt-1 text-xs text-gray-500">They see this when they review the profile.</p>
      </Section>

      <Section title="What they may want" line="Your guess until they confirm it. It is not used for matching before that.">
        <TextArea label={PERSON_FIELDS.meet.label} {...text('meet')} />
        <Input label={PERSON_FIELDS.offer.label} className={FIELD} autoComplete="off" {...text('offer')} />
        <TextArea label={PERSON_FIELDS.conditions.label} rows={2} {...text('conditions')} />
      </Section>

      <Section title="Only staff see this">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Staff owner" {...register('ownerId')} error={errors.ownerId?.message}>
            <option value="">Nobody yet</option>
            {/* Until the list is in, the current owner still has an option, so the form never drops them. */}
            {profile?.ownerId && !staff.data?.some((s) => s.id === profile.ownerId) && <option value={profile.ownerId}>{profile.ownerName}</option>}
            {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Input label="Review on" type="date" className={FIELD} {...register('reviewOn')} error={errors.reviewOn?.message} />
        </div>
        <Input label="Next action" className={FIELD} autoComplete="off" {...register('nextAction', { maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.nextAction?.message} />
        <TextArea label="Staff note" {...register('staffNote', { maxLength: { value: 2000, message: 'Keep this to 2000 characters.' } })} error={errors.staffNote?.message} />
      </Section>

      {duplicates.length > 0 && (
        <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4" data-testid="possible-duplicates">
          <h2 className="text-sm font-semibold text-[#1a1a2e]">This may be someone who is already here</h2>
          <p className="mb-3 mt-1 text-sm text-gray-600">Nothing is saved yet. Open them to check, or save this one as well.</p>
          <DuplicateList people={duplicates} />
          <Button type="button" variant="secondary" className="mt-3" isLoading={save.isPending} onClick={() => void send(true)()}>Save anyway</Button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-red-600">{problem}</p>}
      <Button type="submit" className="w-full bg-[#ca321d] hover:bg-[#ca321d] hover:opacity-90 sm:w-auto" isLoading={save.isPending} disabled={!!opened && !isDirty}>
        {opened ? 'Save changes' : 'Create profile'}
      </Button>
    </form>
  );
}
