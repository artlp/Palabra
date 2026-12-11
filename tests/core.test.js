import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyReview,
  buildStudyQueue,
  chooseDirection,
  computeAnalytics,
  createEmptyProgress,
  dateKeyOffset,
  evaluateAnswer,
  leaderboardActivity,
  leaderboardSummary,
  leaderboardView,
  localDateKey,
  matrixToWords,
  parseDelimited,
  recordReview,
  updateDailyAggregate,
} from '../js/core.js';
import { parseGoogleSheetReference } from '../js/sheets.js';

test('CSV parser preserves quoted commas and line breaks', () => {
  const matrix = parseDelimited('Spanish,Russian,Example\n"buenos días","доброе утро","Hola, amigo"\n"línea","строка","uno\ndos"');
  assert.equal(matrix.length, 3);
  assert.equal(matrix[1][2], 'Hola, amigo');
  assert.equal(matrix[2][2], 'uno\ndos');
});

test('table converter detects Russian headers and creates stable words', () => {
  const words = matrixToWords([
    ['Испанский', 'Перевод', 'Часть речи', 'Пример'],
    ['casa', 'дом', 'существительное', 'Mi casa.'],
    ['ir', 'идти; ехать', 'глагол', 'Voy a casa.'],
  ]);
  assert.equal(words.length, 2);
  assert.equal(words[0].spanish, 'casa');
  assert.equal(words[0].russian, 'дом');
  assert.match(words[0].id, /^w_/);
});

test('dictionary import ignores rows missing Spanish or translation', () => {
  const words = matrixToWords([
    ['Артикль', 'Испанский', 'Перевод', 'Часть речи'],
    ['la', 'casa', 'дом', 'существительное'],
    ['el', '', 'стол', 'существительное'],
    ['', 'mesa', '', 'существительное'],
    ['', '   ', 'слово', 'существительное'],
    ['', 'perro', '   ', 'существительное'],
    ['', '\u200B', 'невидимый испанский', 'существительное'],
    ['', 'gato', '\uFEFF', 'существительное'],
    ['', 'hola', 'привет', ''],
  ]);

  assert.deepEqual(words.map((word) => [word.spanish, word.russian]), [
    ['casa', 'дом'],
    ['hola', 'привет'],
  ]);
});

test('four-column user layout imports columns B, C and D', () => {
  const first = matrixToWords([
    ['Артикль', 'Испанский', 'Перевод', 'Часть речи'],
    ['el', 'nosotros', 'мы (мужской род или смешанная группа)', 'местоимение'],
  ]);
  const changedMetadata = matrixToWords([
    ['Артикль', 'Испанский', 'Перевод', 'Часть речи'],
    ['los', 'nosotros', 'мы (мужской род или смешанная группа)', 'другая категория'],
  ]);

  assert.equal(first.length, 1);
  assert.equal(first[0].article, 'el');
  assert.equal(first[0].spanish, 'nosotros');
  assert.equal(first[0].russian, 'мы (мужской род или смешанная группа)');
  assert.equal(first[0].partOfSpeech, 'местоимение');
  assert.equal(changedMetadata[0].article, 'los');
  assert.equal(changedMetadata[0].partOfSpeech, 'другая категория');
  assert.equal(first[0].id, changedMetadata[0].id);
});

test('answer evaluation supports alternatives, articles and accents', () => {
  assert.equal(evaluateAnswer('ехать', 'идти; ехать').accepted, true);
  assert.equal(evaluateAnswer('casa', 'la casa').accepted, true);
  const accent = evaluateAnswer('como', 'cómo', { acceptAccentMistakes: true });
  assert.equal(accent.accepted, true);
  assert.equal(accent.status, 'correct-accent');
  const strictAccent = evaluateAnswer('como', 'cómo', { acceptAccentMistakes: false });
  assert.equal(strictAccent.accepted, false);
  assert.equal(strictAccent.status, 'almost');
});

test('approximate matching is optional and respects typo tolerance', () => {
  assert.equal(evaluateAnswer('si', 'no').status, 'wrong');

  const accepted = evaluateAnswer('necesita', 'necesitar');
  assert.equal(accepted.status, 'correct-approximate');
  assert.equal(accepted.accepted, true);

  const disabled = evaluateAnswer('necesita', 'necesitar', { acceptApproximateMatches: false });
  assert.equal(disabled.status, 'almost');
  assert.equal(disabled.accepted, false);

  assert.equal(evaluateAnswer('cassa', 'la casa').status, 'correct-approximate');
});

