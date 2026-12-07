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

- **Armazenamento:** Postgres (`DATABASE_URL`). O disco do serviço grátis da Render é apagado quando o serviço dorme, então não serve. Tabelas criadas sozinhas no primeiro uso.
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
   - Variáveis: `DATABASE_URL` (Postgres) e `SYNC_KEY` (chave da equipe). O `render.yaml` descreve tudo isso.
3. Abra a URL do serviço no celular, na pista.

Há `Dockerfile` e `Procfile` para Render, Railway, Fly ou um VPS.
