const express = require('express');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.PORT || 8080;
const API_KEY = process.env.AUTHENTICATION_API_KEY || 'LoucuraDeOfertasSecretKey2026';
const AUTH_DIR = path.join(__dirname, 'auth_info');

let sock = null;
let qrCodeData = null;
let connectionStatus = 'close';
let knownGroups = new Map();
let isConnecting = false;
let reconnectTimer = null;

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, delayMs);
}

async function getActiveWaVersion() {
  try {
    const waVer = await fetchLatestWaWebVersion({});
    if (waVer && Array.isArray(waVer.version) && waVer.version.length === 3) {
      return waVer.version;
    }
  } catch (e) {
    console.log('Aviso ao buscar versão live do WhatsApp Web:', e.message);
  }
  const { version } = await fetchLatestBaileysVersion();
  return version;
}

async function connectToWhatsApp() {
  if (isConnecting) return;
  isConnecting = true;

  try {
    if (sock && sock.ev) {
      try {
        sock.ev.removeAllListeners();
        sock.end(undefined);
      } catch (_) {}
      sock = null;
    }

    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await getActiveWaVersion();
    console.log(`🔄 [WhatsApp] Conectando usando versão WA Web ${version.join('.')}...`);

    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      auth: state,
      browser: Browsers.ubuntu('Chrome'),
      connectTimeoutMs: 30000,
      defaultQueryTimeoutMs: 30000
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        qrCodeData = qr;
        console.log('⚡ [WhatsApp] Novo QR Code gerado pronto para escaneamento!');
      }

      if (connection === 'close') {
        connectionStatus = 'close';
        qrCodeData = null;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const errMsg = lastDisconnect?.error?.message || String(lastDisconnect?.error || 'desconhecido');
        console.log(`❌ Conexão encerrada (status=${statusCode}): ${errMsg}`);

        if (statusCode === DisconnectReason.loggedOut) {
          console.log('🧹 [WhatsApp] Sessão deslogada (401). Limpando auth_info para gerar novo QR Code...');
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          } catch (cleanErr) {
            console.error('Erro ao limpar auth_info:', cleanErr.message);
          }
          scheduleReconnect(3000);
        } else {
          scheduleReconnect(3000);
        }
      } else if (connection === 'open') {
        connectionStatus = 'open';
        qrCodeData = null;
        console.log('🎉 [WhatsApp] Conectado e pronto para disparos com sucesso!');

        // Carrega grupos existentes assim que conecta
        try {
          const chats = await sock.groupFetchAllParticipating();
          knownGroups.clear();
          for (const [id, g] of Object.entries(chats)) {
            knownGroups.set(id, g.subject);
            console.log(`📌 [Grupo Conhecido] ${g.subject} -> ID: ${id}`);
          }
        } catch (e) {
          console.log('Aviso ao carregar grupos iniciais:', e.message);
        }
      }
    });

    // Escuta novas mensagens para registrar os IDs dos grupos em tempo real
    sock.ev.on('messages.upsert', async ({ messages }) => {
      for (const msg of messages) {
        const from = msg.key?.remoteJid || '';
        const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
        if (from.endsWith('@g.us')) {
          console.log(`🎯 [GRUPO ATIVO DETECTADO!] ID: ${from} | Msg: ${text}`);
          knownGroups.set(from, knownGroups.get(from) || 'Grupo Ativo');
        }
      }
    });
  } catch (err) {
    console.error('❌ [WhatsApp] Erro fatal ao inicializar conexão:', err);
    scheduleReconnect(5000);
  } finally {
    isConnecting = false;
  }
}