test('approximate matching accepts an answer without explanatory text in brackets', () => {
  const expected = 'мы (мужской род или смешанная группа)';
  assert.equal(evaluateAnswer('мы', expected).status, 'correct-approximate');
  assert.equal(evaluateAnswer('мы', expected, { acceptApproximateMatches: false }).accepted, false);
  assert.equal(evaluateAnswer('мы', 'мы (мужской род, смешанная группа)').accepted, true);
});

test('special characters can be ignored independently', () => {
  const ignored = evaluateAnswer('hola', '¡hola!', {
    ignoreSpecialCharacters: true,
    acceptApproximateMatches: false,
  });
  assert.equal(ignored.status, 'correct-special');
  assert.equal(ignored.accepted, true);

  const strict = evaluateAnswer('hola', '¡hola!', {
    ignoreSpecialCharacters: false,
    acceptApproximateMatches: false,
  });
  assert.equal(strict.status, 'wrong');
  assert.equal(strict.accepted, false);
});

test('review schedule grows and reaches learned/mastered states', () => {
  const start = Date.UTC(2026, 0, 1, 12);
  let progress = createEmptyProgress('word-1');
  progress = applyReview(progress, { wordId: 'word-1', rating: 2, responseMs: 2000, direction: 'es-ru', typedCorrect: true }, start);
  assert.equal(progress.intervalDays, 1);
  assert.equal(progress.state, 'review');
  assert.equal(progress.learnedAt, null);

  progress = applyReview(progress, { wordId: 'word-1', rating: 2, responseMs: 1800, direction: 'ru-es', typedCorrect: true }, start + 86_400_000);
  assert.equal(progress.intervalDays, 3);
  assert.ok(progress.learnedAt);

  progress = applyReview(progress, { wordId: 'word-1', rating: 2, responseMs: 1600, direction: 'es-ru', typedCorrect: true }, start + 4 * 86_400_000);
  progress = applyReview(progress, { wordId: 'word-1', rating: 2, responseMs: 1500, direction: 'ru-es', typedCorrect: true }, start + 12 * 86_400_000);
  assert.ok(progress.intervalDays >= 14);
  assert.ok(progress.masteredAt);
  assert.equal(progress.state, 'mastered');
});

test('again creates a short relearning interval and records a lapse', () => {
  const progress = applyReview(
    { ...createEmptyProgress('word-2'), intervalDays: 10, repetitions: 3, state: 'review' },
    { wordId: 'word-2', rating: 0, responseMs: 5000, direction: 'es-ru', typedCorrect: false },
    Date.UTC(2026, 0, 1),
  );
  assert.equal(progress.intervalDays, 1);
  assert.equal(progress.repetitions, 0);
  assert.equal(progress.lapses, 1);
});

test('a wrong typed answer cannot buy a full interval with a high rating', () => {
  const start = Date.UTC(2026, 0, 1, 12);
  const base = { wordId: 'word-4', rating: 3, responseMs: 3000, direction: 'es-ru' };

  const wrong = applyReview(createEmptyProgress('word-4'), { ...base, typedCorrect: false }, start);
  assert.ok(wrong.intervalDays < 1, 'неверный ответ остаётся в пределах текущей сессии');
  assert.equal(wrong.state, 'learning');
  assert.equal(wrong.successfulReviews, 0);
  assert.equal(wrong.typedCorrectReviews, 0);
  assert.equal(wrong.learnedAt, null);
  assert.equal(wrong.lapses, 0);

  const accepted = applyReview(createEmptyProgress('word-4'), { ...base, typedCorrect: true }, start);
  assert.equal(accepted.intervalDays, 4);
  assert.equal(accepted.state, 'review');
  assert.equal(accepted.successfulReviews, 1);
});

