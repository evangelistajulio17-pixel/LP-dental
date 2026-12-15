/* ============================================================
   CRIPTOGRAFIA DOS DADOS PESSOAIS - Expo-Dental Brasil 2027
   ------------------------------------------------------------
   Algoritmo: AES-256-GCM (chave de 256 bits, autenticada).

   Como as chaves são montadas:
   - ENCRYPTION_KEY deve ter 256 bits de verdade: 64 caracteres hex
     gerados ao acaso. Gere com:
       node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   - Dela saem, por HKDF-SHA256, DUAS subchaves independentes:
       1) a de cifrar nome, e-mail, telefone, empresa e mensagem;
       2) a do "índice do e-mail" (HMAC), usada só para saber se um
          e-mail já está na newsletter sem guardar o e-mail aberto.
     Uma subchave vazada não entrega a outra nem a chave mestra.
   - Cada valor cifrado leva o NOME DO CAMPO como dado autenticado
     (AAD): um e-mail cifrado não pode ser copiado para a coluna do
     telefone sem a leitura falhar.

   Formato gravado no banco:  v2:<base64url(iv 12 bytes | tag 16 | dados)>
   O formato antigo (iv:tag:dados, chave = SHA-256 da ENCRYPTION_KEY)
   continua sendo lido, e o servidor regrava tudo no formato v2 ao subir.

   Troca de chave (rotação):
   1) No Railway, copie a chave atual para ENCRYPTION_KEY_ANTERIOR;
   2) Coloque a chave nova em ENCRYPTION_KEY e faça o deploy;
   3) Ao subir, o servidor relê tudo com a anterior e regrava com a nova.
      Confira no log "[cripto] ... regravados" e depois apague
      ENCRYPTION_KEY_ANTERIOR.
============================================================ */

const crypto = require("crypto");

const PREFIXO = "v2:";
const SAL_HKDF = Buffer.from("expo-dental-brasil:dados-pessoais", "utf8");
const HEX_256 = /^[0-9a-f]{64}$/i;

/** Transforma o texto da variável na chave mestra de 32 bytes. */
function chaveMestra(texto, nomeVariavel) {
  const valor = String(texto || "").trim();
  if (HEX_256.test(valor)) return { mestra: Buffer.from(valor, "hex"), forte: true };
  if (valor.length >= 32) {
    // Aceita para não travar bancos antigos, mas avisa: texto digitado por
    // pessoa não tem 256 bits de acaso, mesmo passando por SHA-256.
    console.warn(
      `[cripto] AVISO: ${nomeVariavel} não está no formato recomendado (64 caracteres hex gerados ao acaso). ` +
        "Ela funciona, mas é mais fraca. Faça a troca de chave descrita em server/cripto.js."
    );
    return { mestra: crypto.createHash("sha256").update(valor).digest(), forte: false };
  }
  return null;
}

function derivar(mestra, finalidade) {
  return Buffer.from(crypto.hkdfSync("sha256", mestra, SAL_HKDF, finalidade, 32));
}

function montarChaveiro(texto, nomeVariavel) {
  const base = chaveMestra(texto, nomeVariavel);
  if (!base) return null;
  return {
    cifra: derivar(base.mestra, "aes-256-gcm:v2"),
    indice: derivar(base.mestra, "hmac-indice-email:v2"),
    // Chave do formato antigo (iv:tag:dados): SHA-256 do texto, como antes
    legado: crypto.createHash("sha256").update(String(texto)).digest(),
    forte: base.forte,
  };
}

