# LP de pré-lançamento · Expo-Dental Brasil 2027

Página única com a contagem regressiva para 25 a 27 de novembro de 2027, um botão de WhatsApp e o cadastro de novidades. Cada cadastro vai para o **Gothamzz Marketing**, na conta da Expo-Dental, como lead de origem "Newsletter".

## Arquivos

- `index.html`: a LP.
- `politica-de-privacidade.html`: a política (LGPD) linkada no formulário e no aviso de cookies.
- `js/config.js`: **número do WhatsApp**, mensagem pronta, datas da contagem e ID do GTM. É o único arquivo a mexer no dia a dia.
- `js/lp.js`: aviso de cookies + GTM, contagem regressiva, WhatsApp e envio do formulário.
- `css/base.css` e `css/lp.css`: visual (vinho + champanhe, Montserrat).
- `server/`: servidor Node/Express. `gothamzz.js` envia o lead assinado (HMAC) e tenta de novo se o Gothamzz não responder; `banco.js` e `cripto.js` só entram em ação se houver `DATABASE_URL`.

## Publicar no Railway

1. Crie um projeto no Railway a partir deste repositório (Deploy from GitHub repo).
2. Em **Variables**, crie `GOTHAMZZ_LEADS_URL`, `GOTHAMZZ_LEADS_SECRET` e `GOTHAMZZ_SITE` (veja `.env.example`).
3. Em **Settings → Networking → Generate Domain**, gere o endereço. Depois, ligue o domínio oficial.
4. No log deve aparecer `[gothamzz] Integração LIGADA`.

Opcional: para guardar também uma cópia no Supabase, crie `DATABASE_URL`, `DATABASE_SCHEMA`, `DATABASE_CA_CERT` e `ENCRYPTION_KEY`. Com isso, o Gothamzz também consegue buscar de novo, pela rota `/api/integracao/leads`, algum cadastro que não tenha chegado na hora.

## Segurança

Cabeçalhos HSTS, CSP, Permissions-Policy, COOP, nosniff e X-Frame-Options; corpo de no máximo 10 KB; limite de 10 envios por minuto por IP; campo-isca contra robôs; o GTM só carrega com o aceite dos cookies. A cada `git push`, o GitHub roda `npm audit` e o gitleaks (`.github/workflows/seguranca.yml`), e o Dependabot avisa quando algum pacote tiver atualização de segurança.

## Testar no computador

```bash
npm install
npm start
```

Abra http://localhost:3000. Sem as variáveis do Gothamzz, o formulário funciona, mas o cadastro não é enviado para lugar nenhum.