test('manual acceptance gives the answer full credit and is recorded', () => {
  const start = Date.UTC(2026, 0, 1, 12);
  const accepted = applyReview(createEmptyProgress('word-5'), {
    wordId: 'word-5',
    rating: 2,
    responseMs: 2000,
    direction: 'ru-es',
    typedCorrect: true,
    answerStatus: 'correct-manual',
  }, start);

  assert.equal(accepted.intervalDays, 1);
  assert.equal(accepted.successfulReviews, 1);
  assert.equal(accepted.typedCorrectReviews, 1);
  assert.equal(accepted.lastAnswerStatus, 'correct-manual');
  assert.equal(accepted.directionStats['ru-es'].successes, 1);
  assert.equal(accepted.directionStats['ru-es'].typedCorrect, 1);
});

test('ratings alone never promote a word to learned or mastered', () => {
  const start = Date.UTC(2026, 0, 1, 12);
  let progress = createEmptyProgress('word-6');
  for (let index = 0; index < 4; index += 1) {
    progress = applyReview(progress, {
      wordId: 'word-6', rating: 3, responseMs: 2000, direction: 'es-ru', typedCorrect: false,
    }, start + index * 86_400_000);
  }

  assert.equal(progress.totalReviews, 4);
  assert.equal(progress.typedCorrectReviews, 0);
  assert.equal(progress.learnedAt, null);
  assert.equal(progress.masteredAt, null);
  assert.equal(progress.state, 'learning');
});

test('learned status requires two correctly typed answers, not just two ratings', () => {
  const start = Date.UTC(2026, 0, 1, 12);
  let progress = applyReview(createEmptyProgress('word-7'), {
    wordId: 'word-7', rating: 2, responseMs: 2000, direction: 'es-ru', typedCorrect: true,
  }, start);
  progress = applyReview(progress, {
    wordId: 'word-7', rating: 2, responseMs: 2000, direction: 'es-ru', typedCorrect: false,
  }, start + 86_400_000);

  assert.equal(progress.typedCorrectReviews, 1);
  assert.equal(progress.learnedAt, null);
});

test('daily aggregate does not count a wrong answer as successful', () => {
  const daily = updateDailyAggregate(null, {
    wordId: 'word-8',
    rating: 3,
    typedCorrect: false,
    direction: 'es-ru',
    responseMs: 1000,
    reviewedAt: '2026-08-03T10:00:00.000Z',
  }, 'UTC');

  assert.equal(daily.reviews, 1);
  assert.equal(daily.successful, 0);
  assert.equal(daily.typedCorrect, 0);
  assert.equal(daily.directions['es-ru'].successful, 0);
});

test('adaptive direction prefers the weaker side while remaining random', () => {
  const progress = createEmptyProgress('word-3');
  progress.directionStats['es-ru'] = { reviews: 10, successes: 3, typedCorrect: 2, totalResponseMs: 120000 };
  progress.directionStats['ru-es'] = { reviews: 10, successes: 9, typedCorrect: 9, totalResponseMs: 30000 };
  assert.equal(chooseDirection(progress, () => 0.2, 'adaptive-random'), 'es-ru');
  assert.equal(chooseDirection(progress, () => 0.9, 'adaptive-random'), 'ru-es');
});

test('study queue puts due cards first and respects daily new limit', () => {
  const now = Date.UTC(2026, 0, 10);
  const words = [
    { id: 'due' }, { id: 'future' }, { id: 'new-a' }, { id: 'new-b' }, { id: 'new-c' },
  ];
  const progress = {
    due: { ...createEmptyProgress('due'), totalReviews: 1, state: 'review', dueAt: new Date(now - 1000).toISOString() },
    future: { ...createEmptyProgress('future'), totalReviews: 1, state: 'review', dueAt: new Date(now + 100000).toISOString() },
  };
  const queue = buildStudyQueue(words, progress, { dailyNewLimit: 2, dailyReviewLimit: 20 }, { newWords: 1 }, now, () => 0.5);
  assert.equal(queue[0].wordId, 'due');
  assert.equal(queue.filter((item) => item.isNew).length, 1);
  assert.equal(queue.some((item) => item.wordId === 'future'), false);
});

