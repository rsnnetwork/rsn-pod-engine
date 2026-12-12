// server/src/__tests__/client/for-you-card-moves-12dec.test.ts
// Shradha, 11 Dec 2026, from the last event: a For You card offers Meet, View profile and Save, and members asked
// for one more, "ignore or already met". Both already existed on the profile only (Remove on its bar, Already met in
// its More menu). The card now offers them too: the helper is executed, the page and card are read as source.
import * as fs from 'fs';
import * as path from 'path';
import { CARD_MOVE_LABEL, cardMovesFor, cardMoveToast } from '../../../../client/src/features/reason/human/card-moves';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../../client/src', rel), 'utf8').replace(/\r\n/g, '\n');
const withoutComments = (src: string) => src.replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const card = () => withoutComments(read('features/reason/human/HumanCard.tsx'));
const page = () => withoutComments(read('features/reason/for-you/ForYouPage.tsx'));

describe('For You card: Already met and Not for me (executed)', () => {
  it('both are offered to someone you have not met or connected with, whatever else stands between you', () => {
    for (const state of ['none', 'incoming', 'declined', 'requested'] as const) {
      expect(cardMovesFor(state)).toEqual(['met', 'pass']);
    }
  });

  it('neither is offered once you are connected or have met on the platform (the profile hides Already met then too)', () => {
    expect(cardMovesFor('connected')).toEqual([]);
    expect(cardMovesFor('met')).toEqual([]);
  });

  it('the buttons say what the member asked for, in plain words', () => {
    expect(CARD_MOVE_LABEL).toEqual({ met: 'Already met', pass: 'Not for me' });
  });

  it('each toast names the person, says they leave For You and where to undo it, and uses no pronoun for them', () => {
    const met = cardMoveToast('met', 'Nadia');
    const pass = cardMoveToast('pass', 'Nadia');
    expect(met.message).toBe('Nadia is marked as met and leaves your For You. You can undo this on their profile.');
    expect(pass.message).toBe('Nadia is removed from your For You. You can undo this on their profile.');
    for (const t of [met, pass]) {
      expect(t.type).toBe('success');
      expect(t.message).not.toMatch(/\b(he|she|him|her|his|hers)\b/i);
    }
  });
});

describe('For You card: the source', () => {
  it('the card draws the two only when the page hands it a handler, so a card elsewhere keeps its three buttons', () => {
    const src = card();
    expect(src).toMatch(/onCardMove\?: \(p: HumanCardPerson, move: CardMove\) => void;/);
    expect(src).toMatch(/const moves = onCardMove \? cardMovesFor\(person\.state\) : \[\];/);
  });

  it('each is a real button, at least 44px, ignored while the card is busy, and its name says whose card it is', () => {
    const src = card();
    expect(src).toMatch(/moves\.map\(\(move\) => \(\s*<button/);
    const block = src.slice(src.indexOf('moves.map((move)'), src.indexOf('moves.map((move)') + 900);
    expect(block).toMatch(/type="button"/);
    expect(block).toMatch(/min-h-\[44px\]/);
    expect(block).toMatch(/onClick=\{press\(\(\) => onCardMove!\(person, move\)\)\}/);
    expect(block).toMatch(/aria-disabled=\{busy \|\| undefined\}/);
    expect(block).toMatch(/aria-label=\{`\$\{CARD_MOVE_LABEL\[move\]\}: \$\{name\}`\}/);
  });

  it('the page sends Already met to /already-met and Not for me as the stored "passed" response, the same calls the profile makes', () => {
    const src = page();
    expect(src).toMatch(/move === 'met' \? setAlreadyMet\(p\.userId, true\) : setPersonResponse\(p\.userId, 'passed'\)/);
  });

  it('one press at a time per card: the same in-flight set as Save, so a Save and a move on one card never cross', () => {
    const src = page();
    expect(src).toMatch(/const cardMove = \(p: HumanCardPerson, move: CardMove\) => \{\s*if \(inFlight\.current\.has\(p\.userId\)\) return;\s*inFlight\.current\.add\(p\.userId\);/);
    expect(src).toMatch(/busy=\{saving\.includes\(p\.userId\) \|\| moving\.includes\(p\.userId\)\}/);
    expect(src).toMatch(/onCardMove=\{cardMove\}/);
  });

  it('after a move the list is fetched again (never written by hand), so the card leaves at once without a refresh', () => {
    const src = page();
    const start = src.indexOf('mutationKey: MOVE_KEY');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 1400);
    expect(block).toMatch(/await qc\.invalidateQueries\(\{ queryKey: reasonKeys\.all, refetchType: 'none' \}\);/);
    expect(block).toMatch(/await qc\.invalidateQueries\(\{ queryKey: reasonKeys\.forYou \}\);/);
    expect(src).not.toMatch(/setQueryData/);
  });
});
