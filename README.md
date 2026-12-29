# Caderno de testes · Stock Car Light

Caderno de pista da AC7-RKL para a Stock Light. Cada saída guarda o setup inicial (com que o carro sai do box), o setup final (pressão e temperatura na volta) e as voltas em três trechos. O caderno fica no navegador (cache e fila de envio) e sincroniza com o servidor, então o celular e o computador mostram o mesmo caderno. O servidor também busca a cronometragem.

## Rodar

```bash
node server/index.js
```

Abra http://localhost:8787 . Node 20 ou mais novo. Dependência do servidor: `pg` (só para a sincronização).

```bash
npm test
```

## Cronometragem

- **Ao vivo:** API pública da Griiip em `https://insights.griiip.com`. A página `live.audacetech.com.br/series/275` é a Stock Car Pro. A Stock Light é a série **276**, subserie desse domínio. O servidor lê o bootstrap (`/api/v2/public/live/session/{id}/bootstrap`) e o pit-out a cada 3 segundos e acumula os trechos em `data/live/`. O navegador pede o resultado a cada 4 segundos enquanto “Acompanhar ao vivo” está ligado.
- **Arquivo:** CSV “Volta a Volta” publicado em `crono.audacetech.com.br`. As colunas `S1 Tm`, `S2 Tm` e `S3 Tm` são os três trechos.
- **Demonstração:** o treino 2 da etapa de Brasília 2026, gravado em `fixtures/brasilia-t2-laps.csv`. “Simular ao vivo” solta uma volta a cada 4 segundos.

Uma volta entra na tabela quando os três trechos existem. Volta sem trecho, volta de box ou volta bem mais lenta que a mediana fecha a saída e fica fora da tabela. A mesma volta não entra de novo: a chave é sessão + carro + número. Volta apagada no caderno continua apagada.

O setup não é preenchido pela cronometragem.

## Setup

O bloco que já existia é o **Setup inicial**. Antes dos pneus ficam **Set** (qual jogo está no carro) e **Voltas** (quantas voltas aquele jogo já tem). Saída nova copia o Set e, se o jogo for o mesmo, preenche Voltas com o valor anterior mais as voltas da saída que acabou. O restante do acerto também é copiado da saída anterior. A altura e a convergência do setup inicial são por canto (dianteira e traseira, esquerda e direita). Caderno antigo, com só dianteira e traseira, copia o valor para os dois lados. O bloco de peso tem os quatro cantos (kg), o Cross calculado ((DD + TE) / soma × 100; 50,0% é equilibrado), o peso do piloto e o peso total (carro + piloto). O **Setup final** começa vazio e guarda as quatro pressões de chegada, com o Δ contra a saída, e a temperatura de cada pneu em °C. Caderno antigo, guardado em `slt1`, ganha o final vazio sem perder volta nem acerto.

## Sincronização entre aparelhos

- **Armazenamento:** Postgres (`DATABASE_URL`). O disco do serviço grátis da Render é apagado quando o serviço dorme, então não serve. Tabelas criadas sozinhas no primeiro uso. Com `NEON_DATABASE_URL` definida, o serviço copia o banco atual para o Neon uma vez, confere a cópia e passa a gravar só no Neon. `DATABASE_URL` permanece como caminho de volta.
- **Chave da equipe:** `SYNC_KEY` (variável de ambiente, nunca no repositório). Abra uma vez `https://SEU-APP/?k=CHAVE`: o app guarda a chave no aparelho e tira ela do endereço. Sem chave o caderno funciona só neste aparelho e mostra “não sincronizado”. `POST /api/sync` recusa pedido sem chave válida (401).
- **Modelo:** cada saída é um registro com `id` estável e `updatedAt`; exclusões viram tombstones; as voltas apagadas (`hiddenKeys`) viram um registro de metadados. Fusão por registro, o último a escrever vence. Sincroniza ao abrir, ao salvar (com atraso de 1,5 s), ao voltar o foco e a cada 15 s. Sem rede, o localStorage guarda tudo e o envio acontece quando a rede volta.
- **Primeira conexão:** o aparelho sobe as saídas que já tinha e junta com as do servidor. Saída vazia criada sozinha não sobe e some quando chegam dados reais.
- **Captura ao vivo:** a captura da Griiip (`data/live`) também é guardada no Postgres, para um reinício ou novo deploy não perder trechos já vistos. Ela só roda enquanto alguma página pede dados.

## Publicar

O navegador não consegue ler a Griiip nem a Audace: as duas respostas não trazem `Access-Control-Allow-Origin`. Por isso o app precisa de um processo Node no ar.

Não há conta de hospedagem ligada a este ambiente. Para ter a URL pública:

1. Publique este repositório (Origin ou GitHub).
2. Crie um serviço web com Node 22.
   - Build: `npm ci --omit=dev`
   - Comando de início: `node server/index.js`
   - A porta é a variável `PORT` (já lida pelo servidor).
   - Variáveis: `DATABASE_URL` (Postgres) e `SYNC_KEY` (chave da equipe). O `render.yaml` descreve tudo isso. `NEON_DATABASE_URL` é opcional: use a connection string **direta** do Neon (host sem `-pooler`). Sem ela, o serviço segue no `DATABASE_URL`.
3. Abra a URL do serviço no celular, na pista.

