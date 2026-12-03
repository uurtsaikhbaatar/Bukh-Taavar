import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ageFromBirthDate,
  DEFAULT_K,
  isTitle,
  PREDICT_WEIGHTS,
  predictProbability,
  BASE_RATING,
  fastK,
  seedRating,
  titleFromCode,
  titleInfo,
  titleLabel,
  titleRank,
  TITLES,
  updateFast,
  updateRatings,
  winProbability,
} from './rating.ts';

const close = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

test('winProbability: тэнцүү = 0.5, монотон, тэгш хэм', () => {
  close(winProbability(1800, 1800), 0.5);
  close(winProbability(2000, 1600), 1 / (1 + Math.pow(10, -1)));
  close(winProbability(2000, 1600) + winProbability(1600, 2000), 1);
  assert.ok(winProbability(2200, 1500) > winProbability(2100, 1500));
  // devjee-ийн бодит жишээ: 2345 vs 2174 → 0.728
  close(winProbability(2345, 2174), 0.728, 0.001);
});

test('predictProbability: тойргийн даваанд рейтингийн зөрүүнд илүү итгэнэ, тэгш хэм хэвээр', () => {
  // z = (DR + RR)·Δ/400 — зөвхөн рейтинг
  close(predictProbability({ rating: 2000 }, { rating: 1600 }, { roundRobin: true }), 1 / (1 + Math.exp(-(PREDICT_WEIGHTS.dr + PREDICT_WEIGHTS.roundRobin))));
  const fav = predictProbability({ rating: 1900, games: 40 }, { rating: 1700, games: 12 }, { roundRobin: true });
  assert.ok(fav > predictProbability({ rating: 1900, games: 40 }, { rating: 1700, games: 12 }), 'фаворитын магадлал өснө');
  close(fav + predictProbability({ rating: 1700, games: 12 }, { rating: 1900, games: 40 }, { roundRobin: true }), 1);
  // Тэнцүү рейтинг → налуу нөлөөлөхгүй
  close(predictProbability({ rating: 1800 }, { rating: 1800 }, { roundRobin: true }), 0.5);
});

test('predictProbability: калибровкдсон таамаг — тэгш хэм, туршлага/амралтын нөлөө, дутуу мэдээлэл', () => {
  // Тэнцүү талууд → 0.5; тэгш хэм
  close(predictProbability({ rating: 1800 }, { rating: 1800 }), 0.5);
  close(predictProbability({ rating: 2000, games: 50, daysSinceLast: 10 }, { rating: 1700, games: 8, daysSinceLast: 400 }) + predictProbability({ rating: 1700, games: 8, daysSinceLast: 400 }, { rating: 2000, games: 50, daysSinceLast: 10 }), 1);
  // Зөвхөн рейтинг: z = DR·Δ/400
  close(predictProbability({ rating: 2000 }, { rating: 1600 }), 1 / (1 + Math.exp(-PREDICT_WEIGHTS.dr)));
  // Туршлага их нь давуу (ижил рейтингтэй)
  assert.ok(predictProbability({ rating: 1800, games: 100 }, { rating: 1800, games: 5 }) > 0.5);
  // Удаан завсарласан нь сул (ижил рейтинг, ижил туршлага)
  assert.ok(predictProbability({ rating: 1800, games: 30, daysSinceLast: 700 }, { rating: 1800, games: 30, daysSinceLast: 7 }) < 0.5);
  // Амралтын гишүүн 3 жилээс цааш өсөхгүй (cap)
  close(
    predictProbability({ rating: 1800, games: 30, daysSinceLast: 2000 }, { rating: 1800, games: 30, daysSinceLast: 7 }),
    predictProbability({ rating: 1800, games: 30, daysSinceLast: 1095 }, { rating: 1800, games: 30, daysSinceLast: 7 }),
  );
  // Нэг талын мэдээлэл дутуу → тухайн гишүүн тооцогдохгүй (зөвхөн рейтинг)
  close(predictProbability({ rating: 2000, games: 50 }, { rating: 1600 }), predictProbability({ rating: 2000 }, { rating: 1600 }));
  // Калибровк 400-аас хурц биш — DR < ln10 (архивын хэмжилт), гэхдээ монотон
  assert.ok(predictProbability({ rating: 2200 }, { rating: 1500 }) > predictProbability({ rating: 2100 }, { rating: 1500 }));
});

test('updateRatings: K=32, тэг нийлбэр, devjee-ийн бодит хостой тохирно', () => {
  assert.equal(DEFAULT_K, 32);
  // 2026-07-10: 2345.08 vs 2174 → давсан → +8.70 / −8.70
  const [a, b] = updateRatings(2345.079, 2174.0, true);
  close(a - 2345.079, 8.7, 0.05);
  close(a + b, 2345.079 + 2174.0, 1e-9);
  // Алдвал том хасагдана
  const [c, d] = updateRatings(2158, 1738, false);
  close(2158 - c, 29.37, 0.05);
  close(d - 1738, 29.37, 0.05);
  // Өөр K
  const [e] = updateRatings(1500, 1500, true, 40);
  close(e, 1520);
});

