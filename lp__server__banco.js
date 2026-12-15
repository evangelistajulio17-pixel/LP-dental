/* ============================================================
   BANCO DE DADOS - Supabase (PostgreSQL)
   ------------------------------------------------------------
   O site grava DIRETO no Supabase. Não existe mais banco local
   (SQLite) nem cópia espelhada: o Supabase é o único banco.

   Variáveis (Railway → Variables):
   - DATABASE_URL      OBRIGATÓRIA. Supabase → Connect → "Session pooler"
                       (postgresql://postgres.xxxx:SENHA@aws-...pooler.supabase.com:5432/postgres)
   - DATABASE_SCHEMA   Nome do schema do site (ex.: expodental). Vazio = public.
   - DATABASE_CA_CERT  Recomendada. Conteúdo do certificado do Supabase
                       (Project Settings → Database → SSL → Download certificate).
                       Com ele, a conexão confere que está falando com o
                       Supabase de verdade. Sem ele, ainda é criptografada,
                       mas sem essa conferência.

   Segurança:
   - Nome, e-mail, telefone, empresa e mensagem já chegam ao Supabase
     CIFRADOS (AES-256-GCM, server/cripto.js). Nem quem abre o painel do
     Supabase lê esses dados sem a ENCRYPTION_KEY, que fica só no Railway.
   - Todas as tabelas têm RLS ligado e nenhum acesso para os papéis
     "anon" e "authenticated": a API pública do Supabase (chave anon)
     não lê nem grava nada aqui. Só o servidor, com DATABASE_URL, acessa.
============================================================ */

const { Pool, types } = require("pg");

// Números inteiros grandes (BIGSERIAL) voltam como número, não como texto
types.setTypeParser(20, (valor) => Number(valor));

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error(
    "[ERRO] Defina DATABASE_URL com o endereço do Supabase (Connect → Session pooler) antes de iniciar o servidor."
  );
  process.exit(1);
}

function opcoesSsl() {
  // Banco local de teste (localhost) não usa SSL
  if (/@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL) || /sslmode=disable/.test(DATABASE_URL)) return false;
  const ca = (process.env.DATABASE_CA_CERT || "").replace(/\\n/g, "\n").trim();
  if (ca) return { ca, rejectUnauthorized: true };
  console.warn(
    "[banco] AVISO: conexão com SSL, mas sem DATABASE_CA_CERT. Cadastre o certificado do Supabase para conferir a identidade do servidor."
  );
  return { rejectUnauthorized: false };
}

// O pg não aceita sslmode na URL junto com as opções de SSL abaixo
const urlLimpa = DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");

const pool = new Pool({
  connectionString: urlLimpa,
  ssl: opcoesSsl(),
  max: Number(process.env.DATABASE_POOL_MAX) || 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});
pool.on("error", (erro) => console.error("[banco] Conexão perdida:", erro.message));

// Schema próprio do site (ex.: "expodental"), para as tabelas não se
// misturarem com as de outro sistema no mesmo projeto do Supabase.
const SCHEMA = (process.env.DATABASE_SCHEMA || "").trim();
if (SCHEMA && !/^[a-z_][a-z0-9_]{0,62}$/.test(SCHEMA)) {
  console.error("[ERRO] DATABASE_SCHEMA inválido: use só letras minúsculas, números e _.");
  process.exit(1);
}
// O schema vem do próprio usuário do banco (ALTER ROLE ... SET search_path).
// Aqui só conferimos, na subida, se a conexão está mesmo nele.

/** Troca os "?" da consulta por $1, $2... (formato do PostgreSQL). */
function paraPg(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

/** Roda uma consulta e devolve { rows, rowCount }. */
async function consulta(sql, parametros = [], cliente = pool) {
  return cliente.query(paraPg(sql), parametros);
}

/** Roda várias consultas numa transação: ou grava tudo, ou nada. */
async function transacao(fn) {
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    const resultado = await fn((sql, parametros) => consulta(sql, parametros, cliente));
    await cliente.query("COMMIT");
    return resultado;
  } catch (erro) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw erro;
  } finally {
    cliente.release();
  }
}

/** Erro de valor repetido (e-mail já na newsletter, RSS já cadastrado...). */
const ehDuplicado = (erro) => erro && erro.code === "23505";

const TABELAS = ["cadastros", "newsletter", "fontes", "noticias", "patrocinadores"];

