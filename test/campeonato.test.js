import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { RKL, computeChampionship, mapCar, nameCompatible, pointsFor, raceResults, smallestSum } from "../lib/campeonato.js";
import { BASE } from "../server/campeonato.js";
import { blankState, mergeWindow, rankingFromState } from "../server/normalize.js";

const fixture = JSON.parse(await readFile(new URL("../fixtures/griiip-ranks-20348.json", import.meta.url), "utf8"));
const rankingOf = () => rankingFromState(mergeWindow(blankState(), fixture));

test("tabela de pontos do Art. 5.22 até o 20º, P3 diferente e zero depois", () => {
  assert.equal(pointsFor(BASE, 1, 1), 30);
  assert.equal(pointsFor(BASE, 2, 2), 26);
  assert.equal(pointsFor(BASE, 3, 1), 24);
  assert.equal(pointsFor(BASE, 3, 4), 17);
  assert.equal(pointsFor(BASE, 1, 20), 1);
  assert.equal(pointsFor(BASE, 1, 21), 0);
  assert.equal(pointsFor(BASE, 1, 0), 0);
  assert.equal(BASE.table[1].length, 20);
});

test("a planilha-base tem 21 pilotos, 6 equipes e a pontuação final bate com a da planilha", () => {
  assert.equal(BASE.drivers.length, 21);
  assert.equal(BASE.teams.length, 6);
  const cs = computeChampionship({ base: BASE });
  const top = cs.rows.slice(0, 5).map((r) => [r.number, r.final]);
  assert.deepEqual(top, [["7", 398], ["98", 282], ["218", 261], ["77", 256], ["33", 252]]);
  const berlanda = cs.rows.find((r) => r.number === "17");
  assert.equal(berlanda.final, 153);
  assert.equal(cs.rows.find((r) => r.number === "63").final, 239);
  assert.deepEqual(cs.rows.map((r) => r.delta).filter((d) => d !== 0), []);
});

test("nomes da Griiip batem com a planilha (sobrenome e inicial)", () => {
  assert.equal(nameCompatible("G.Koenigkan", "GABRIEL KOENIGKAN"), true);
  assert.equal(nameCompatible("K. Magno", "KAKA MAGNO"), true);
  assert.equal(nameCompatible("E.Nienkotter", "ENZO NIENKOTTER"), true);
  assert.equal(nameCompatible("C.GOMES", "CARLOS GOMES"), true);
  assert.equal(nameCompatible("C. SG", "CARLOS GOMES"), false);
  assert.equal(nameCompatible("", "QUALQUER"), true);
});

test("mapeia pelo número e, quando o número difere, pelo nome; o resto vira extra", () => {
  assert.deepEqual(mapCar(BASE, { number: "17", name: "J.Berlanda" }).key, "17");
  const koenigkan = mapCar(BASE, { number: "1", name: "G.Koenigkan" });
  assert.equal(koenigkan.key, "7");
  assert.equal(koenigkan.kind, "nome");
  assert.equal(mapCar(BASE, { number: "25", name: "K. Magno" }).key, "26");
  const guest = mapCar(BASE, { number: "28", name: "C. SG" });
  assert.equal(guest.kind, "extra");
  assert.equal(guest.key, "x:28");
  assert.equal(mapCar(BASE, { number: "52", name: "Outro Nome" }).kind, "conflito");
  assert.equal(mapCar(BASE, { number: "99", name: "", }).key, "99");
  assert.equal(mapCar(BASE, { number: "1", name: "X", }, { 1: "7" }).kind, "alias");
});

