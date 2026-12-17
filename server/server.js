/* ============================================================
   SERVIDOR DA LANDING PAGE - Expo-Dental Brasil 2027
   Node.js + Express 5.

   O que faz:
   - Mostra a LP (index.html) e a Política de Privacidade.
   - Recebe o cadastro de novidades (/api/newsletter) e envia na hora
     para o Gothamzz, na conta da Expo-Dental, como lead "Newsletter"
     (server/gothamzz.js, com assinatura HMAC e novas tentativas).
   - Opcional: com DATABASE_URL, também grava o cadastro no Supabase
     (cifrado com AES-256-GCM) e libera a rota de sincronização, para o
     Gothamzz buscar de novo algum cadastro que não tenha chegado.

   Variáveis (Railway → Variables):
   - GOTHAMZZ_LEADS_URL, GOTHAMZZ_LEADS_SECRET, GOTHAMZZ_SITE  (obrigatórias
     para os cadastros chegarem ao Gothamzz)
   - DATABASE_URL, DATABASE_SCHEMA, DATABASE_CA_CERT, ENCRYPTION_KEY
     (opcionais, só para guardar uma cópia no Supabase)
   - SEGREDO_ORIGEM  (recomendada) chave que só a Cloudflare conhece; com ela,
     o servidor só atende quem passou pela Cloudflare (ver "TRÊS CAMADAS")

   TRÊS CAMADAS DE SEGURANÇA
   1) Borda (Cloudflare): HTTPS obrigatório (TLS 1.2+), firewall (WAF),
      bloqueio de robôs e limite de envios por IP, antes de chegar aqui.
   2) Ligação Cloudflare → servidor: com SEGREDO_ORIGEM, toda requisição
      precisa trazer o cabeçalho secreto que a Cloudflare acrescenta.
      Quem tenta acessar o servidor direto (sem a Cloudflare) recebe 403.
   3) Aplicação e dados: cabeçalhos de segurança, envio aceito só do próprio
      site, validação e limpeza de cada campo, campo-isca e tempo mínimo
      contra robôs, limite por IP, assinatura HMAC-SHA256 no envio ao
      Gothamzz e, com banco, nome/e-mail/telefone cifrados em AES-256-GCM.
      Nenhum dado pessoal é escrito nos logs.
============================================================ */

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { enviarLeadParaGothamzz, criarRotaSincronizacao, paraIso, registrarEstado } = require("./gothamzz");

const PORTA = process.env.PORT || 3000;
const app = express();
app.set("trust proxy", 1);

/* ============================================================
   CAMADA 2: só atende quem veio pela Cloudflare (SEGREDO_ORIGEM)
   Na Cloudflare: Rules → Transform Rules → Modify Request Header →
   "Set static" x-origem-expodental = (o mesmo valor de SEGREDO_ORIGEM).
============================================================ */
const SEGREDO_ORIGEM = String(process.env.SEGREDO_ORIGEM || "").trim();
if (SEGREDO_ORIGEM && SEGREDO_ORIGEM.length < 32) {
  console.error("[ERRO] SEGREDO_ORIGEM precisa ter pelo menos 32 caracteres (use 64 hex, como a ENCRYPTION_KEY).");
  process.exit(1);
}

