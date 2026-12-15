// One day of "Your open times": its ranges, each a start and an end, with Remove, and Add time while the day has room.
import { Controller, type Control } from 'react-hook-form';
import { Plus, X } from 'lucide-react';
import TimeField from './TimeField';
import { START_OPTIONS, endOptions, readEnd, readStart, showTime, type OpenTimesValues } from './open-times-form';

interface Props {
  name: string;
  /** This day's ranges: their place in the form's list, their key, and the start the end list counts from. */
  rows: Array<{ index: number; key: string; start: string }>;
  control: Control<OpenTimesValues>;
  canAdd: boolean;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

export default function OpenTimesDayRow({ name, rows, control, canAdd, onAdd, onRemove }: Props) {
  return (
    <fieldset className="border-t border-gray-100 py-2 first:border-t-0" data-testid={`open-times-${name.toLowerCase()}`}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <legend className="w-28 shrink-0 pt-2.5 text-sm font-medium text-gray-700">{name}</legend>
        <div className="min-w-0 flex-1 space-y-2">
          {rows.length === 0 && <p className="pt-2.5 text-sm text-gray-500">Not open</p>}
          {rows.map(({ index, key, start }, n) => (
            <div key={key} className="flex items-center gap-2">
              <Controller
                control={control}
                name={`ranges.${index}.start`}
                render={({ field }) => (
                  <TimeField
                    label={`${name}, open time ${n + 1}, from`}
                    value={field.value}
                    onChange={field.onChange}
                    options={START_OPTIONS}
                    parse={readStart}
                    show={showTime}
                  />
                )}
              />
              <span className="shrink-0 text-sm text-gray-500">to</span>
              <Controller
                control={control}
                name={`ranges.${index}.end`}
                render={({ field }) => (
                  <TimeField
                    label={`${name}, open time ${n + 1}, until`}
                    value={field.value}
                    onChange={field.onChange}
                    options={endOptions(start)}
                    parse={readEnd}
                    show={showTime}
                  />
                )}
              />
              <button
                type="button"
                onClick={() => onRemove(index)}
                aria-label={`Remove ${name} open time ${n + 1}`}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100 hover:text-gray-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ))}
          {canAdd && (
            <button
              type="button"
              onClick={onAdd}
              aria-label={`Add an open time on ${name}`}
              className="inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-rsn-red hover:text-rsn-red-hover"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add time
            </button>
          )}
        </div>
      </div>
    </fieldset>
  );
}