test("captura real da Griiip (sessão 20348): posições, voltas e mapeamento", () => {
  const r = rankingOf();
  assert.equal(r.cars.length, 14);
  assert.deepEqual(r.cars.slice(0, 3).map((c) => c.number), ["33", "15", "116"]);
  const results = raceResults(BASE, r.cars, { race: 1, winnerLaps: r.winnerLaps, lapsReliable: false });
  const by = Object.fromEntries(results.map((x) => [x.number, x]));
  assert.equal(by["33"].points, 30);
  assert.equal(by["15"].points, 26);
  assert.equal(by["116"].points, 22);
  assert.equal(by["63"].position, 5);
  assert.equal(by["63"].points, 17);
  assert.equal(by["1"].key, "7"); // Koenigkan, número 1 na cronometragem
  assert.equal(by["28"].key, "x:28");
  assert.equal(by["28"].points, 12); // 9º
  assert.equal(by["80"].points, 7); // 14º
});

test("projeção: pontos da prova entram no total, P1 entra nos descartes, P2/P3 não", () => {
  const cars = [{ number: "17", name: "J.Berlanda", position: 1, laps: 10 }, { number: "7", name: "G.Koenigkan", position: 2, laps: 10 }];
  const live1 = { race: 1, results: raceResults(BASE, cars, { race: 1 }) };
  const cs1 = computeChampionship({ base: BASE, live: live1 });
  const ber = cs1.rows.find((r) => r.number === "17");
  // Berlanda: antes 153 (descartes 0+0); P1 = 30 -> total 183; descartes continuam 0 e 0
  assert.equal(ber.total, 183);
  assert.equal(ber.discards, 0);
  assert.equal(ber.final, 183);
  const koen = cs1.rows.find((r) => r.number === "7");
  assert.equal(koen.total, 418 + 26);
  assert.equal(koen.discards, 7 + 13); // P1 (26) não é uma das duas piores
  const live2 = { race: 2, results: raceResults(BASE, cars, { race: 2 }) };
  const cs2 = computeChampionship({ base: BASE, live: live2 });
  assert.equal(cs2.rows.find((r) => r.number === "7").discards, 20);
  assert.equal(cs2.rows.find((r) => r.number === "17").roundPts, 30);
});

test("a P1 baixa vira descarte (Art. 5.23) quando está entre as duas piores", () => {
  const cars = [{ number: "7", name: "G.Koenigkan", position: 18, laps: 10 }, { number: "17", name: "J.Berlanda", position: 1, laps: 10 }];
  const live = { race: 1, results: raceResults(BASE, cars, { race: 1 }) };
  const cs = computeChampionship({ base: BASE, live });
  const koen = cs.rows.find((r) => r.number === "7");
  // P1 = 3 pontos (18º): descarta 3 e 7 em vez de 7 e 13
  assert.equal(koen.total, 418 + 3);
  assert.equal(koen.discards, 3 + 7);
  assert.equal(koen.final, 421 - 10);
});

test("provas travadas somam e a ao vivo se junta; ganho de posição e diferença de pontos", () => {
  const p1 = raceResults(BASE, [{ number: "17", name: "J.Berlanda", position: 1, laps: 10 }, { number: "63", name: "L.Trombini", position: 2, laps: 10 }], { race: 1 });
  const locks = { 1: { results: p1 } };
  const live = { race: 2, results: raceResults(BASE, [{ number: "63", name: "L.Trombini", position: 1, laps: 10 }, { number: "17", name: "J.Berlanda", position: 2, laps: 10 }], { race: 2 }) };
  const cs = computeChampionship({ base: BASE, locks, live });
  const ber = cs.rows.find((r) => r.number === "17");
  assert.equal(ber.race[1], 30);
  assert.equal(ber.race[2], 26);
  assert.equal(ber.race[3], null);
  assert.equal(ber.roundPts, 56);
  assert.equal(ber.total, 153 + 56);
  assert.equal(cs.sources[1], "travada");
  assert.equal(cs.sources[2], "ao vivo");
  const tro = cs.rows.find((r) => r.number === "63");
  assert.equal(tro.roundPts, 26 + 30);
  assert.ok(tro.delta >= 0);
  assert.equal(cs.rows[0].gapLeader, 0);
  assert.equal(cs.rows[1].gapAhead, cs.rows[0].final - cs.rows[1].final);
});

