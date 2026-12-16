/* ============================================================
   INTEGRAÇÃO DE CADASTROS COM O GOTHAMZZ MARKETING
   (mesmo código e mesmo contrato do site da Expo-Hospital Brasil)

   O QUE FAZ:
   1) ENVIO NA HORA (push): todo cadastro novo (Seja um expositor,
      Ebook comercial, Contato, Newsletter) é enviado para o
      Gothamzz Marketing assim que é salvo aqui. O Gothamzz guarda,
      mostra o relatório e manda o e-mail de aviso para a equipe.
   2) SINCRONIZAÇÃO (pull): GET /api/integracao/leads devolve os
      cadastros a partir de uma data. O Gothamzz usa essa rota para
      importar os cadastros antigos e para buscar qualquer um que
      tenha falhado no envio na hora (servidor fora do ar etc.).

   COMO ATIVAR (Railway → serviço do site → Variables), com os
   valores da tela Sites & CMS → Expo-Dental → Configurações →
   Integrações → Cadastros do site, no Gothamzz:
     GOTHAMZZ_LEADS_URL    = URL de recebimento deste site
     GOTHAMZZ_LEADS_SECRET = chave secreta deste site (cada site
                             tem a sua; NÃO use a da Expo-Hospital)
     GOTHAMZZ_SITE         = slug do site no Gothamzz
   Sem GOTHAMZZ_LEADS_URL o envio fica desligado; sem
   GOTHAMZZ_LEADS_SECRET a rota de sincronização responde 503.
   Nada disso atrasa ou derruba o formulário do visitante.

   SEGURANÇA:
   - Envio assinado com HMAC-SHA256: cabeçalhos
       X-Gothamzz-Timestamp: <segundos desde 1970>
       X-Gothamzz-Assinatura: sha256=<hex de HMAC(secret, timestamp + "." + corpo)>
     O Gothamzz recalcula e recusa se não bater ou se o timestamp
     tiver mais de 5 minutos.
   - Sincronização exige "Authorization: Bearer <GOTHAMZZ_LEADS_SECRET>"
     (comparação em tempo constante), não fica em cache e tem limite
     de requisições.
   - Cada cadastro tem um id_externo (UUID) fixo: o Gothamzz usa esse
     id para não duplicar quando receber o mesmo cadastro duas vezes.
============================================================ */
const crypto = require("crypto");
const express = require("express");

const TIMEOUT_MS = 8000;
const ESPERAS_REENVIO_MS = [0, 5000, 30000]; // 3 tentativas: na hora, +5s, +30s
const LIMITE_PADRAO = 200;
const LIMITE_MAXIMO = 500;

function config() {
  return {
    url: process.env.GOTHAMZZ_LEADS_URL || "",
    segredo: process.env.GOTHAMZZ_LEADS_SECRET || "",
    site: process.env.GOTHAMZZ_SITE || "",
  };
}

/** Mostra no log do Railway, ao subir, se a integração está ligada (sem mostrar a chave). */
function registrarEstado() {
  const { url, segredo, site } = config();
  if (url && segredo) console.log(`[gothamzz] Integração LIGADA (site: ${site || "sem GOTHAMZZ_SITE"})`);
  if (segredo && segredo.length < 32) {
    console.warn("[gothamzz] AVISO: GOTHAMZZ_LEADS_SECRET tem menos de 32 caracteres. Gere uma chave nova no Gothamzz.");
  }
  if (url && !/^https:\/\//i.test(url)) {
    console.warn("[gothamzz] AVISO: GOTHAMZZ_LEADS_URL não começa com https:// - os cadastros iriam sem criptografia na rede.");
  }
  else console.log("[gothamzz] Integração desligada (faltam GOTHAMZZ_LEADS_URL e/ou GOTHAMZZ_LEADS_SECRET)");
}

/** Data do banco (Date do PostgreSQL) em ISO 8601 (UTC). */
function paraIso(data) {
  if (!data) return null;
  const d = data instanceof Date ? data : new Date(data);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** Valida a data recebida em ?desde= (ISO 8601 ou só a data). */
function dataValida(iso) {
  const data = new Date(iso);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
}

function assinar(segredo, timestamp, corpo) {
  return "sha256=" + crypto.createHmac("sha256", segredo).update(`${timestamp}.${corpo}`).digest("hex");
}

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

/* ---------------------------------------------------------------
   1) ENVIO NA HORA
   lead = { id_externo, origem: "cadastro"|"newsletter", categoria,
            nome, email, empresa, cargo, telefone,
            empresas_interesse: [], criado_em (ISO) }
--------------------------------------------------------------- */
async function enviarLeadParaGothamzz(lead) {
  const { url, segredo, site } = config();
  if (!url || !segredo) return;

  const corpo = JSON.stringify({ evento: "lead.criado", site, lead });

  for (let tentativa = 0; tentativa < ESPERAS_REENVIO_MS.length; tentativa++) {
    if (ESPERAS_REENVIO_MS[tentativa]) await esperar(ESPERAS_REENVIO_MS[tentativa]);
    const timestamp = String(Math.floor(Date.now() / 1000));
    try {
      const controle = new AbortController();
      const relogio = setTimeout(() => controle.abort(), TIMEOUT_MS);
      const resposta = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gothamzz-Timestamp": timestamp,
          "X-Gothamzz-Assinatura": assinar(segredo, timestamp, corpo),
        },
        body: corpo,
        signal: controle.signal,
      }).finally(() => clearTimeout(relogio));

      if (resposta.ok) return;
      // 4xx (fora 408/429) = recusado de vez (assinatura, dados): não adianta repetir
      if (resposta.status < 500 && resposta.status !== 408 && resposta.status !== 429) {
        // Só o código e o id: a resposta pode repetir dados pessoais, que não vão para o log
        console.error(`[gothamzz] Cadastro ${lead.id_externo} recusado pelo Gothamzz (${resposta.status}).`);
        return;
      }
      console.error(`[gothamzz] Tentativa ${tentativa + 1} falhou (${resposta.status}) para ${lead.id_externo}`);
    } catch (erro) {
      console.error(`[gothamzz] Tentativa ${tentativa + 1} falhou para ${lead.id_externo}: ${erro.message}`);
    }
  }
  console.error(
    `[gothamzz] Cadastro ${lead.id_externo} não foi entregue depois de 3 tentativas. ` +
      "Com o banco (DATABASE_URL) ligado, a sincronização do Gothamzz busca de novo; sem banco, ele se perde."
  );
}

