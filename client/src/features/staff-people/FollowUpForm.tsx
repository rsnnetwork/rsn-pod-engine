// Who follows a member up, what is next and when, and a private note. The member never sees any of it.
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { PersonCare } from '@rsn/shared';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useToastStore } from '@/stores/toastStore';
import { FIELD, Section, Select, TextArea } from './parts';
import { failureText } from './people-text';
import { useSaveFollowUp, useStaffOptions } from './useStaffPeople';

interface Values { ownerId: string; nextAction: string; reviewOn: string; staffNote: string }
const valuesOf = (c: PersonCare): Values => ({ ownerId: c.ownerId ?? '', nextAction: c.nextAction ?? '', reviewOn: c.reviewOn ?? '', staffNote: c.staffNote ?? '' });

export default function FollowUpForm({ id, care }: { id: string; care: PersonCare }) {
  const addToast = useToastStore((s) => s.addToast);
  const staff = useStaffOptions();
  const save = useSaveFollowUp(id);
  const [opened, setOpened] = useState(care);
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useForm<Values>({ defaultValues: valuesOf(care) });
  const showLatest = () => { setOpened(care); reset(valuesOf(care)); save.reset(); };
  const newer = care.version !== opened.version;
  // Saved elsewhere while nothing is typed here: follow it.
  useEffect(() => { if (newer && !isDirty) showLatest(); }, [newer, isDirty]);

  const submit = handleSubmit((v) => save.mutate({ ...v, ownerId: v.ownerId || null, version: opened.version }, {
    onSuccess: (detail) => { setOpened(detail.care); reset(valuesOf(detail.care)); addToast('Follow-up saved.', 'success'); },
  }));

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <Section title="Only staff see this" line="Your follow-up. They are not told and never shown it." testId="follow-up">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Staff owner" {...register('ownerId')}>
            <option value="">Nobody yet</option>
            {care.ownerId && !staff.data?.some((s) => s.id === care.ownerId) && <option value={care.ownerId}>{care.ownerName}</option>}
            {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Input label="Review on" type="date" className={FIELD} {...register('reviewOn')} />
        </div>
        <Input label="Next action" className={FIELD} autoComplete="off" {...register('nextAction', { maxLength: { value: 300, message: 'Keep this to 300 characters.' } })} error={errors.nextAction?.message} />
        <TextArea label="Staff note" {...register('staffNote', { maxLength: { value: 2000, message: 'Keep this to 2000 characters.' } })} error={errors.staffNote?.message} />
        {save.isError && <p role="alert" className="text-sm text-red-600">{failureText(save.error)}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="secondary" className="w-full sm:w-auto" isLoading={save.isPending} disabled={!isDirty}>Save follow-up</Button>
          {newer && isDirty && <Button type="button" variant="ghost" onClick={showLatest}>Show the latest instead</Button>}
        </div>
      </Section>
    </form>
  );
}
