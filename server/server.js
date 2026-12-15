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
============================================================ */

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { enviarLeadParaGothamzz, criarRotaSincronizacao, paraIso, registrarEstado } = require("./gothamzz");

const PORTA = process.env.PORT || 3000;
const app = express();
app.set("trust proxy", 1);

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
  resposta.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  resposta.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  resposta.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  resposta.setHeader("Content-Security-Policy", "base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'");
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
  const ip = requisicao.ip;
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
app.use("/assets", express.static(path.join(raiz, "assets")));
app.use("/css", express.static(path.join(raiz, "css")));
app.use("/js", express.static(path.join(raiz, "js")));
app.get(["/", "/index.html"], (requisicao, resposta) => resposta.sendFile(path.join(raiz, "index.html")));
app.get(["/politica-de-privacidade", "/politica-de-privacidade.html"], (requisicao, resposta) =>
  resposta.sendFile(path.join(raiz, "politica-de-privacidade.html"))
);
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

app.post("/api/newsletter", limitarRequisicoes, async (requisicao, resposta) => {
  const corpo = requisicao.body || {};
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