test('цолын код ↔ цол, суурь рейтинг эрэмбэтэй', () => {
  assert.equal(TITLES.length, 22);
  assert.equal(titleFromCode(21), 'дархан_аварга');
  assert.equal(titleFromCode('20'), 'даян_аварга');
  assert.equal(titleFromCode(4), 'сумын_заан');
  assert.equal(titleFromCode(1), 'залуу_бөх');
  assert.equal(titleFromCode(99), 'цолгүй');
  assert.equal(titleFromCode(null), 'цолгүй');
  assert.equal(titleFromCode(undefined), 'цолгүй');
  assert.equal(titleLabel('улсын_арслан'), 'Улсын арслан');
  assert.equal(titleInfo('дархан_аварга').short, 'дар.а');
  assert.ok(isTitle('улсын_начин'));
  assert.ok(!isTitle('хаан'));
  // Суурь = архивын Elo-гийн эхлэл (1300); зөвхөн цэргийн/аймаг/улсын цолтой шинэ бөхөд нэмэгдэл
  assert.equal(BASE_RATING, 1300);
  assert.equal(seedRating('цолгүй'), 1300);
  assert.equal(seedRating('залуу_бөх'), 1300);
  assert.equal(seedRating('сумын_заан'), 1300);
  assert.equal(seedRating('цэргийн_начин'), 1420);
  assert.equal(seedRating('аймгийн_начин'), 1450);
  assert.equal(seedRating('дархан_аварга'), 1450);
  for (let i = 1; i < TITLES.length; i++) {
    // түвшин өсөхөд суурь буурахгүй (цэргийн 5–8 ба аймгийн 9–12 зэрэгцээ шатлал)
    if (TITLES[i]!.level === TITLES[i - 1]!.level) assert.equal(TITLES[i]!.seed, TITLES[i - 1]!.seed);
  }
  assert.ok(titleRank('улсын_гарьд') > titleRank('улсын_заан'));
  // Улсын цолтны кодууд devjee-тэй ижил дараалалтай
  const uls = TITLES.filter((t) => t.level === 'uls').map((t) => t.code);
  assert.deepEqual(uls, [13, 14, 15, 16, 17, 18, 19, 20, 21]);
});

test('таамгийн загвар v4: хожуу даваа, аймгийн наадам, туршлагын хэлбэр, нас, таамгийн рейтинг', () => {
  const a = { rating: 2000 };
  const b = { rating: 1800 };
  const p2 = predictProbability(a, b, { round: 2 });
  close(predictProbability(a, b, { round: 1 }), p2); // 1-р давааны тусдаа налуу v4-т байхгүй
  close(predictProbability(a, b), p2);
  assert.ok(predictProbability(a, b, { round: 5 }) < p2, 'хожуу даваанд фаворит бага найдвартай');
  assert.ok(predictProbability(a, b, { round: 2, local: true }) < p2, 'аймгийн баяр наадамд фаворит бага найдвартай');
  // Туршлага: эхний хэдэн барилдаан хамгийн их жинтэй (0→5 > 50→500), тэгш хэмтэй
  const vs = (g: number) => predictProbability({ rating: 1500, games: g }, { rating: 1500, games: 100 });
  assert.ok(vs(1) < vs(5) && vs(5) < vs(50) && vs(50) < 0.5);
  const logit = (p: number) => Math.log(p / (1 - p));
  assert.ok(logit(vs(5)) - logit(vs(1)) > logit(vs(500)) - logit(vs(50)));
  close(predictProbability({ rating: 1500, games: 3 }, { rating: 1600, games: 80 }) + predictProbability({ rating: 1600, games: 80 }, { rating: 1500, games: 3 }), 1);
  // Хурдан рейтинг байвал түүгээр
  close(predictProbability({ rating: 1500, fast: 2000 }, { rating: 1900, fast: 1800 }), predictProbability(a, b));
  // Ижил рейтингтэй бол залуу нь давуу; тэгш хэм (нас, контексттой)
  const young = { rating: 1900, age: 22 };
  const old = { rating: 1900, age: 34 };
  assert.ok(predictProbability(young, old) > 0.5);
  close(predictProbability(young, old, { round: 5, local: true }) + predictProbability(old, young, { round: 5, local: true }), 1);
  // Нэг талын нас мэдэгдэхгүй бол насны гишүүнгүй
  close(predictProbability({ rating: 1900, age: 22 }, { rating: 1900 }), 0.5);
});

test('ageFromBirthDate: мэдэгдэхгүйн тэмдэг, хязгаар', () => {
  const at = Date.parse('2026-10-03');
  assert.equal(ageFromBirthDate(undefined, at), undefined);
  assert.equal(ageFromBirthDate('1900-01-01', at), undefined);
  assert.equal(ageFromBirthDate('2020-01-01', at), undefined, '14-өөс залуу');
  assert.equal(ageFromBirthDate('1940-01-01', at), undefined, '65-аас ахмад');
  const age = ageFromBirthDate('1996-10-03', at)!;
  assert.ok(Math.abs(age - 30) < 0.01);
});

test('таамгийн рейтингийн K: шинэ бөх хурдан сурна, туршлагатай бөх devjee-ийн K=32 руу дөхнө', () => {
  close(fastK(0), 128);
  close(fastK(undefined), 128);
  close(fastK(20), 80);
  close(fastK(180), 41.6);
  assert.ok(fastK(100_000) < 32.1 && fastK(100_000) > 32);
  for (let g = 0; g < 500; g += 7) assert.ok(fastK(g) > fastK(g + 7), 'туршлага нэмэгдэхэд K буурна');
  // Шинэ бөх (0 барилдаан) туршлагатайг (200) давбал: шинэ нь их өснө, туршлагатай нь бага буурна
  const e = winProbability(1300, 1700);
  const [n, v] = updateFast(1300, 1700, true, 0, 200);
  close(n, 1300 + fastK(0) * (1 - e));
  close(v, 1700 - fastK(200) * (1 - e));
  assert.ok(n - 1300 > 1700 - v, 'тэг нийлбэр биш');
  // Ижил туршлагатай бол тэг нийлбэр
  const [x, y] = updateFast(1500, 1500, false, 30, 30);
  close(x + y, 3000);
});
