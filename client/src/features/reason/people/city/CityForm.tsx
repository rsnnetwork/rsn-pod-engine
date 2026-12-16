// Write your city and be listed in it. One button, and it says what it does: pressing it is the consent.
import { useId, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { formResolver } from '@/lib/form-resolver';
import { LOCATION_SUGGESTIONS } from '@/lib/location-suggestions';
import { cn } from '@/lib/utils';
import { errorMessage } from '../../errors';
import { CITY_MAX, CITY_SAVE_FAILED, citySchema, type CityValues } from './city-form';

const BUTTON = 'min-h-[44px] rounded-[11px] px-4 text-[13px] font-bold';

interface Props {
  start: string;
  button: string;
  saving: boolean;
  onSave: (city: string) => Promise<unknown>;
  onCancel?: () => void;
}

export default function CityForm({ start, button, saving, onSave, onCancel }: Props) {
  const list = useId();
  const field = useId();
  const { register, handleSubmit, setError, formState: { errors } } = useForm<CityValues>({
    defaultValues: { city: start }, resolver: formResolver(citySchema),
  });
  // A double press saves once: `saving` is only known after the next render, which a second press can beat.
  const sending = useRef(false);
  const submit = handleSubmit(async ({ city }) => {
    if (sending.current) return;
    sending.current = true;
    try {
      await onSave(city);
    } catch (err) {
      // "Add the country too, for example Porto, Portugal.": said at the field, which keeps what they wrote.
      setError('city', { message: errorMessage(err, CITY_SAVE_FAILED) }, { shouldFocus: true });
    } finally {
      sending.current = false;
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={field} className="mb-1.5 block text-[13px] font-bold text-[#2d3440]">Your city and country</label>
      <div className="flex flex-col gap-2 min-[560px]:flex-row">
        <input
          id={field}
          {...register('city')}
          type="text"
          list={list}
          placeholder="London, UK"
          maxLength={CITY_MAX}
          autoComplete="off"
          aria-invalid={errors.city ? true : undefined}
          aria-describedby={errors.city ? `${field}-error` : undefined}
          className={cn(
            'min-h-[44px] w-full min-w-0 flex-1 rounded-[11px] border bg-white px-3.5 text-base text-[#1a1a2e] focus:border-reason-red focus:outline-none',
            errors.city ? 'border-red-600' : 'border-reason-line',
          )}
        />
        <datalist id={list}>{LOCATION_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
        <button type="submit" disabled={saving} className={cn(BUTTON, 'shrink-0 bg-reason-red text-white hover:bg-reason-red-hover disabled:opacity-60')}>
          {saving ? 'Saving…' : button}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className={cn(BUTTON, 'shrink-0 border border-reason-line bg-white text-[#2d3440] hover:bg-reason-soft')}>Cancel</button>
        )}
      </div>
      {errors.city?.message && <p id={`${field}-error`} role="alert" className="mt-2 text-[13px] text-red-700">{errors.city.message}</p>}
    </form>
  );
}