test('daily aggregate and analytics count learned words and typed accuracy', () => {
  const reviewedAt = '2026-08-03T10:00:00.000Z';
  const review = {
    wordId: 'one',
    rating: 2,
    typedCorrect: true,
    direction: 'es-ru',
    responseMs: 1000,
    wasNew: true,
    becameLearned: true,
    becameMastered: false,
    reviewedAt,
  };
  const daily = updateDailyAggregate(null, review, 'UTC');
  assert.equal(daily.reviews, 1);
  assert.equal(daily.newWords, 1);
  assert.equal(daily.learned, 1);

  const progress = {
    one: {
      ...createEmptyProgress('one'),
      totalReviews: 2,
      successfulReviews: 2,
      typedCorrectReviews: 2,
      learnedAt: reviewedAt,
      updatedAt: reviewedAt,
    },
  };
  const analytics = computeAnalytics(
    [{ id: 'one', spanish: 'uno', russian: 'один', partOfSpeech: 'числительное' }],
    progress,
    { [daily.date]: daily },
    Date.parse(reviewedAt),
    { timeZone: 'UTC' },
  );
  assert.equal(analytics.learnedToday, 1);
  assert.equal(analytics.reviewsToday, 1);
  assert.equal(analytics.accuracy7, 1);
});

test('Google Sheets URL parser distinguishes ordinary and published links', () => {
  const ordinary = parseGoogleSheetReference('https://docs.google.com/spreadsheets/d/abc_DEF-123/edit#gid=456');
  assert.deepEqual(ordinary, {
    kind: 'google-sheet', spreadsheetId: 'abc_DEF-123', gid: '456',
    originalUrl: 'https://docs.google.com/spreadsheets/d/abc_DEF-123/edit#gid=456',
  });
  const published = parseGoogleSheetReference('https://docs.google.com/spreadsheets/d/e/2PACX-demo/pub?gid=0&single=true&output=csv');
  assert.equal(published.kind, 'published-csv');
});

test('localDateKey honors explicit time zone', () => {
  const instant = Date.parse('2026-08-03T23:30:00Z');
  assert.equal(localDateKey(instant, 'UTC'), '2026-08-03');
  assert.equal(localDateKey(instant, 'Europe/Madrid'), '2026-08-04');
});

test('a review built from the server copy grows every counter by exactly one, even when the local copy is stale', () => {
  const tz = 'Europe/Madrid';
  const input = (now) => ({ wordId: 'w1', rating: 2, responseMs: 1000, direction: 'es-ru', typedCorrect: true, answerStatus: 'correct' });
  const meta = (now) => ({ id: `r${now}`, wordId: 'w1', reviewedAt: new Date(now).toISOString(), rating: 2, typedCorrect: true, direction: 'es-ru' });
  const t0 = Date.parse('2026-11-08T09:00:00Z');

  // Laptop loads the empty state; the phone then answers twice, so the server moves ahead.
  const laptop = { progress: null, daily: null };
  let server = { progress: null, daily: null };
  for (const now of [t0, t0 + 60_000]) {
    const saved = recordReview(server.progress, server.daily, input(now), meta(now), tz, now);
    server = { progress: saved.progress, daily: saved.daily };
  }

  const now = t0 + 120_000;
  const stale = recordReview(laptop.progress, laptop.daily, input(now), meta(now), tz, now);
  assert.equal(stale.progress.totalReviews, 1); // what the old code sent: the rules reject it

  const fresh = recordReview(server.progress, server.daily, input(now), meta(now), tz, now);
  // Mirrors progressUpdateIsOneReview / dailyUpdateIsOneReview in firestore.rules.
  assert.equal(fresh.progress.totalReviews, server.progress.totalReviews + 1);
  assert.equal(fresh.progress.wordId, server.progress.wordId);
  assert.equal(fresh.daily.reviews, server.daily.reviews + 1);
  assert.equal(fresh.daily.date, server.daily.date);
  assert.equal(fresh.daily.newWords, server.daily.newWords);
  assert.equal(fresh.review.wasNew, false);
});

test('dateKeyOffset counts calendar days across daylight saving changes', () => {
  const springNight = Date.parse('2026-03-29T22:30:00Z'); // 30 Mar 00:30 Madrid, after a 23-hour day
  assert.deepEqual([0, -1, -2].map((days) => dateKeyOffset(days, springNight, 'Europe/Madrid')), ['2026-03-30', '2026-03-29', '2026-03-28']);
  const autumnNight = Date.parse('2026-10-25T22:30:00Z'); // 25 Oct 23:30 Madrid, a 25-hour day
  assert.deepEqual([0, -1, 1].map((days) => dateKeyOffset(days, autumnNight, 'Europe/Madrid')), ['2026-10-25', '2026-10-24', '2026-10-26']);
});