// 1. Página visual para escanear QR Code ou usar Código de Pareamento no navegador
app.get('/qrcode', async (req, res) => {
  if (connectionStatus === 'open') {
    return res.send(`
      <html><body style="font-family:sans-serif;text-align:center;padding:50px;background:#f0fdf4;">
        <h1 style="color:#16a34a;">✅ WhatsApp Conectado com Sucesso!</h1>
        <p style="color:#374151;">O robô já está autenticado e pronto para postar no grupo.</p>
        <p><a href="/groups" style="color:#2563eb;text-decoration:none;font-weight:bold;">Ver Grupos Detectados</a></p>
      </body></html>
    `);
  }

  const qrImageUrl = qrCodeData ? await QRCode.toDataURL(qrCodeData) : null;
  res.send(`
    <html>
    <head><title>Conectar WhatsApp - Loucura de Ofertas</title></head>
    <body style="font-family:sans-serif;text-align:center;padding:30px 20px;background:#f8fafc;">
      <h2 style="color:#0f172a;margin-bottom:6px;">Conectar WhatsApp do Loucura de Ofertas</h2>
      <p style="color:#64748b;margin-top:0;">Escolha a forma mais fácil para você conectar:</p>

      <div style="max-width:440px;margin:20px auto;background:white;padding:25px;border-radius:16px;box-shadow:0 10px 25px rgba(0,0,0,0.06);border:1px solid #e2e8f0;">
        <h3 style="color:#1e293b;margin-top:0;">Opção 1: Escanear QR Code</h3>
        <p style="color:#64748b;font-size:13px;">WhatsApp > Aparelhos conectados > Conectar um aparelho</p>
        
        <div style="margin:12px auto;padding:12px;display:inline-block;background:#f1f5f9;border-radius:12px;">
          ${qrImageUrl ? `<img id="qrImg" src="${qrImageUrl}" style="width:260px;height:260px;display:block;" />` : '<div style="width:260px;height:260px;display:flex;align-items:center;justify-content:center;color:#64748b;">Gerando QR Code...</div>'}
        </div>
        <p style="color:#94a3b8;font-size:11px;margin:4px 0 0 0;">O QR Code atualiza a cada 15 segundos.</p>

        <div style="margin-top:24px;padding-top:20px;border-top:1px dashed #cbd5e1;">
          <h3 style="color:#1e293b;margin-bottom:6px;">Opção 2: Código por Número de Celular</h3>
          <p style="color:#64748b;font-size:13px;margin-top:0;">Não quer escanear a tela? Digite seu número com DDD:</p>
          
          <div style="display:flex;gap:8px;margin-top:10px;">
            <input id="phoneInput" type="text" placeholder="Ex: 5511999998888" style="flex:1;padding:10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;outline:none;" />
            <button onclick="solicitarCodigo(this)" style="background:#2563eb;color:white;border:none;padding:10px 14px;border-radius:8px;font-weight:bold;cursor:pointer;">Gerar Código</button>
          </div>

          <div id="codeDisplay" style="margin-top:16px;padding:12px;background:#f0fdf4;border:1px solid #86efac;border-radius:10px;display:none;">
            <span style="font-size:12px;color:#166534;font-weight:bold;">Digite este código no seu WhatsApp:</span><br/>
            <div id="codeVal" style="font-size:26px;font-weight:bold;letter-spacing:4px;color:#15803d;margin-top:4px;font-family:monospace;"></div>
            <p style="font-size:11px;color:#166534;margin:4px 0 0 0;">No celular: Aparelhos conectados > Conectar com número de telefone</p>
          </div>
        </div>
      </div>

      <script>
        async function solicitarCodigo(btn) {
          const num = document.getElementById('phoneInput').value.replace(/\\D/g, '');
          if (!num || num.length < 10) return alert('Digite o número completo com DDD (ex: 5511999998888)');
          btn.innerText = 'Gerando...';
          try {
            const r = await fetch('/pair?phone=' + num);
            const d = await r.json();
            if (d.pairingCode) {
              document.getElementById('codeVal').innerText = d.pairingCode;
              document.getElementById('codeDisplay').style.display = 'block';
              btn.innerText = 'Gerado!';
            } else {
              alert(d.error || 'Erro ao gerar código');
              btn.innerText = 'Gerar Código';
            }
          } catch(e) {
            alert('Erro: ' + e.message);
            btn.innerText = 'Gerar Código';
          }
        }

        // Atualiza a página apenas se o usuário não estiver usando o formulário de código
        setTimeout(() => {
          if (!document.getElementById('codeVal')?.innerText) {
            location.reload();
          }
        }, 15000);
      </script>
    </body>
    </html>
  `);
});

// Endpoint para gerar o código de pareamento por número de telefone
app.get('/pair', async (req, res) => {
  const phone = String(req.query.phone || '').replace(/\D/g, '');
  if (!phone || phone.length < 10) {
    return res.status(400).json({ error: 'Informe o telefone completo na query: ?phone=5511999998888' });
  }
  if (connectionStatus === 'open') {
    return res.json({ success: true, message: 'WhatsApp já conectado!' });
  }
  if (!sock) {
    return res.status(503).json({ error: 'WhatsApp ainda está inicializando. Tente em 3 segundos.' });
  }
  try {
    const code = await sock.requestPairingCode(phone);
    console.log(`🔑 [WhatsApp] Código de pareamento gerado para ${phone}: ${code}`);
    res.json({ success: true, pairingCode: code });
  } catch (err) {
    console.error('Erro ao gerar código de pareamento:', err);
    res.status(500).json({ error: err.message });
  }
});

