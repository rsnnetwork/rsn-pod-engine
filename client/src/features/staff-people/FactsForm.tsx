// Correct a member's facts. What will change is listed, old and new, before it is saved; it applies at once and the
// member is told. Every field says what staff were shown, so a newer edit by the member is never written over: the
// server refuses the save, and both versions are put side by side to choose from.
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  PERSON_FACT_FIELDS, PERSON_FIELDS, cleanPersonValue, samePersonValue, type PersonFactField, type PersonField, type PersonFieldConflict,
} from '@rsn/shared';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useToastStore } from '@/stores/toastStore';
import { FIELD, Section, TextArea } from './parts';
import { blankOr, conflictsIn, failureText, fieldErrors } from './people-text';
import { useCorrectFacts } from './useStaffPeople';

type Facts = Record<PersonFactField, string>;
type Values = Facts & { source: string; reason: string };
type Stored = Record<PersonField, string | null>;

const factsOf = (values: Stored): Facts => Object.fromEntries(PERSON_FACT_FIELDS.map((f) => [f, values[f] ?? ''])) as Facts;

export default function FactsForm({ id, values }: { id: string; values: Stored }) {
  const addToast = useToastStore((s) => s.addToast);
  const save = useCorrectFacts(id);
  const seen = useRef<Facts>(factsOf(values));
  const [conflicts, setConflicts] = useState<PersonFieldConflict[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, watch, getValues, setValue, setError, clearErrors, formState: { errors } } =
    useForm<Values>({ defaultValues: { ...factsOf(values), source: '', reason: '' } });

  // The member (or another admin) changed something while this is open: a field not being edited here follows it; one
  // that is keeps what it was opened on, so the save is refused and both are shown instead of one being lost.
  useEffect(() => {
    const now = factsOf(values);
    for (const f of PERSON_FACT_FIELDS) {
      if (samePersonValue(getValues(f), seen.current[f]) || samePersonValue(getValues(f), now[f])) {
        seen.current[f] = now[f];
        setValue(f, now[f]);
      }
    }
  }, [values, getValues, setValue]);

  const typed = watch();
  const changed = PERSON_FACT_FIELDS.filter((f) => !samePersonValue(typed[f], seen.current[f]));

  const submit = handleSubmit((v) => {
    setProblem(null);
    const changes = changed.map((field) => ({ field, seen: seen.current[field] || null, value: v[field].trim() || null }));
    save.mutate({ changes, source: v.source.trim(), reason: v.reason.trim() }, {
      onSuccess: (detail) => {
        const now = factsOf(detail.values);
        seen.current = now;
        PERSON_FACT_FIELDS.forEach((f) => setValue(f, now[f]));
        setValue('source', '');
        setValue('reason', '');
        clearErrors();
        setConflicts([]);
        addToast('Saved. They have been told and can undo it.', 'success');
      },
      onError: (err) => {
        setConflicts(conflictsIn(err));
        Object.entries(fieldErrors(err)).forEach(([k, message]) => { if (k in v) setError(k as keyof Values, { message }); });
        setProblem(failureText(err));
      },
    });
  });

  /** One of two versions chosen: what is stored now becomes what this form has seen. */
  const choose = (c: PersonFieldConflict, mine: boolean) => {
    const field = c.field as PersonFactField;
    seen.current[field] = c.current ?? '';
    setValue(field, (mine ? c.yours : c.current) ?? '');
    const left = conflicts.filter((x) => x.field !== c.field);
    setConflicts(left);
    if (left.length === 0) setProblem(null);
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <Section title="Facts" line="Fix what is wrong. It changes at once, they are told, and they can undo it. The email they sign in with cannot be changed here." testId="facts-form">
        <div className="grid gap-4 sm:grid-cols-2">
          {PERSON_FACT_FIELDS.filter((f) => !PERSON_FIELDS[f].long).map((f) => (
            <Input
              key={f}
              label={PERSON_FIELDS[f].label}
              className={FIELD}
              autoComplete="off"
              // Only a changed value is checked: an old one that would not pass today must not stop another correction.
              {...register(f, { validate: (v) => {
                if (samePersonValue(v, seen.current[f])) return true;
                const result = cleanPersonValue(f, v, 'member');
                return result.ok || result.message;
              } })}
              error={errors[f]?.message}
            />
          ))}
        </div>
        <TextArea
          label={PERSON_FIELDS.experience.label}
          {...register('experience', { validate: (v) => { const r = cleanPersonValue('experience', v, 'member'); return samePersonValue(v, seen.current.experience) || r.ok || r.message; } })}
          error={errors.experience?.message}
        />

        {changed.length > 0 && (
          <div className="space-y-4 rounded-xl border border-gray-200 bg-gray-50 p-4" data-testid="facts-preview">
            <div>
              <h3 className="text-sm font-semibold text-[#1a1a2e]">What will change</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {changed.map((f) => (
                  <li key={f} className="[overflow-wrap:anywhere]">
                    <span className="font-medium text-[#1a1a2e]">{PERSON_FIELDS[f].label}:</span>{' '}
                    <span className="text-gray-500 line-through">{blankOr(seen.current[f])}</span> <span aria-hidden="true">→</span><span className="sr-only">becomes</span> {blankOr(typed[f])}
                  </li>
                ))}
              </ul>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Where this came from" className={FIELD} autoComplete="off" {...register('source', { validate: (v) => !!v.trim() || 'Say where this came from.', maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.source?.message} />
              <Input label="Why you are changing it" className={FIELD} autoComplete="off" {...register('reason', { validate: (v) => !!v.trim() || 'Say why you are changing it.', maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.reason?.message} />
            </div>
            <p className="!mt-2 text-xs text-gray-500">The member sees both of these.</p>
          </div>
        )}

        {conflicts.length > 0 && (
          <div role="alert" className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4" data-testid="facts-conflict">
            <h3 className="text-sm font-semibold text-[#1a1a2e]">This changed while you had it open. Nothing is saved yet.</h3>
            {conflicts.map((c) => (
              <div key={c.field} className="text-sm [overflow-wrap:anywhere]">
                <p className="font-medium text-[#1a1a2e]">{PERSON_FIELDS[c.field].label}</p>
                <p className="text-gray-700">Now: {blankOr(c.current)}</p>
                <p className="text-gray-700">Yours: {blankOr(c.yours)}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" onClick={() => choose(c, false)}>Keep what is there now</Button>
                  <Button type="button" variant="secondary" onClick={() => choose(c, true)}>Use mine</Button>
                </div>
              </div>
            ))}
          </div>
        )}
        {problem && conflicts.length === 0 && <p role="alert" className="text-sm text-red-600">{problem}</p>}
        <Button type="submit" className="w-full bg-[#ca321d] hover:bg-[#ca321d] hover:opacity-90 sm:w-auto" isLoading={save.isPending} disabled={changed.length === 0 || conflicts.length > 0}>
          Save and tell them
        </Button>
      </Section>
    </form>
  );
}