Há `Dockerfile` e `Procfile` para Render, Railway, Fly ou um VPS.

### Troca para o Neon

1. Publique o código com `NEON_DATABASE_URL` ainda vazia: o serviço continua no Postgres da Render. `DATABASE_URL` já está no serviço e o Blueprint não a sobrescreve (`sync: false`).
2. No painel da Render, crie `NEON_DATABASE_URL` com a connection string **direta** do Neon (sem `-pooler`) e reinicie o serviço.
3. No boot, o processo confirma o marcador no Neon (com novas tentativas se a rede falhar). Sem marcador, copia todas as tabelas, confere contagens e conteúdo e grava o marcador. Os logs mostram as contagens. `GET /api/health` passa a incluir `"backend":"neon"`.
4. Fallback ao Render só acontece se o Neon respondeu, o marcador ainda não existe e a cópia falhou. Se o Neon não puder ser lido, o boot falha em vez de servir o banco antigo.
5. Não apague `DATABASE_URL`. Para voltar à Render **antes** de novas escritas no Neon, remova `NEON_DATABASE_URL` e reinicie. Escritas feitas só no Neon depois da troca não voltam sozinhas para a Render.
6. Depois de confirmar `"backend":"neon"`, tire `caderno-stock-light-db` do `render.yaml` e sincronize o Blueprint **antes** de apagar o banco no painel. Se o banco for apagado enquanto ainda estiver no YAML, o próximo sync o recria vazio.

## Campeonato ao vivo

Página pública `/campeonato` (somente leitura): lê a ordem da corrida na cronometragem (Griiip, séries 276) a cada 5 s e mostra o campeonato se a prova acabasse agora: posição, piloto, pontos da etapa, total final (após descartes), ganho ou perda de posição e distância para o líder e para o da frente. Os carros da RKL (#17, #98, #63, #14 e #28) ficam em destaque. Também mostra as provas travadas e o mapeamento carro a carro. A pontuação por equipes não é usada.

- **Base:** `server/campeonato-base.json`, gerada da planilha “Pontuacao 2026” (pontos antes da etapa e a tabela de pontos até o 20º).
- **Regras:** Art. 5.22 (pontos por posição; P3 tem tabela própria), Art. 5.23 (descarta as duas piores; Endurance, P2 e P3 da última etapa não entram), Art. 5.25 (desempate), Art. 5.26 (75% das voltas do vencedor) e Arts. 4.4, 4.5 e 4.6 (convidados e substitutos não pontuam).
- **Mapeamento:** pelo número do carro; se o número difere, pelo sobrenome e a inicial (ex.: #1 G.Koenigkan na cronometragem é o #7 da planilha). Carro fora da planilha entra com 0 ponto antes da etapa.
- **Travar resultado:** com a chave da equipe (mesmo link `?k=` do caderno), o painel “Travar resultado” grava a ordem de chegada da prova no Postgres (tabela `champ`). A próxima prova começa dos totais com as provas travadas. A ordem pode ser ajustada antes de travar (punições). `POST /api/campeonato/lock`, `/unlock` e `/settings` exigem `x-sync-key` (401 sem chave).
- **Planilha:** `/api/campeonato.xlsx?race=N` devolve o .xlsx no formato da planilha: provas travadas em 17a/18a/19a, a prova ao vivo em POSIÇÃO CORRIDA, tabela de pontos até o 20º e fórmulas Y, AB, AC e AH preservadas (o Excel recalcula ao abrir).

### Modo teste do campeonato (treino como P1)

Para conferir a captura das posições antes das provas, a P1 do `/campeonato` pode ler um **treino** (por padrão o “2º Treino” da etapa, o TL2) e pontuar como se fosse a Corrida 1. Com o teste ligado a página mostra o aviso **MODO TESTE**, a aba P1 fica marcada “TESTE”, o `.xlsx` baixa como `TESTE-campeonato-stock-light-2026.xlsx` e a regra dos 75% não é aplicada. P2 e P3 continuam lendo as provas reais.

- **Fica ligado sozinho** (sem registro no banco) até 30 min antes da largada da P1 real (sáb 14:08 → 13:38 BRT) e, de qualquer forma, até a trava de segurança de 12/12 13:30 BRT. Depois disso a P1 volta sozinha para a prova real.
- **Nada do teste toca nas provas reais:** “Travar” a P1 durante o teste grava só em `champ.testlocks`; a trava real (`champ.locks`) não é lida nem escrita para a P1. Se a P1 real já estiver travada, o teste não liga (409).
- **Trocar o treino:** painel “Modo teste” (link `?k=` da equipe) → escolha o treino → “Ligar / trocar treino”, ou `POST /api/campeonato/test` com `{"on":true,"sessionId":20362}` e o cabeçalho `x-sync-key`.
- **Zerar e desligar (reset completo):** painel → “Desligar e zerar teste”, ou `POST /api/campeonato/test` com `{"on":false}`. Isso apaga a trava de teste e grava `{on:false}`; a P1 passa a usar a prova real. “Zerar trava de teste” (`{"reset":true}`) só apaga a trava de teste e mantém o teste ligado.
- **Desligar por configuração:** variável de ambiente `CAMPEONATO_TESTE=off` no Render (precisa de novo deploy) desliga o modo teste de vez, mesmo que alguém tente ligar.
