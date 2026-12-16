// "Your city" (Shradha, 11 Dec 2026): the one field, its rules and the words of the page. Pure (zod only), so a test can
// run it. The server reads the city (services/people/city-key.ts) and says in a sentence what is missing.
import { z } from 'zod';

export const CITY_MAX = 100;
export const CITY_EMPTY = 'Write your city and country, for example London, UK.';
export const CITY_SAVE_FAILED = 'Your city could not be saved. Try again.';
export const CITY_LEAVE_FAILED = 'We could not take you off the list. Try again.';

export const citySchema = z.object({ city: z.string().trim().min(1, CITY_EMPTY).max(CITY_MAX, 'Write just your city and country.') });
export type CityValues = z.infer<typeof citySchema>;

export const listedIn = (name: string) => `You are listed in ${name}.`;
export const LEFT = 'You are off the list. Nobody sees you here now.';
