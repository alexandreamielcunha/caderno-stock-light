import assert from "node:assert/strict";
import test from "node:test";
import { extractCsvSessions } from "../server/audace.js";

test("a página de resultados associa o nome da sessão ao CSV", () => {
  const html = `
    <div class="sg-nome"><b>Treino Livre 2</b></div>
    <a class="fbtn" href="../../../arquivos/2026/6a-sl/SL26_6_T2_RES.pdf?v=1">↓ Resultado PDF</a>
    <a class="fbtn" href="../../../arquivos/2026/6a-sl/SL26_6_T2_LAPS_CSV.csv?v=202609251631">↓ Volta a Volta CSV</a>
    <div class="sg-nome"><b>Classifica&#231;&#227;o</b></div>
    <a class="fbtn" href="../../../arquivos/2026/6a-sl/SL26_6_Q_LAPS_CSV.csv?v=1">↓ Volta a Volta CSV</a>`;
  const sessions = extractCsvSessions(html, "https://crono.audacetech.com.br/resultados/2026/brasilia-6-etapa-stock-light-endurance/");
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].name, "Treino Livre 2");
  assert.equal(sessions[0].path, "arquivos/2026/6a-sl/SL26_6_T2_LAPS_CSV.csv");
  assert.equal(sessions[1].name, "Classificação");
});