function iniciarCripto({ exigirChave = true } = {}) {
  const atual = montarChaveiro(process.env.ENCRYPTION_KEY, "ENCRYPTION_KEY");
  if (!atual) {
    const mensagem =
      "[ERRO] Defina ENCRYPTION_KEY com 64 caracteres hex (256 bits). Gere com:\n" +
      "  node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"";
    if (exigirChave) {
      console.error(mensagem);
      process.exit(1);
    }
    throw new Error(mensagem);
  }
  const anterior = process.env.ENCRYPTION_KEY_ANTERIOR
    ? montarChaveiro(process.env.ENCRYPTION_KEY_ANTERIOR, "ENCRYPTION_KEY_ANTERIOR")
    : null;

  if (anterior && process.env.ENCRYPTION_KEY_ANTERIOR.trim() === process.env.ENCRYPTION_KEY.trim()) {
    console.warn("[cripto] ENCRYPTION_KEY_ANTERIOR é igual à ENCRYPTION_KEY: nada a trocar, pode apagá-la.");
  }

  function criptografar(textoPlano, campo) {
    if (textoPlano === null || textoPlano === undefined || textoPlano === "") return textoPlano;
    const iv = crypto.randomBytes(12);
    const cifra = crypto.createCipheriv("aes-256-gcm", atual.cifra, iv);
    cifra.setAAD(Buffer.from(String(campo || ""), "utf8"));
    const dados = Buffer.concat([cifra.update(String(textoPlano), "utf8"), cifra.final()]);
    return PREFIXO + Buffer.concat([iv, cifra.getAuthTag(), dados]).toString("base64url");
  }

  function abrirV2(texto, campo, chave) {
    const bruto = Buffer.from(texto.slice(PREFIXO.length), "base64url");
    if (bruto.length < 28) throw new Error("curto");
    const decifra = crypto.createDecipheriv("aes-256-gcm", chave, bruto.subarray(0, 12));
    decifra.setAAD(Buffer.from(String(campo || ""), "utf8"));
    decifra.setAuthTag(bruto.subarray(12, 28));
    return Buffer.concat([decifra.update(bruto.subarray(28)), decifra.final()]).toString("utf8");
  }

  function abrirLegado(texto, chave) {
    const [iv, tag, dados] = texto.split(":");
    const decifra = crypto.createDecipheriv("aes-256-gcm", chave, Buffer.from(iv, "base64"));
    decifra.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decifra.update(Buffer.from(dados, "base64")), decifra.final()]).toString("utf8");
  }

  /** Lê um valor; tenta a chave atual e, se houver, a anterior. null = não deu para ler. */
  function descriptografar(texto, campo) {
    if (!texto || typeof texto !== "string") return texto;
    const chaveiros = anterior ? [atual, anterior] : [atual];
    const ehV2 = texto.startsWith(PREFIXO);
    const ehLegado = !ehV2 && texto.split(":").length === 3;
    if (!ehV2 && !ehLegado) return texto; // valor que nunca foi cifrado
    for (const k of chaveiros) {
      try {
        return ehV2 ? abrirV2(texto, campo, k.cifra) : abrirLegado(texto, k.legado);
      } catch {
        /* tenta a próxima chave */
      }
    }
    return null;
  }

  /** Índice do e-mail: HMAC-SHA256 com subchave própria (não dá para descobrir o e-mail por tentativa). */
  function indiceEmail(email) {
    const normalizado = String(email).trim().toLowerCase();
    return "h2:" + crypto.createHmac("sha256", atual.indice).update(normalizado).digest("hex");
  }

  /** Precisa regravar? (formato antigo, ou cifrado com a chave anterior) */
  function precisaRegravar(texto, campo) {
    if (!texto || typeof texto !== "string") return false;
    if (!texto.startsWith(PREFIXO)) return texto.split(":").length === 3;
    try {
      abrirV2(texto, campo, atual.cifra);
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Regrava no formato v2, com a chave atual, tudo o que estiver no formato
   * antigo ou com a chave anterior. Também refaz o índice dos e-mails.
   * Roda numa transação: ou regrava tudo, ou nada.
   * tabelas = { nomeDaTabela: { campos: [...], comIndice: true|false } }
   */
  async function migrarBanco(banco, tabelas) {
    let regravados = 0;
    let ilegiveis = 0;
    await banco.transacao(async (q) => {
      for (const [tabela, { campos, comIndice }] of Object.entries(tabelas)) {
        const { rows: linhas } = await q(`SELECT id, ${campos.join(", ")}${comIndice ? ", email_hash" : ""} FROM ${tabela}`);
        for (const linha of linhas) {
          const novos = {};
          for (const campo of campos) {
            if (!precisaRegravar(linha[campo], campo)) continue;
            const aberto = descriptografar(linha[campo], campo);
            if (aberto === null) {
              ilegiveis++;
              continue;
            }
            novos[campo] = criptografar(aberto, campo);
          }
          if (comIndice) {
            const email = descriptografar(linha.email, "email");
            if (email) {
              const indice = indiceEmail(email);
              if (indice !== linha.email_hash) novos.email_hash = indice;
            }
          }
          const nomes = Object.keys(novos);
          if (!nomes.length) continue;
          await q(`UPDATE ${tabela} SET ${nomes.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`, [
            ...nomes.map((n) => novos[n]),
            linha.id,
          ]);
          regravados++;
        }
      }
    });
    if (regravados) console.log(`[cripto] ${regravados} registro(s) regravados no formato v2 com a chave atual.`);
    if (ilegiveis) {
      console.error(
        `[cripto] ATENÇÃO: ${ilegiveis} campo(s) não abriram com nenhuma chave. ` +
          "Se você trocou a ENCRYPTION_KEY, coloque a antiga em ENCRYPTION_KEY_ANTERIOR."
      );
    }
    if (anterior && !ilegiveis) {
      console.log("[cripto] Tudo já está na chave atual. Pode apagar ENCRYPTION_KEY_ANTERIOR do Railway.");
    }
  }

  console.log(
    `[cripto] AES-256-GCM ativo (chave ${atual.forte ? "de 256 bits" : "em formato antigo"}` +
      `${anterior ? ", com chave anterior para troca" : ""}).`
  );

  return { criptografar, descriptografar, indiceEmail, migrarBanco };
}

module.exports = { iniciarCripto };
