import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB por áudio
});

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

const mailer = process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD
  ? nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
    })
  : null;

async function notifyNewBriefing(clientName, clientArea) {
  if (!mailer) return;
  try {
    await mailer.sendMail({
      from: process.env.GMAIL_USER,
      to: process.env.GMAIL_USER,
      subject: `Novo briefing recebido: ${clientName}`,
      text: `${clientName}${clientArea ? ' (' + clientArea + ')' : ''} acabou de enviar um briefing.\n\nAcesse a área da equipe pra ver as respostas.`
    });
  } catch (err) {
    console.error('Não consegui enviar o e-mail de notificação:', err.message);
  }
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

// Recebe um áudio, manda pro Groq transcrever, devolve o texto.
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Nenhum áudio recebido.' });
    }

    const form = new FormData();
    form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype }), 'gravacao.webm');
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'pt');

    const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: form
    });

    if (!groqRes.ok) {
      const detail = await groqRes.text();
      console.error('Erro do Groq:', detail);
      return res.status(502).json({ error: 'Não consegui transcrever esse áudio agora.' });
    }

    const data = await groqRes.json();
    res.json({ text: data.text || '' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro interno ao transcrever.' });
  }
});

// Salva um briefing completo no Supabase.
app.post('/api/briefings', async (req, res) => {
  const { clientName, clientArea, answers } = req.body || {};
  if (!clientName || !answers) {
    return res.status(400).json({ error: 'Dados incompletos.' });
  }

  const { data, error } = await supabase
    .from('briefings')
    .insert({ client_name: clientName, client_area: clientArea || '', answers })
    .select('id')
    .single();

  if (error) {
    console.error(error);
    return res.status(500).json({ error: 'Não consegui salvar o briefing.' });
  }

  notifyNewBriefing(clientName, clientArea);
  res.json({ id: data.id });
});

// Lista todos os briefings (área da equipe) — protegido por senha simples.
app.get('/api/briefings', async (req, res) => {
  if (req.query.passcode !== process.env.ADMIN_PASSCODE) {
    return res.status(401).json({ error: 'Senha incorreta.' });
  }

  const { data, error } = await supabase
    .from('briefings')
    .select('id, client_name, client_area, answers, submitted_at')
    .order('submitted_at', { ascending: false });

  if (error) {
    console.error(error);
    return res.status(500).json({ error: 'Não consegui carregar os briefings.' });
  }

  res.json(data);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