/* ---------------------------------------------------------------
   2) SINCRONIZAÇÃO
   GET /api/integracao/leads?desde=2026-11-01T00:00:00Z&limite=200
   Resposta: { site, leads: [...], proximo: "<ISO para a próxima página>" | null }
   Os leads vêm em ordem de criação (mais antigo primeiro), juntando
   cadastros e newsletter. Use "proximo" como "desde" da próxima
   chamada até ele vir null. Como "desde" é inclusivo, o último lead
   de uma página pode voltar na seguinte: o Gothamzz descarta pelo
   id_externo.

   rotuloCategoria(linha) traduz a categoria gravada no banco
   ("seja-um-expositor", "contato"...) para o nome que aparece no
   relatório do Gothamzz ("Seja um expositor", "Contato - Imprensa"...).
--------------------------------------------------------------- */
function criarRotaSincronizacao({ banco, descriptografar, limitarRequisicoes, rotuloCategoria }) {
  const router = express.Router();

  function autorizado(requisicao) {
    const { segredo } = config();
    if (!segredo) return null; // desligado
    const cabecalho = requisicao.get("authorization") || "";
    const recebido = Buffer.from(cabecalho.replace(/^Bearer\s+/i, ""));
    const esperado = Buffer.from(segredo);
    return recebido.length === esperado.length && crypto.timingSafeEqual(recebido, esperado);
  }

  router.get("/leads", limitarRequisicoes, async (requisicao, resposta) => {
    resposta.set("Cache-Control", "no-store");
    const ok = autorizado(requisicao);
    if (ok === null) return resposta.status(503).json({ erro: "Integração desligada (falta GOTHAMZZ_LEADS_SECRET)." });
    if (!ok) return resposta.status(401).json({ erro: "Não autorizado." });

    const desde = dataValida(requisicao.query.desde || "1970-01-01T00:00:00Z");
    if (!desde) return resposta.status(400).json({ erro: "Parâmetro 'desde' inválido (use data ISO 8601)." });
    const limite = Math.min(Math.max(parseInt(requisicao.query.limite, 10) || LIMITE_PADRAO, 1), LIMITE_MAXIMO);

    let linhas;
    try {
      ({ rows: linhas } = await banco.consulta(
        `SELECT * FROM (
           SELECT 'cadastro' AS origem, id, id_externo, categoria, assunto, nome, email, empresa, cargo, telefone, criado_em
             FROM cadastros WHERE criado_em >= ?
           UNION ALL
           SELECT 'newsletter' AS origem, id, id_externo, 'newsletter' AS categoria, NULL, nome, email, NULL, NULL, telefone, criado_em
             FROM newsletter WHERE criado_em >= ?
         ) AS t
         ORDER BY criado_em, origem, id
         LIMIT ?`,
        [desde, desde, limite + 1]
      ));
    } catch (erro) {
      console.error("[gothamzz] Erro ao ler os cadastros:", erro.message);
      return resposta.status(500).json({ erro: "Erro interno." });
    }

    const temMais = linhas.length > limite;
    const pagina = linhas.slice(0, limite).map((linha) => ({
      id_externo: linha.id_externo,
      origem: linha.origem,
      categoria: rotuloCategoria(linha.categoria, linha.assunto),
      nome: descriptografar(linha.nome, "nome"),
      email: descriptografar(linha.email, "email"),
      empresa: descriptografar(linha.empresa, "empresa") || null,
      cargo: linha.cargo || null,
      telefone: descriptografar(linha.telefone, "telefone") || null,
      empresas_interesse: [],
      criado_em: paraIso(linha.criado_em),
    }));

    resposta.json({
      site: config().site,
      leads: pagina,
      proximo: temMais ? paraIso(linhas[limite].criado_em) : null,
    });
  });

  return router;
}

module.exports = { enviarLeadParaGothamzz, criarRotaSincronizacao, paraIso, registrarEstado };