test('the article layout keeps word IDs from an optional ID column', () => {
  const words = matrixToWords([
    ['Артикль', 'Испанский', 'Перевод', 'Часть речи', 'ID'],
    ['la', 'casa', 'дом, жилище', 'существительное', 'w_old'],
    ['', 'ir', 'идти', 'глагол', ''],
  ]);
  assert.equal(words[0].id, 'w_old');
  assert.equal(words[0].partOfSpeech, 'существительное');
  assert.match(words[1].id, /^w_/);
});

test('leaderboard summary counts streaks and a stale partner copy reads correctly later', () => {
  const tz = 'UTC';
  const now = Date.UTC(2026, 11, 11, 12);
  const day = (offset, reviews, typedCorrect = reviews) => [dateKeyOffset(offset, now, tz), { reviews, typedCorrect }];
  const daily = Object.fromEntries([
    day(-10, 5), day(-9, 5), day(-8, 5), day(-7, 5), // best streak 4
    day(-1, 25), day(0, 120, 100), // current streak 2, a perfect day and a marathon day
  ]);
  const summary = leaderboardSummary([], {}, daily, now, { timeZone: tz });
  assert.equal(summary.bestStreak, 4);
  assert.equal(summary.streak, 2);
  assert.equal(summary.totalReviews, 165);
  assert.equal(summary.bestDayReviews, 120);
  assert.equal(summary.perfectDays, 1);
  assert.equal(Object.keys(summary.recent).length, 6); // only active days are published

  const today = leaderboardView(summary, now, tz);
  assert.equal(today.reviewsToday, 120);
  assert.equal(today.periods.week.reviews, 145);
  assert.equal(today.periods.month.reviews, 165);
  assert.equal(today.periods.all.reviews, 165);
  assert.equal(today.periods.all.accuracy, 145 / 165);
  assert.ok(today.achievements.includes('marathon'));
  assert.ok(today.achievements.includes('sniper'));
  assert.ok(today.achievements.includes('streak-3'));
  assert.ok(!today.achievements.includes('streak-7'));

  // Read three days later without a new publish: today and the current streak are gone.
  const later = leaderboardView(summary, now + 3 * 86_400_000, tz);
  assert.equal(later.reviewsToday, 0);
  assert.equal(later.streak, 0);
  assert.equal(later.bestStreak, 4);
  assert.equal(later.periods.week.reviews, 145); // both active days are still inside the 7-day window
});

test('leaderboard keeps a year of daily history for the period switch', () => {
  const tz = 'UTC';
  const now = Date.UTC(2026, 11, 11, 12);
  const daily = Object.fromEntries([-400, -364, -200, -20, 0].map((offset) => [dateKeyOffset(offset, now, tz), { reviews: 10, typedCorrect: 5, learned: 1 }]));
  const summary = leaderboardSummary([], {}, daily, now, { timeZone: tz });
  assert.equal(Object.keys(summary.recent).length, 4); // the day 400 days ago only counts in the totals
  const view = leaderboardView(summary, now, tz);
  assert.equal(view.periods.week.reviews, 10);
  assert.equal(view.periods.month.reviews, 20);
  assert.equal(view.periods.year.reviews, 40);
  assert.equal(view.periods.year.learned, 4);
  assert.equal(view.periods.all.reviews, 50);
  assert.equal(view.periods.all.accuracy, 0.5);
});

test('leaderboard activity uses days for short periods and months for long ones', () => {
  const tz = 'UTC';
  const now = Date.UTC(2026, 11, 11, 12);
  const recent = { '2026-12-11': { reviews: 3 }, '2026-12-01': { reviews: 4 }, '2026-01-31': { reviews: 5 }, '2025-12-31': { reviews: 9 } };
  const week = leaderboardActivity({ recent }, 'week', now, tz);
  assert.equal(week.length, 7);
  assert.deepEqual(week.at(-1), { key: '2026-12-11', unit: 'day', reviews: 3 });
  const year = leaderboardActivity({ recent }, 'year', now, tz);
  assert.equal(year.length, 12);
  assert.equal(year[0].key, '2026-01');
  assert.equal(year[0].reviews, 5); // December 2025 is outside the 12 months
  assert.equal(year.at(-1).reviews, 7);
  assert.deepEqual(leaderboardActivity({ recent }, 'all', now, tz), year);
});
