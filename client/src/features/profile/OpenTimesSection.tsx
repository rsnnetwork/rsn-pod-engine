// "Your open times" on Edit profile (14 Dec 2026, Shradha: "create meeting slot at once and share the same to all ...
// so we can track what is already booked"). The member sets the times they are usually free once; every conversation's
// scheduler offers them, and a time booked anywhere is taken everywhere. Its own form and Save, beside the profile's.
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useFieldArray, useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import Card from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Spinner';
import api from '@/lib/api';
import { formResolver } from '@/lib/form-resolver';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { errorMessage } from '@/features/reason/errors';
import OpenTimesDayRow from './OpenTimesDayRow';
import {
  OPEN_TIMES_ANCHOR, OPEN_TIMES_SAVE_FAILED, WEEK, browserZone, nextRange, openTimesBody, openTimesSchema, openTimesValues,
  type OpenTimesSaved, type OpenTimesValues,
} from './open-times-form';

export const openTimesKey = (userId: string | undefined) => ['open-times', userId] as const;

export default function OpenTimesSection() {
  const qc = useQueryClient();
  const addToast = useToastStore((s) => s.addToast);
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  const zone = browserZone();

  const saved = useQuery<OpenTimesSaved>({
    queryKey: openTimesKey(userId),
    queryFn: () => api.get('/open-times/me').then((r) => r.data.data),
    enabled: !!userId,
    meta: { entities: userId ? [E.userOpenTimes(userId)] : [] },
  });

  const form = useForm<OpenTimesValues>({ defaultValues: openTimesValues(undefined), resolver: formResolver(openTimesSchema) });
  const { control, handleSubmit, reset, watch, formState: { errors, isDirty } } = form;
  const { fields, append, remove } = useFieldArray({ control, name: 'ranges' });

  // The form follows what is saved (a save on another device arrives as user:<you>:open-times) until the member starts
  // changing it; their unsaved times are never put back.
  const { data } = saved;
  useEffect(() => {
    if (data && !form.formState.isDirty) reset(openTimesValues(data));
  }, [data, form, reset]);

  // Opened from a scheduler's link (#open-times): the page comes to this section once it has loaded.
  const { hash } = useLocation();
  const cardRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    if (hash !== `#${OPEN_TIMES_ANCHOR}` || saved.isPending || scrolled.current) return;
    scrolled.current = true;
    cardRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [hash, saved.isPending]);

  const save = useMutation({
    mutationFn: (values: OpenTimesValues) => api.put('/open-times/me', openTimesBody(values, zone)),
    onSuccess: (_res, values) => {
      reset(values, { keepValues: true });
      addToast(values.ranges.length ? 'Your open times are saved.' : 'Your open times are cleared.', 'success');
      return qc.invalidateQueries({ queryKey: openTimesKey(userId) });
    },
    onError: (err) => addToast(errorMessage(err, OPEN_TIMES_SAVE_FAILED), 'error'),
  });

  const ranges = watch('ranges') ?? [];
  const submit = handleSubmit((values) => { if (!save.isPending) save.mutate(values); });
  const savedZone = data?.timeZone ?? null;

  return (
    // Above what follows on the page: a time list opened on the last days reaches past this card.
    <div ref={cardRef} id={OPEN_TIMES_ANCHOR} className="relative z-10 scroll-mt-24">
      <Card className="animate-fade-in-up" data-testid="open-times-section">
        <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold text-gray-800">
          <CalendarClock className="h-5 w-5 text-rsn-red" aria-hidden="true" /> Your open times
        </h2>
        <p className="mb-1 text-xs text-gray-500">
          The times you are usually free to meet, set once. Everyone you talk to can book one of them, and a time you
          book anywhere is taken everywhere. Type a time like 18:15 or pick one; for a short call, open 15 or 20 minutes.
        </p>
        <p className="mb-3 text-xs text-gray-500" data-testid="open-times-zone">
          Times are in your time zone, {zone}.
          {savedZone && savedZone !== zone && ` They were saved in ${savedZone}; saving again uses ${zone}.`}
        </p>

        {saved.isPending ? (
          <div className="space-y-2" aria-busy="true">
            <span className="sr-only" role="status">Loading your open times</span>
            {WEEK.slice(0, 4).map((d) => <Skeleton key={d.weekday} className="h-[44px] rounded-xl" />)}
          </div>
        ) : saved.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-gray-700">We could not load your open times just now.</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void saved.refetch()} className="min-h-[44px]">Try again</Button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            {WEEK.map((d) => (
              <OpenTimesDayRow
                key={d.weekday}
                name={d.name}
                rows={fields.map((f, index) => ({
                  index, key: f.id, weekday: ranges[index]?.weekday ?? f.weekday, start: ranges[index]?.start ?? f.start,
                }))
                  .filter((r) => r.weekday === d.weekday)}
                control={control}
                canAdd={nextRange(ranges, d.weekday) !== null}
                onAdd={() => { const next = nextRange(ranges, d.weekday); if (next) append(next); }}
                onRemove={remove}
              />
            ))}
            {errors.ranges?.message && <p role="alert" className="mt-2 text-sm text-red-700">{errors.ranges.message}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button type="submit" isLoading={save.isPending} disabled={!isDirty || save.isPending} className="min-h-[44px]">
                Save open times
              </Button>
              {!fields.length && <p className="text-xs text-gray-500">No open times yet. Add a time on any day.</p>}
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
