/* ============================================================
   LANDING PAGE - Expo-Dental Brasil 2027
   Cookies (LGPD) + GTM, contagem regressiva, WhatsApp e o cadastro
   de novidades (enviado ao servidor, que repassa ao Gothamzz).
============================================================ */
const CONFIG = window.EXPO || {};
const PAGINA_ABERTA_EM = Date.now(); // tempo mínimo de preenchimento (contra robôs)
const TIMEOUT_REQUISICAO_MS = 10000;

async function fetchComTimeout(url, opcoes = {}, timeoutMs = TIMEOUT_REQUISICAO_MS) {
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opcoes, signal: controlador.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Cria um elemento com classe e texto (texto sempre como texto, nunca HTML). */
function criar(tag, classe, texto) {
  const el = document.createElement(tag);
  if (classe) el.className = classe;
  if (texto !== undefined && texto !== null) el.textContent = texto;
  return el;
}

/* ============================================================
   COOKIES (LGPD) + GOOGLE TAG MANAGER
   O GTM só carrega depois que o visitante aceita.
============================================================ */
window.dataLayer = window.dataLayer || [];
const CHAVE_COOKIES = "expo-dental-cookies";

function lerEscolhaCookies() {
  try {
    return window.localStorage.getItem(CHAVE_COOKIES);
  } catch {
    return null;
  }
}

function gravarEscolhaCookies(valor) {
  try {
    window.localStorage.setItem(CHAVE_COOKIES, valor);
  } catch {
    /* navegador sem armazenamento: vale só para esta visita */
  }
}

let gtmCarregado = false;
function carregarGTM() {
  const id = String(CONFIG.GTM_ID || "").trim();
  if (gtmCarregado || !/^GTM-[A-Z0-9]+$/.test(id)) return;
  gtmCarregado = true;
  window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
  const script = document.createElement("script");
  script.async = true;
  script.src = "https://www.googletagmanager.com/gtm.js?id=" + encodeURIComponent(id);
  document.head.appendChild(script);
}

/** Avisa o GTM que uma conversão aconteceu (sem GTM, só fica na fila). */
function rastrearConversao(nomeEvento, detalhes = {}) {
  window.dataLayer.push({ event: nomeEvento, ...detalhes });
}

(function inicializarCookies() {
  const escolha = lerEscolhaCookies();
  if (escolha === "aceito") carregarGTM();

  const aviso = criar("div", "aviso-cookies");
  aviso.setAttribute("role", "dialog");
  aviso.setAttribute("aria-live", "polite");
  aviso.setAttribute("aria-label", "Aviso de cookies");
  aviso.hidden = true;

  const texto = criar("p", "aviso-cookies__texto");
  texto.append(
    "Usamos cookies para medir as visitas e melhorar as campanhas da Expo-Dental Brasil. Você escolhe se aceita. Saiba mais na ",
    Object.assign(criar("a", "", "Política de Privacidade"), { href: "politica-de-privacidade.html#cookies" }),
    "."
  );
  const acoes = criar("div", "aviso-cookies__acoes");
  const recusar = criar("button", "btn btn--contorno", "Recusar");
  const aceitar = criar("button", "btn btn--destaque", "Aceitar");
  recusar.type = "button";
  aceitar.type = "button";
  acoes.append(recusar, aceitar);
  aviso.append(texto, acoes);
  document.body.appendChild(aviso);

  function fechar(valor) {
    gravarEscolhaCookies(valor);
    aviso.hidden = true;
    if (valor === "aceito") carregarGTM();
  }
  aceitar.addEventListener("click", () => fechar("aceito"));
  recusar.addEventListener("click", () => {
    const tinhaAceitado = lerEscolhaCookies() === "aceito";
    fechar("recusado");
    // O GTM já carregado nesta página continua até ela ser recarregada
    if (tinhaAceitado && gtmCarregado) window.location.reload();
  });

  if (!escolha) aviso.hidden = false;

  document.querySelectorAll("[data-abrir-cookies]").forEach((botao) => {
    botao.addEventListener("click", (evento) => {
      evento.preventDefault();
      aviso.hidden = false;
      aceitar.focus();
    });
  });
})();

/* ============================================================
   WHATSAPP: botão da capa + botão flutuante (CONFIG.WHATSAPP)
============================================================ */
(function inicializarWhatsapp() {
  const numero = String(CONFIG.WHATSAPP || "").replace(/\D/g, "");
  const temWhatsapp = numero.length >= 12;
  const link = temWhatsapp
    ? "https://wa.me/" + numero + "?text=" + encodeURIComponent(CONFIG.WHATSAPP_MENSAGEM || "")
    : "";

  document.querySelectorAll("[data-whatsapp]").forEach((a) => {
    if (!temWhatsapp) {
      a.hidden = true;
      return;
    }
    a.href = link;
    a.target = "_blank";
    a.rel = "noopener";
    a.addEventListener("click", () => rastrearConversao("clique_whatsapp"));
    a.hidden = false;
  });

  // Número formatado, ex.: (31) 9630-4575, e o item da lista de contatos
  const local = numero.replace(/^55/, "");
  const formatado = local.length >= 10 ? `(${local.slice(0, 2)}) ${local.slice(2, -4)}-${local.slice(-4)}` : local;
  document.querySelectorAll("[data-whatsapp-numero]").forEach((el) => (el.textContent = formatado));
  document.querySelectorAll("[data-whatsapp-item]").forEach((el) => (el.hidden = !temWhatsapp));

  // Texto sem link, usado no lugar do link quando não há número
  document.querySelectorAll("[data-sem-whatsapp]").forEach((el) => (el.hidden = temWhatsapp));

  if (!temWhatsapp) return;
  const flutuante = criar("a", "whatsapp-flutuante");
  flutuante.href = link;
  flutuante.target = "_blank";
  flutuante.rel = "noopener";
  flutuante.setAttribute("aria-label", "Falar com a organização pelo WhatsApp");
  flutuante.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.5l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>';
  flutuante.addEventListener("click", () => rastrearConversao("clique_whatsapp"));
  document.body.appendChild(flutuante);
})();

/* ============================================================
   E-MAIL COMERCIAL (CONFIG.EMAIL_COMERCIAL)
============================================================ */
(function inicializarEmailComercial() {
  const email = String(CONFIG.EMAIL_COMERCIAL || "").trim();
  const valido = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  document.querySelectorAll("[data-email-comercial]").forEach((item) => {
    item.hidden = !valido;
    const a = item.querySelector("a");
    if (valido && a) {
      a.href = "mailto:" + email;
      a.textContent = email;
      a.addEventListener("click", () => rastrearConversao("clique_email_comercial"));
    }
  });
})();

/* ============================================================
   REDES SOCIAIS em destaque (CONFIG.REDES)
   [data-redes]: lista de botões grandes; [data-redes-icones]: só ícones
============================================================ */
const REDES = [
  { chave: "instagram", nome: "Instagram", d: "M12 7.3A4.7 4.7 0 1 0 16.7 12 4.7 4.7 0 0 0 12 7.3Zm0 7.8A3.1 3.1 0 1 1 15.1 12 3.1 3.1 0 0 1 12 15.1Zm6-8a1.1 1.1 0 1 1-1.1-1.1A1.1 1.1 0 0 1 18 7.1ZM21.1 8.2a5.4 5.4 0 0 0-1.5-3.8 5.4 5.4 0 0 0-3.8-1.5C14.3 2.8 9.7 2.8 8.2 2.9a5.4 5.4 0 0 0-3.8 1.5 5.4 5.4 0 0 0-1.5 3.8c-.1 1.5-.1 6.1 0 7.6a5.4 5.4 0 0 0 1.5 3.8 5.4 5.4 0 0 0 3.8 1.5c1.5.1 6.1.1 7.6 0a5.4 5.4 0 0 0 3.8-1.5 5.4 5.4 0 0 0 1.5-3.8c.1-1.5.1-6.1 0-7.6Zm-2 9.2a3.1 3.1 0 0 1-1.8 1.8c-1.2.5-4.1.4-5.3.4s-4.2.1-5.3-.4a3.1 3.1 0 0 1-1.8-1.8c-.5-1.2-.4-4.1-.4-5.4s-.1-4.2.4-5.3a3.1 3.1 0 0 1 1.8-1.8c1.2-.5 4.1-.4 5.3-.4s4.2-.1 5.3.4a3.1 3.1 0 0 1 1.8 1.8c.5 1.2.4 4.1.4 5.3s.1 4.2-.4 5.4Z" },
  { chave: "facebook", nome: "Facebook", d: "M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.3H8v3h2.5V21h3Z" },
  { chave: "linkedin", nome: "LinkedIn", d: "M6.9 8.8H3.6V20h3.3V8.8ZM5.2 3.6a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8ZM20.4 13.9c0-3-1.6-5.4-4.6-5.4a3.9 3.9 0 0 0-3.5 1.9V8.8H9.2V20h3.3v-5.6c0-1.5.3-2.9 2.1-2.9s1.9 1.7 1.9 3V20h3.3l.6-6.1Z" },
  { chave: "youtube", nome: "YouTube", d: "M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2 26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8ZM10 15V9l5.2 3L10 15Z" },
  { chave: "tiktok", nome: "TikTok", d: "M16.6 3h-3.1v12.2a2.6 2.6 0 1 1-2.6-2.6c.3 0 .5 0 .8.1V9.5a5.8 5.8 0 1 0 4.9 5.7V9a7.4 7.4 0 0 0 4.3 1.4V7.3a4.3 4.3 0 0 1-4.3-4.3Z" },
];

/** Mostra "@usuario" a partir do endereço, quando der. */
function rotuloDaRede(url) {
  try {
    const caminho = new URL(url).pathname.split("/").filter(Boolean)[0] || "";
    return caminho ? "@" + caminho.replace(/^@/, "") : "";
  } catch {
    return "";
  }
}

(function inicializarRedes() {
  const ativas = REDES.filter((r) => /^https:\/\//.test(String((CONFIG.REDES || {})[r.chave] || "")));
  const icone = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;

  document.querySelectorAll("[data-redes]").forEach((lista) => {
    if (!ativas.length) {
      const secao = lista.closest("section");
      if (secao) secao.hidden = true;
      return;
    }
    ativas.forEach((r) => {
      const url = CONFIG.REDES[r.chave];
      const a = criar("a", "lp-redes__botao lp-redes__botao--" + r.chave);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.innerHTML = icone(r.d);
      const textos = criar("span", "lp-redes__textos");
      textos.append(criar("strong", "", r.nome), criar("span", "", rotuloDaRede(url) || "Seguir"));
      a.append(textos, criar("span", "lp-redes__seguir", "Seguir"));
      a.addEventListener("click", () => rastrearConversao("clique_rede_social", { rede: r.chave }));
      lista.appendChild(a);
    });
  });

  document.querySelectorAll("[data-redes-icones]").forEach((lista) => {
    ativas.forEach((r) => {
      const a = criar("a", "lp-redes-icone");
      a.href = CONFIG.REDES[r.chave];
      a.target = "_blank";
      a.rel = "noopener";
      a.setAttribute("aria-label", r.nome + " da Expo-Dental Brasil");
      a.innerHTML = icone(r.d);
      a.addEventListener("click", () => rastrearConversao("clique_rede_social", { rede: r.chave }));
      lista.appendChild(a);
    });
  });
})();

/* ============================================================
   CONTAGEM REGRESSIVA até CONFIG.INICIO_DO_EVENTO
============================================================ */
(function inicializarContagem() {
  const blocos = Array.from(document.querySelectorAll("[data-contagem]"));
  if (blocos.length === 0) return;

  const inicio = new Date(CONFIG.INICIO_DO_EVENTO).getTime();
  const fim = new Date(CONFIG.FIM_DO_EVENTO).getTime();
  if (!Number.isFinite(inicio)) {
    blocos.forEach((b) => (b.hidden = true));
    return;
  }

  const doisDigitos = (n) => String(n).padStart(2, "0");
  let timer = null;

  function atualizar() {
    const agora = Date.now();
    const falta = inicio - agora;
    blocos.forEach((bloco) => {
      const contador = bloco.querySelector("[data-contador]");
      const durante = bloco.querySelector("[data-durante]");
      if (falta <= 0) {
        if (contador) contador.hidden = true;
        // Durante o evento: "acontecendo agora". Depois dele: o bloco some.
        const acontecendo = Number.isFinite(fim) && agora <= fim;
        if (durante) durante.hidden = !acontecendo;
        if (!acontecendo) bloco.hidden = true;
        return;
      }
      const total = Math.floor(falta / 1000);
      const valores = {
        dias: Math.floor(total / 86400),
        horas: doisDigitos(Math.floor((total % 86400) / 3600)),
        minutos: doisDigitos(Math.floor((total % 3600) / 60)),
        segundos: doisDigitos(total % 60),
      };
      bloco.querySelectorAll("[data-unidade]").forEach((el) => {
        const v = valores[el.dataset.unidade];
        if (v !== undefined && el.textContent !== String(v)) el.textContent = v;
      });
      bloco.hidden = false;
    });
    if (falta <= 0 && timer) window.clearInterval(timer);
  }

  atualizar();
  timer = window.setInterval(atualizar, 1000);
})();

/* ============================================================
   MAPA: o Google Maps é pesado; só carrega quando o rodapé
   chega perto da tela (deixa a abertura da página bem mais rápida)
============================================================ */
(function carregarMapaQuandoVisivel() {
  const esperas = document.querySelectorAll("[data-mapa]");
  if (!esperas.length) return;

  function trocar(espera) {
    const iframe = document.createElement("iframe");
    iframe.src = espera.dataset.mapa;
    iframe.title = espera.dataset.mapaTitulo || "Mapa";
    iframe.loading = "lazy";
    iframe.referrerPolicy = "no-referrer-when-downgrade";
    espera.replaceWith(iframe);
  }

  if (!("IntersectionObserver" in window)) {
    window.addEventListener("load", () => esperas.forEach(trocar), { once: true });
    return;
  }
  const observador = new IntersectionObserver(
    (entradas) => {
      entradas.forEach((entrada) => {
        if (!entrada.isIntersecting) return;
        observador.unobserve(entrada.target);
        trocar(entrada.target);
      });
    },
    { rootMargin: "300px 0px" }
  );
  esperas.forEach((e) => observador.observe(e));
})();

/* ============================================================
   CADASTRO DE NOVIDADES → /api/newsletter → Gothamzz
============================================================ */
function mostrarStatus(elemento, mensagem, tipo) {
  if (!elemento) return;
  elemento.textContent = mensagem;
  elemento.className = "form__status form__status--" + tipo;
}

function limparStatus(elemento) {
  if (!elemento) return;
  elemento.textContent = "";
  elemento.className = "form__status";
}

/** Validação antes de enviar: marca o 1º campo com problema. */
function validarFormulario(form, status) {
  form.classList.add("form--validado");
  const invalido = Array.from(form.querySelectorAll("input")).find(
    (campo) => campo.name !== "site" && !campo.checkValidity()
  );
  if (!invalido) return true;
  const rotulo = form.querySelector(`label[for="${invalido.id}"]`);
  const nomeDoCampo = rotulo ? rotulo.textContent.replace(/\*/g, "").trim() : "";
  let mensagem = "Confira o campo destacado.";
  if (invalido.type === "checkbox") mensagem = "É necessário aceitar a Política de Privacidade.";
  else if (invalido.type === "email" && invalido.value) mensagem = "Digite um e-mail válido.";
  else if (nomeDoCampo) mensagem = `Preencha o campo "${nomeDoCampo}".`;
  mostrarStatus(status, mensagem, "erro");
  invalido.focus();
  return false;
}

document.querySelectorAll("form[data-form='newsletter']").forEach((form) => {
  const status = form.querySelector(".form__status");
  const botao = form.querySelector("button[type='submit']");
  const textoOriginal = botao ? botao.textContent : "";
  const sucesso = "Pronto! Você vai receber as novidades da Expo-Dental Brasil 2027.";

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    limparStatus(status);
    if (!validarFormulario(form, status)) return;

    const dados = Object.fromEntries(new FormData(form));
    dados.consentimento = !!form.querySelector("[name='consentimento']")?.checked;
    dados.tempo_na_pagina = Date.now() - PAGINA_ABERTA_EM;

    if (dados.site) {
      // Campo-isca preenchido = robô: finge sucesso, não envia nada
      mostrarStatus(status, sucesso, "sucesso");
      form.reset();
      return;
    }

    if (botao) {
      botao.disabled = true;
      botao.textContent = "Enviando...";
    }
    try {
      const resposta = await fetchComTimeout("/api/newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dados),
      });
      const corpo = await resposta.json().catch(() => ({}));
      if (!resposta.ok) throw new Error(corpo.erro || "Não foi possível enviar agora.");
      mostrarStatus(status, corpo.aviso || sucesso, "sucesso");
      rastrearConversao("newsletter_inscricao", { categoria: "newsletter" });
      form.reset();
      form.classList.remove("form--validado");
    } catch (erro) {
      const mensagem =
        erro.name === "AbortError"
          ? "O servidor demorou para responder. Tente novamente."
          : erro.message || "Não foi possível enviar agora.";
      mostrarStatus(status, mensagem, "erro");
    } finally {
      if (botao) {
        botao.disabled = false;
        botao.textContent = textoOriginal;
      }
    }
  });
});