// 2. Health check
function healthPayload() {
  return {
    status: 'online',
    whatsapp: connectionStatus,
    qrcode_available: Boolean(qrCodeData),
    groups_count: knownGroups.size
  };
}

app.get('/', (req, res) => res.json(healthPayload()));
app.get('/health', (req, res) => res.json(healthPayload()));

// 3. Endpoint visual e JSON para listar grupos
app.get('/groups', async (req, res) => {
  if (connectionStatus !== 'open' || !sock) {
    return res.status(503).json({ error: 'WhatsApp desconectado.' });
  }

  try {
    const chats = await sock.groupFetchAllParticipating();
    const result = Object.values(chats).map(g => ({
      id: g.id,
      name: g.subject,
      participants: g.participants ? g.participants.length : 0
    }));

    if (req.headers['accept']?.includes('text/html')) {
      const listHtml = result.map(g => `
        <li style="margin:12px 0;padding:12px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;list-style:none;">
          <strong style="color:#0f172a;font-size:16px;">${g.name}</strong><br/>
          <span style="font-family:monospace;color:#dc2626;font-size:14px;background:#fee2e2;padding:2px 6px;border-radius:4px;">${g.id}</span>
          <span style="color:#64748b;font-size:12px;margin-left:8px;">(${g.participants} membros)</span>
        </li>
      `).join('');

      return res.send(`
        <html><body style="font-family:sans-serif;max-width:600px;margin:40px auto;padding:20px;">
          <h2 style="color:#0f172a;">Grupos Detectados no WhatsApp</h2>
          <ul style="padding:0;">${listHtml || '<p>Nenhum grupo encontrado ainda.</p>'}</ul>
        </body></html>
      `);
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Entrar no grupo via código de convite
app.post('/join-group', async (req, res) => {
  const authHeader = req.headers['apikey'] || req.headers['authorization'];
  if (authHeader !== API_KEY) {
    return res.status(401).json({ error: 'Não autorizado. Chave API inválida.' });
  }

  if (connectionStatus !== 'open' || !sock) {
    return res.status(503).json({ error: 'WhatsApp desconectado.' });
  }

  const { inviteCode } = req.body || {};
  if (!inviteCode || typeof inviteCode !== 'string') {
    return res.status(400).json({ error: 'inviteCode é obrigatório.' });
  }

  try {
    const cleanCode = inviteCode.replace('https://chat.whatsapp.com/', '').split('?')[0].trim();
    const groupId = await sock.groupAcceptInvite(cleanCode);
    res.json({ success: true, groupId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Endpoint de Envio de Oferta (com ou sem foto)
app.post('/send-deal', async (req, res) => {
  const authHeader = req.headers['apikey'] || req.headers['authorization'];
  if (authHeader !== API_KEY) {
    return res.status(401).json({ error: 'Não autorizado. Chave API inválida.' });
  }

  if (connectionStatus !== 'open' || !sock) {
    return res.status(503).json({ error: 'WhatsApp desconectado. Escaneie o QR Code em /qrcode' });
  }

  const { groupId, text, imageUrl } = req.body || {};
  if (!groupId || !text) {
    return res.status(400).json({ error: 'groupId e text são obrigatórios.' });
  }

  const jid = groupId.includes('@') ? groupId : `${groupId}@g.us`;

  try {
    if (imageUrl) {
      let imagePayload;
      if (typeof imageUrl === 'string' && imageUrl.startsWith('data:')) {
        const base64Data = imageUrl.split(';base64,').pop();
        imagePayload = Buffer.from(base64Data, 'base64');
      } else {
        imagePayload = { url: imageUrl };
      }

      try {
        await sock.sendMessage(jid, {
          image: imagePayload,
          caption: text
        });
      } catch (imgErr) {
        console.warn('Aviso ao enviar oferta com imagem no WhatsApp, enviando texto puro:', imgErr.message);
        await sock.sendMessage(jid, { text });
      }
    } else {
      await sock.sendMessage(jid, { text });
    }

    res.json({ success: true, message: 'Oferta enviada com sucesso ao WhatsApp!' });
  } catch (error) {
    console.error('Erro ao enviar mensagem:', error);
    res.status(500).json({ error: error.message });
  }
});

// Inicia conexão Baileys e servidor Express
connectToWhatsApp();
app.listen(PORT, () => {
  console.log(`🚀 [Loucura WhatsApp Gateway] Rodando na porta ${PORT}`);
});