function iguaisEmTempoConstante(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

if (SEGREDO_ORIGEM) {
  console.log("[lp] Camada 2 ligada: só são atendidas requisições que passaram pela Cloudflare.");
  app.use((requisicao, resposta, proximo) => {
    if (!iguaisEmTempoConstante(requisicao.get("x-origem-expodental") || "", SEGREDO_ORIGEM)) {
      return resposta.status(403).type("text/plain").send("Acesso negado.");
    }
    proximo();
  });
} else {
  console.warn("[lp] AVISO: sem SEGREDO_ORIGEM, o servidor também atende acessos que não passam pela Cloudflare.");
}

/** IP real do visitante: atrás da Cloudflare (confirmada pelo segredo) vem no CF-Connecting-IP. */
function ipDoVisitante(requisicao) {
  if (SEGREDO_ORIGEM) {
    const ip = String(requisicao.get("cf-connecting-ip") || "").trim();
    if (ip) return ip;
  }
  return requisicao.ip;
}

/* ============================================================
   BANCO (opcional): só liga com DATABASE_URL
============================================================ */
const COM_BANCO = !!String(process.env.DATABASE_URL || "").trim();
let banco = null;
let cripto = null;
if (COM_BANCO) {
  cripto = require("./cripto").iniciarCripto(); // exige ENCRYPTION_KEY de 256 bits
  banco = require("./banco");
} else {
  console.log("[lp] Sem DATABASE_URL: os cadastros vão só para o Gothamzz (sem cópia no Supabase).");
}

/* ============================================================
   CABEÇALHOS DE SEGURANÇA
============================================================ */
app.disable("x-powered-by");
app.use((requisicao, resposta, proximo) => {
  resposta.setHeader("X-Content-Type-Options", "nosniff");
  resposta.setHeader("X-Frame-Options", "DENY");
  resposta.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Sem includeSubDomains: webmail.expodental.com.br e afins são da Locaweb e não
  // podem ser forçados a HTTPS por este site
  resposta.setHeader("Strict-Transport-Security", "max-age=31536000");
  resposta.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  resposta.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  resposta.setHeader(
    "Content-Security-Policy",
    "base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; " +
      "frame-src 'self' https://www.google.com https://maps.google.com; upgrade-insecure-requests"
  );
  resposta.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  if (requisicao.path.startsWith("/api/")) resposta.setHeader("Cache-Control", "no-store");
  proximo();
});

app.use(express.json({ limit: "10kb" }));

/* ============================================================
   LIMITE DE ENVIOS: 10 por minuto por IP
============================================================ */
const JANELA_MS = 60 * 1000;
const MAXIMO_POR_JANELA = 10;
const registroDeRequisicoes = new Map();

function limitarRequisicoes(requisicao, resposta, proximo) {
  const ip = ipDoVisitante(requisicao);
  const agora = Date.now();
  const historico = (registroDeRequisicoes.get(ip) || []).filter((t) => agora - t < JANELA_MS);
  if (historico.length >= MAXIMO_POR_JANELA) {
    return resposta.status(429).json({ erro: "Muitas tentativas. Aguarde um minuto e tente de novo." });
  }
  historico.push(agora);
  registroDeRequisicoes.set(ip, historico);
  proximo();
}

setInterval(() => {
  const agora = Date.now();
  for (const [ip, historico] of registroDeRequisicoes) {
    if (historico.every((t) => agora - t >= JANELA_MS)) registroDeRequisicoes.delete(ip);
  }
}, 5 * 60 * 1000).unref();

/* ============================================================
   ARQUIVOS PÚBLICOS: só estas pastas e páginas são servidas
============================================================ */
const raiz = path.resolve(__dirname, "..");
// Arquivos estáticos ficam guardados no navegador e na Cloudflare por 7 dias.
// O HTML usa "?v=AAAAMMDD" nos links: ao mudar a data, todos baixam a versão nova.
const CACHE_ESTATICO = { maxAge: "7d", etag: true, lastModified: true };
app.use("/assets", express.static(path.join(raiz, "assets"), { ...CACHE_ESTATICO, maxAge: "30d" }));
app.use("/css", express.static(path.join(raiz, "css"), CACHE_ESTATICO));
app.use("/js", express.static(path.join(raiz, "js"), CACHE_ESTATICO));
/* ============================================================
   PÁGINAS COM O CSS EMBUTIDO
   Na subida, o servidor junta css/base.css + css/lp.css, enxuga e coloca
   dentro do <head> de cada página. Assim o navegador não precisa esperar
   outro arquivo para desenhar a tela (melhora a nota do PageSpeed).
   Os arquivos .css continuam no repositório para editar normalmente.
============================================================ */
const fs = require("fs");

function enxugarCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

function montarPagina(arquivo) {
  const css = enxugarCss(
    fs.readFileSync(path.join(raiz, "css", "base.css"), "utf8") + fs.readFileSync(path.join(raiz, "css", "lp.css"), "utf8")
  ).replace(/\.\.\/assets\//g, "/assets/"); // caminho da fonte, agora a partir da raiz
  let html = fs.readFileSync(path.join(raiz, arquivo), "utf8");
  html = html.replace(/\s*<link rel="stylesheet" href="css\/base\.css[^"]*" \/>/, "");
  html = html.replace(/<link rel="stylesheet" href="css\/lp\.css[^"]*" \/>/, () => `<style>${css}</style>`);
  return html;
}

const PAGINAS = {
  inicio: montarPagina("index.html"),
  politica: montarPagina("politica-de-privacidade.html"),
};

function enviarPagina(nome) {
  return (requisicao, resposta) => {
    // HTML sempre conferido de novo (as mudanças aparecem na hora); arquivos estáticos ficam em cache
    resposta.setHeader("Cache-Control", "no-cache");
    resposta.type("html").send(PAGINAS[nome]);
  };
}

app.get(["/", "/index.html"], enviarPagina("inicio"));
app.get(["/politica-de-privacidade", "/politica-de-privacidade.html"], enviarPagina("politica"));

// Resumo da página para assistentes de IA e buscadores (padrão llms.txt)
app.get("/llms.txt", (requisicao, resposta) => {
  resposta.setHeader("Cache-Control", "public, max-age=86400");
  resposta.type("text/plain; charset=utf-8").sendFile(path.join(raiz, "llms.txt"));
});
app.get("/robots.txt", (requisicao, resposta) => {
  const dominio = "https://" + (requisicao.get("host") || "expodental.com.br");
  resposta.type("text/plain").send(`User-agent: *\nAllow: /\nSitemap: ${dominio}/sitemap.xml\n`);
});
app.get("/sitemap.xml", (requisicao, resposta) => {
  const dominio = "https://" + (requisicao.get("host") || "expodental.com.br");
  resposta
    .type("application/xml")
    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${dominio}/</loc></url></urlset>\n`);
});
app.get("/favicon.ico", (requisicao, resposta) => resposta.redirect(301, "/assets/favicon-32.png"));

/* ============================================================
   CADASTRO DE NOVIDADES
============================================================ */
function emailValido(email) {
  return typeof email === "string" && email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function limparTexto(texto, maximo = 200) {
  if (typeof texto !== "string") return "";
  return texto.replace(/<[^>]*>/g, "").trim().slice(0, maximo);
}

/* ============================================================
   CAMADA 3: o envio só é aceito se vier do próprio site
   (bloqueia formulários falsos em outros sites e robôs simples)
============================================================ */
function veioDoProprioSite(requisicao) {
  const origem = requisicao.get("origin");
  const host = requisicao.get("host");
  if (!origem) {
    // Navegadores modernos sempre mandam Origin em POST; sem ele, aceita só se o
    // navegador disser que é do mesmo site
    return requisicao.get("sec-fetch-site") === "same-origin";
  }
  try {
    return new URL(origem).host === host;
  } catch {
    return false;
  }
}

const TEMPO_MINIMO_MS = 2500; // ninguém preenche nome, e-mail e WhatsApp em menos de 2,5 s

app.post("/api/newsletter", limitarRequisicoes, async (requisicao, resposta) => {
  if (!requisicao.is("application/json")) {
    return resposta.status(415).json({ erro: "Formato não aceito." });
  }
  if (!veioDoProprioSite(requisicao)) {
    return resposta.status(403).json({ erro: "Envio não autorizado." });
  }
  const corpo = requisicao.body || {};
  const tempoNaPagina = Number(corpo.tempo_na_pagina);
  if (Number.isFinite(tempoNaPagina) && tempoNaPagina < TEMPO_MINIMO_MS) {
    return resposta.status(200).json({ ok: true }); // rápido demais = robô: finge sucesso, não envia
  }
  const nome = limparTexto(corpo.nome);
  const telefone = limparTexto(corpo.telefone, 40);
  const { email, consentimento, site } = corpo;

  if (site) return resposta.status(200).json({ ok: true }); // campo-isca: robô
  if (!nome) return resposta.status(400).json({ erro: "Nome é obrigatório." });
  if (!emailValido(email)) return resposta.status(400).json({ erro: "E-mail inválido." });
  if (!telefone) return resposta.status(400).json({ erro: "WhatsApp é obrigatório." });
  if (consentimento !== true) return resposta.status(400).json({ erro: "É necessário aceitar a Política de Privacidade." });

  const emailLimpo = email.trim().toLowerCase();
  const idExterno = crypto.randomUUID();
  let criadoEm = new Date();

  if (COM_BANCO) {
    try {
      const { rows } = await banco.consulta(
        `INSERT INTO newsletter (nome, email, email_hash, telefone, consentimento, id_externo) VALUES (?, ?, ?, ?, 1, ?) RETURNING criado_em`,
        [
          cripto.criptografar(nome, "nome"),
          cripto.criptografar(emailLimpo, "email"),
          cripto.indiceEmail(emailLimpo),
          cripto.criptografar(telefone, "telefone"),
          idExterno,
        ]
      );
      criadoEm = rows[0].criado_em;
    } catch (erro) {
      if (banco.ehDuplicado(erro)) {
        return resposta.status(200).json({ ok: true, aviso: "Este e-mail já estava cadastrado. Você vai receber as novidades." });
      }
      console.error("[lp] Erro ao salvar no banco:", erro.message);
      return resposta.status(500).json({ erro: "Erro interno ao salvar. Tente de novo em instantes." });
    }
  }

  // Gothamzz Marketing, conta Expo-Dental (envio em segundo plano, com novas tentativas)
  enviarLeadParaGothamzz({
    id_externo: idExterno,
    origem: "newsletter",
    categoria: "Newsletter",
    nome,
    email: emailLimpo,
    empresa: null,
    cargo: null,
    telefone,
    empresas_interesse: [],
    criado_em: paraIso(criadoEm),
  });

  resposta.status(201).json({ ok: true });
});

if (COM_BANCO) {
  app.use(
    "/api/integracao",
    criarRotaSincronizacao({
      banco,
      descriptografar: cripto.descriptografar,
      limitarRequisicoes,
      rotuloCategoria: () => "Newsletter",
    })
  );
}

// Qualquer outro endereço volta para a LP (as APIs respondem 404)
app.use((requisicao, resposta) => {
  if (requisicao.path.startsWith("/api/")) return resposta.status(404).json({ erro: "Rota não encontrada." });
  if (requisicao.method === "GET" || requisicao.method === "HEAD") return resposta.redirect(302, "/");
  resposta.status(404).end();
});

/* ============================================================
   INÍCIO
============================================================ */
(async () => {
  if (COM_BANCO) {
    try {
      await banco.pronto;
      await cripto.migrarBanco(banco, {
        cadastros: { campos: ["nome", "email", "empresa", "telefone", "mensagem"] },
        newsletter: { campos: ["nome", "email", "telefone"], comIndice: true },
      });
    } catch (erro) {
      console.error("[ERRO] Não consegui preparar o banco (Supabase):", erro.message);
      process.exit(1);
    }
  }
  app.listen(PORTA, "0.0.0.0", () => {
    console.log(`LP da Expo-Dental ativa na porta ${PORTA}`);
    registrarEstado();
  });
})();
