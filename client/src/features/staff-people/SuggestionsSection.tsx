// What a member wants, offers and is open to: theirs to decide. Staff see it, suggest a change, and see the answer.
import { useForm } from 'react-hook-form';
import {
  PERSON_FIELDS, PERSON_INTENTION_FIELDS, cleanPersonValue, type PersonField, type PersonIntentionField, type StaffProfileChange,
} from '@rsn/shared';
import Badge from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useToastStore } from '@/stores/toastStore';
import { FIELD, Section, Select, TextArea } from './parts';
import { failureText, fieldErrors } from './people-text';
import { useSuggest, useWithdrawSuggestion } from './useStaffPeople';

interface Values { field: PersonIntentionField; value: string; source: string; reason: string }
const EMPTY: Values = { field: 'meet', value: '', source: '', reason: '' };
const ANSWER: Partial<Record<StaffProfileChange['status'], string>> = { accepted: 'Accepted', declined: 'Declined', withdrawn: 'Taken back' };

export default function SuggestionsSection({ id, values, changes }: { id: string; values: Record<PersonField, string | null>; changes: StaffProfileChange[] }) {
  const addToast = useToastStore((s) => s.addToast);
  const suggest = useSuggest(id);
  const withdraw = useWithdrawSuggestion(id);
  const { register, handleSubmit, watch, reset, setError, formState: { errors } } = useForm<Values>({ defaultValues: EMPTY });
  const field = watch('field');
  const suggestions = changes.filter((c) => c.kind === 'suggestion');
  const open = suggestions.filter((c) => c.status === 'open');
  const answered = suggestions.filter((c) => c.status !== 'open').slice(0, 5);

  const submit = handleSubmit((v) => suggest.mutate({ ...v, value: v.value.trim(), source: v.source.trim(), reason: v.reason.trim() }, {
    onSuccess: () => { reset({ ...EMPTY, field: v.field }); addToast('Suggested. Nothing changes until they say yes.', 'success'); },
    onError: (err) => {
      const fields = Object.entries(fieldErrors(err)).filter(([k]) => k in EMPTY);
      fields.forEach(([k, message]) => setError(k as keyof Values, { message }));
      if (fields.length === 0) addToast(failureText(err), 'error');
    },
  }));

  return (
    <Section title="What they want" line="Only they can change this. You can suggest, and they accept, edit or decline it." testId="suggestions">
      <dl className="grid gap-3">
        {PERSON_INTENTION_FIELDS.map((f) => (
          <div key={f} className="min-w-0 rounded-xl bg-gray-50 p-3">
            <dt className="text-xs font-medium text-gray-500">{PERSON_FIELDS[f].label}</dt>
            <dd className="mt-0.5 whitespace-pre-line text-sm text-[#1a1a2e] [overflow-wrap:anywhere]">{values[f] ?? <span className="text-gray-500">Not said yet</span>}</dd>
          </div>
        ))}
      </dl>

      {open.map((c) => (
        <div key={c.id} className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm" data-testid="open-suggestion">
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium text-[#1a1a2e]">{PERSON_FIELDS[c.field].label}</span><Badge variant="info">Waiting for them</Badge></div>
          <p className="mt-1 whitespace-pre-line text-[#1a1a2e] [overflow-wrap:anywhere]">{c.newValue}</p>
          <Button type="button" variant="secondary" className="mt-2" isLoading={withdraw.isPending && withdraw.variables === c.id} disabled={withdraw.isPending}
            onClick={() => withdraw.mutate(c.id, { onSuccess: () => addToast('Taken back.', 'success'), onError: (err) => addToast(failureText(err), 'error') })}>
            Take it back
          </Button>
        </div>
      ))}
      {answered.length > 0 && (
        <ul className="space-y-1.5 text-sm text-gray-600">
          {answered.map((c) => (
            <li key={c.id} className="[overflow-wrap:anywhere]"><span className="font-medium">{ANSWER[c.status]}:</span> {PERSON_FIELDS[c.field].label}, “{c.finalValue ?? c.newValue}”</li>
          ))}
        </ul>
      )}

      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4 border-t border-gray-200 pt-4">
        <Select label="Suggest a change to" {...register('field')}>
          {PERSON_INTENTION_FIELDS.map((f) => <option key={f} value={f}>{PERSON_FIELDS[f].label}</option>)}
        </Select>
        <TextArea
          label="Your suggestion"
          hint={open.some((c) => c.field === field) ? 'This takes the place of the one already waiting.' : 'Write it the way they would say it.'}
          {...register('value', { validate: (v, all) => { const r = cleanPersonValue(all.field, v, 'member'); return !r.ok ? r.message : r.value !== null || 'Write the suggestion.'; } })}
          error={errors.value?.message}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Where this came from" className={FIELD} autoComplete="off" {...register('source', { validate: (v) => !!v.trim() || 'Say where this came from.', maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.source?.message} />
          <Input label="Why you suggest it" className={FIELD} autoComplete="off" {...register('reason', { validate: (v) => !!v.trim() || 'Say why you suggest it.', maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.reason?.message} />
        </div>
        <p className="!mt-1 text-xs text-gray-500">The member sees both of these.</p>
        <Button type="submit" variant="secondary" className="w-full sm:w-auto" isLoading={suggest.isPending}>Send the suggestion</Button>
      </form>
    </Section>
  );
}
