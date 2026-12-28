# Demo local para pitch

Início rápido (Docker aberto e dependências do projeto instaladas): `npm run pitch:quick`.
Abra http://localhost:3200/login e entre com **demo@escritoriomodelo.test** / **DemoSenha2026!**.
O terminal deve permanecer aberto. O primeiro acesso pode levar alguns segundos para compilar.

A demo usa um banco exclusivo `legalos_pitch_demo`, porta 5439, e uma cópia temporária do código sem arquivos .env. Dados e contatos são fictícios. Não configure credenciais reais nem envie mensagens para esses contatos. Integrações externas e respostas de IA ao vivo não fazem parte deste roteiro.

## Roteiro de 3 minutos

1. Processos: abra “Reclamação trabalhista — horas extras e reflexos” e mostre a centralização do caso.
2. Clientes: procure Marcos Vinícius Paiva.
3. Tarefas: mostre responsáveis, prioridade e “Preparar réplica à contestação”.
4. Financeiro: mostre os honorários e vencimentos de exemplo.
5. Agenda: mostre a organização dos compromissos.

Fala sugerida: “O LegalOS reúne o trabalho do escritório: clientes, casos, tarefas, agenda e financeiro. Nesta demonstração, todos os dados são fictícios.”

## Teste e capturas

Com a demo aberta, execute `npm run pitch:test`. Se faltar navegador, execute `npx playwright install chromium` uma vez. O teste faz login, percorre cinco telas e verifica conteúdo. Capturas e vídeo ficam no relatório: `npm run pitch:report`.

## Ambiente completo em contêineres

Encerre o servidor rápido com Ctrl+C antes de executar `npm run pitch:up`. O primeiro build precisa baixar dependências. Para parar: `npm run pitch:down` (preserva o banco).

Para começar uma apresentação do zero, encerre o servidor e execute `docker compose -f compose.pitch.yml down -v`, depois inicie novamente. Esse comando apaga somente os volumes da demo, incluindo alterações feitas durante o pitch. Não use para interromper uma apresentação que deseja preservar.