const ESQUEMA = `
  CREATE TABLE IF NOT EXISTS cadastros (
    id BIGSERIAL PRIMARY KEY,
    categoria TEXT NOT NULL,
    nome TEXT NOT NULL,
    email TEXT NOT NULL,
    empresa TEXT,
    cargo TEXT,
    telefone TEXT,
    assunto TEXT,
    mensagem TEXT,
    consentimento INTEGER NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    id_externo UUID NOT NULL UNIQUE DEFAULT gen_random_uuid()
  );

  CREATE TABLE IF NOT EXISTS newsletter (
    id BIGSERIAL PRIMARY KEY,
    nome TEXT,
    email TEXT NOT NULL,
    email_hash TEXT NOT NULL UNIQUE,
    telefone TEXT,
    consentimento INTEGER NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    id_externo UUID NOT NULL UNIQUE DEFAULT gen_random_uuid()
  );

  CREATE INDEX IF NOT EXISTS idx_cadastros_criado_em ON cadastros (criado_em);
  CREATE INDEX IF NOT EXISTS idx_newsletter_criado_em ON newsletter (criado_em);

  CREATE TABLE IF NOT EXISTS fontes (
    id BIGSERIAL PRIMARY KEY,
    nome TEXT NOT NULL,
    rss_url TEXT NOT NULL UNIQUE,
    tipo TEXT NOT NULL DEFAULT 'geral',
    categoria_padrao TEXT,
    ativa INTEGER NOT NULL DEFAULT 1,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    pagina_url TEXT,
    filtro_link TEXT,
    chave TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_fontes_chave ON fontes (chave) WHERE chave IS NOT NULL;

  CREATE TABLE IF NOT EXISTS noticias (
    id BIGSERIAL PRIMARY KEY,
    titulo TEXT NOT NULL,
    slug TEXT,
    resumo TEXT,
    fonte TEXT,
    fonte_id BIGINT REFERENCES fontes (id),
    url_fonte TEXT NOT NULL UNIQUE,
    imagem_url TEXT,
    categoria TEXT,
    content_type TEXT NOT NULL DEFAULT 'geral',
    is_sponsored INTEGER NOT NULL DEFAULT 0,
    is_featured INTEGER NOT NULL DEFAULT 0,
    classification_score REAL,
    status TEXT NOT NULL DEFAULT 'pendente',
    publicado_em TEXT,
    coletado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_noticias_status ON noticias (status, content_type);

  CREATE TABLE IF NOT EXISTS patrocinadores (
    id BIGSERIAL PRIMARY KEY,
    nome TEXT NOT NULL,
    site TEXT,
    fonte_id BIGINT REFERENCES fontes (id),
    ativo INTEGER NOT NULL DEFAULT 1
  );
`;

/** Fecha as tabelas para a API pública do Supabase (papéis anon e authenticated). */
async function trancarTabelas() {
  const { rows } = await consulta(
    "SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"
  );
  const papeis = rows.map((r) => r.rolname);
  for (const tabela of TABELAS) {
    await consulta(`ALTER TABLE ${tabela} ENABLE ROW LEVEL SECURITY`);
    for (const papel of papeis) await consulta(`REVOKE ALL ON TABLE ${tabela} FROM ${papel}`);
  }
  if (papeis.length) {
    console.log(`[banco] RLS ligado e acesso removido de ${papeis.join(" e ")} em ${TABELAS.length} tabelas.`);
  }
}

async function iniciar() {
  if (SCHEMA) {
    const { rows } = await consulta("SELECT current_schema() AS s");
    if (rows[0].s !== SCHEMA) {
      throw new Error(
        `a conexão está no schema "${rows[0].s}", e não em "${SCHEMA}". Rode no Supabase: ALTER ROLE <usuário> SET search_path = ${SCHEMA};`
      );
    }
  }
  await pool.query(ESQUEMA);
  await trancarTabelas();
  const host = (() => {
    try {
      return new URL(urlLimpa).hostname;
    } catch {
      return "?";
    }
  })();
  console.log(`[banco] Conectado ao PostgreSQL em ${host}${SCHEMA ? ` (schema ${SCHEMA})` : ""}`);
}

// Promessa única: os outros módulos esperam por ela antes de usar o banco
const pronto = iniciar();

module.exports = { consulta, transacao, ehDuplicado, pronto, pool };
