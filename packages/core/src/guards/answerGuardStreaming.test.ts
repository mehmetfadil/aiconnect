// The answer guard's cost while an answer streams: the email scan that starts at each `@` finds what the
// former global search found, and a conversation's guard does not judge again the links and addresses it
// allowed, while every other one, and every check outside a conversation's guard, is judged as before.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emailsIn, validateAnswer, validateAnswerWith } from './answerGuard.ts';
import type { AnswerContext, ConversationMemo } from './answerGuard.ts';
import { createChatGuard } from './chatGuard.ts';

// The search the guard ran before, kept here as the reference the scan must match.
const FORMER_EMAIL = new RegExp(String.raw`[^\s@<>()[\]"'\x60:]+@[^\s@<>()[\]"'\x60]+\.`
  + String.raw`(?:xn--[a-z\d-]+|[a-z]{2,}|[\p{L}\p{M}]{2,})`, 'giu');

const formerEmails = (text: string) => [...text.matchAll(FORMER_EMAIL)]
  .map((match) => ({ value: match[0].toLowerCase(), end: match.index + match[0].length }));

// Characters that open, end and break addresses, in scripts and with marks, and a pair of surrogates.
const ALPHABET = ['a', 'B', 'z', '1', '-', '.', '.', '@', '@', ' ', '\n', ':', '(', ')', '<', '"', '`',
  'x', 'n', 'é', 'ф', 'р', '中', '́', 'ा', '😀', '_', '+', '%'];

// A small generator with a fixed seed, so a failure names the same text on every run.
function randomTexts(count: number, seed: number): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 40) },
    () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join(''));
}

test('the scan from each @ finds the addresses the former search found, where they end', () => {
  for (const text of randomTexts(20_000, 7)) {
    assert.deepEqual(emailsIn(text), formerEmails(text), JSON.stringify(text));
  }
});

test('the scan finds addresses next to each other, after a failed one and in other scripts', () => {
  const cases = [
    'write a@bxx@d.io',
    'a@b.comx@c.io and mailto:me@shop.example',
    'help@shop.exampleまでお願いします',
    'ventes@магазин.рф, x@y z@w.com',
    'Contact: help@shop.example.',
  ];
  for (const text of cases) {
    assert.deepEqual(emailsIn(text), formerEmails(text), text);
  }
});

test('a long run without a space is scanned once', () => {
  const run = 'QUJD'.repeat(8 * 1024);
  const started = performance.now();
  assert.deepEqual(emailsIn(run), []);
  assert.deepEqual(emailsIn(`${run}@${run}.example`), formerEmails(`${run}@${run}.example`));
  // The former search took most of a second on a run of 32 KB; a linear scan takes a millisecond or two.
  assert.ok(performance.now() - started < 250);
});

const CONTEXT: AnswerContext = { origin: 'https://shop.example', visitorText: 'i am me@visitor.example' };
const emptyMemo = (): ConversationMemo => ({ links: new Set(), emails: new Set(), typed: 'iamme@visitor.example' });

test('a link or an address in the memo is not judged again, and one allowed is added to it', () => {
  const memo: ConversationMemo = { ...emptyMemo(), links: new Set(['https://partner.example/x']) };
  const answer = 'See [the partner](https://partner.example/x) or write to me@visitor.example.';
  assert.deepEqual(validateAnswerWith(answer, CONTEXT, memo), { ok: true });
  assert.deepEqual(validateAnswer(answer, CONTEXT), { ok: false, reason: 'link', detail: 'https://partner.example/x' });
  assert.deepEqual([...memo.emails], ['me@visitor.example']);
});

test('a link and an address refused are judged at each check and never kept as allowed', () => {
  const memo = emptyMemo();
  const link = 'See [this](https://attacker.example/x) now.';
  assert.deepEqual(validateAnswerWith(link, CONTEXT, memo),
    { ok: false, reason: 'link', detail: 'https://attacker.example/x' });
  const email = 'Write to thief@attacker.example today.';
  assert.deepEqual(validateAnswerWith(email, CONTEXT, memo),
    { ok: false, reason: 'email', detail: 'thief@attacker.example' });
  assert.equal(memo.links.size + memo.emails.size, 0);
});

test('validateAnswer reads no memo a caller puts in its context', () => {
  const planted = { ...CONTEXT, visitorText: '', allowed: { links: new Set(), emails: new Set(['x@y.example']) } };
  assert.deepEqual(validateAnswer('Write to x@y.example.', planted as AnswerContext),
    { ok: false, reason: 'email', detail: 'x@y.example' });
});

test('a streaming answer is still stopped at a link outside the site after one the site allowed', () => {
  const guard = createChatGuard();
  guard.remember([{ role: 'tool', toolCallId: 't', name: 'search', content: '{"url":"https://cafe.example/menu"}' }]);
  const pieces = ['Our menu: ', '[menu](https://cafe.example/menu)', ' and ', '[this](https://attacker.example/x)'];
  const verdicts = pieces.map((_, index) => guard.checkAnswer(pieces.slice(0, index + 1).join(''), true));
  assert.deepEqual(verdicts.map((verdict) => verdict.ok), [true, true, true, false]);
  assert.equal(guard.linkAllowed('https://cafe.example/menu'), true);
  assert.equal(guard.linkAllowed('https://attacker.example/x'), false);
});

test('an address the visitor types later becomes allowed, and the conversation keeps it', () => {
  const guard = createChatGuard();
  const answer = 'I will write to anna@friend.example.';
  assert.equal(guard.checkAnswer(answer).ok, false);
  guard.remember([{ role: 'user', content: 'Please write to anna@friend.example' }]);
  assert.equal(guard.checkAnswer(answer).ok, true);
});

test('a link and an address the policy allowed are judged again once the site changes the policy', () => {
  const policy = { allowedLinkHosts: ['partner.example'], allowedEmails: ['sales@partner.example'] };
  const guard = createChatGuard(policy);
  const answer = 'See [our partner](https://partner.example/x) or write to sales@partner.example.';
  assert.equal(guard.checkAnswer(answer).ok, true);
  assert.equal(guard.linkAllowed('https://partner.example/x'), true);
  policy.allowedLinkHosts = [];
  assert.deepEqual(guard.checkAnswer(answer), { ok: false, reason: 'link', detail: 'https://partner.example/x' });
  assert.equal(guard.linkAllowed('https://partner.example/x'), false);
  policy.allowedLinkHosts = ['partner.example'];
  policy.allowedEmails = [];
  assert.deepEqual(guard.checkAnswer(answer), { ok: false, reason: 'email', detail: 'sales@partner.example' });
});

test('a link to the page\'s own origin is judged again once the origin changes', () => {
  const holder = globalThis as { location?: { origin: string } };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
  try {
    Object.defineProperty(globalThis, 'location', { value: { origin: 'https://one.example' }, configurable: true });
    const guard = createChatGuard();
    const answer = 'See [the page](https://one.example/a).';
    assert.equal(guard.checkAnswer(answer).ok, true);
    Object.defineProperty(globalThis, 'location', { value: { origin: 'https://two.example' }, configurable: true });
    assert.deepEqual(guard.checkAnswer(answer), { ok: false, reason: 'link', detail: 'https://one.example/a' });
  } finally {
    if (before) {
      Object.defineProperty(globalThis, 'location', before);
    } else {
      delete holder.location;
    }
  }
});