test("regra dos 75%: quem fica abaixo não pontua; só vale com captura confiável", () => {
  const cars = [
    { number: "33", name: "V.Tieri", position: 1, laps: 20 },
    { number: "63", name: "L.Trombini", position: 2, laps: 19 },
    { number: "17", name: "J.Berlanda", position: 3, laps: 14 },
    { number: "14", name: "E.Nienkotter", position: 4, laps: 15 },
  ];
  const strict = raceResults(BASE, cars, { race: 1, winnerLaps: 20, lapsReliable: true });
  assert.equal(strict.find((r) => r.number === "17").points, 0); // 14 < 15
  assert.equal(strict.find((r) => r.number === "17").scores, false);
  assert.equal(strict.find((r) => r.number === "14").points, 19); // 15 = 75%
  const loose = raceResults(BASE, cars, { race: 1, winnerLaps: 20, lapsReliable: false });
  assert.equal(loose.find((r) => r.number === "17").points, 22);
});

test("não pontuam: zero ponto e, com shift, os demais sobem", () => {
  const cars = [{ number: "28", name: "C. SG", position: 1, laps: 10 }, { number: "63", name: "L.Trombini", position: 2, laps: 10 }, { number: "17", name: "J.Berlanda", position: 3, laps: 10 }];
  const plain = raceResults(BASE, cars, { race: 1, noScore: ["28"] });
  assert.deepEqual(plain.map((r) => r.points), [0, 26, 22]);
  const shifted = raceResults(BASE, cars, { race: 1, noScore: ["28"], shift: true });
  assert.deepEqual(shifted.map((r) => r.points), [0, 30, 26]);
});

test("extras (fora da planilha) entram com 0 antes da etapa", () => {
  const res = raceResults(BASE, [{ number: "28", name: "C. SG", position: 1, laps: 10 }], { race: 3 });
  const cs = computeChampionship({ base: BASE, live: { race: 3, results: res } });
  const x = cs.rows.find((r) => r.key === "x:28");
  assert.equal(x.extra, true);
  assert.equal(x.before, 0);
  assert.equal(x.total, 24);
  assert.equal(x.rkl, true);
  assert.equal(cs.rows.length, 22);
});

test("desempate: mesmos pontos, decide pontos sem descartes e depois as vitórias da etapa", () => {
  // dois pilotos com os mesmos pontos finais e totais: quem venceu na etapa fica na frente
  const base = { table: BASE.table, teams: [], drivers: [
    { number: "1", name: "A A", row: 3, rounds: [10, 10, ...Array(13).fill(10), 0, 0] },
    { number: "2", name: "B B", row: 4, rounds: [10, 10, ...Array(13).fill(10), 0, 0] },
  ] };
  const results = [{ key: "2", number: "2", name: "B B", position: 1, points: 30 }, { key: "1", number: "1", name: "A A", position: 2, points: 30 }];
  const cs = computeChampionship({ base, locks: { 1: { results } } });
  assert.equal(cs.rows[0].key, "2");
  assert.equal(smallestSum([5, 1, 9, 3]), 4);
});

test("equipes: soma da etapa dos dois carros definidos na planilha", () => {
  const res = raceResults(BASE, [{ number: "7", name: "G.Koenigkan", position: 1, laps: 5 }, { number: "12", name: "F.Filho", position: 3, laps: 5 }], { race: 1 });
  const cs = computeChampionship({ base: BASE, live: { race: 1, results: res }, teamsBefore: { SG28: 100 } });
  const sg28 = cs.teams.find((t) => t.name === "SG28");
  assert.equal(sg28.racePts, 30 + 22);
  assert.equal(sg28.total, 152);
  assert.equal(sg28.rank, 1);
});

test("carros da RKL em destaque", () => {
  assert.deepEqual(RKL, ["17", "98", "63", "14", "28", "52"]);
});
