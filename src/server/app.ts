import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { RUBRICAS_SISTEMA } from '../data/initialData';
import {
  processarFolhaEmpregado,
  empregadoElegivelNaCompetencia,
  calcularValorRubricaEvento,
  SALARIO_MINIMO_NACIONAL,
  TETO_INSS,
  TETO_DESCONTO_INSS,
  LIMITE_SALARIO_FAMILIA,
  VALOR_COTA_SALARIO_FAMILIA,
} from '../services/calculosTrabalhistas';
import { calcularFeriasComApropriacao, calcularRescisaoCompleta } from '../services/calculosFeriasRescisao';
import { Empresa, Empregado, Rubrica, FolhaEmpregado, CompetenciaFolha, LancamentoVariavel, PeriodoFerias, RescisaoSimulada, ContratoDocumento, Afastamento, ItemAgendaObrigacao, ESocialEvento, MovimentacaoMensalEmpresa } from '../types/dp';
import { validarCNPJ, validarCPF } from '../utils/formatters';

try {
  dotenv.config();
} catch {
  // Ignora erro caso .env não exista no ambiente serverless
}

const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.VERCEL_ENV ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.NOW_REGION
);
const DATA_DIR = IS_SERVERLESS ? '/tmp' : path.join(process.cwd(), 'data');
const WORKSPACES_DIR = path.resolve(DATA_DIR, 'workspaces');

const DEFAULT_FIREBASE_PROJECT_ID = 'magnificent-courier-bskhn';

function carregarFirebaseProjectId(): string {
  const fromEnv = (process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (cfg && typeof cfg.projectId === 'string' && cfg.projectId.trim()) {
        return cfg.projectId.trim();
      }
    }
  } catch (err) {
    console.warn('Aviso ao ler firebase-applet-config.json:', err);
  }
  return DEFAULT_FIREBASE_PROJECT_ID;
}

const FIREBASE_PROJECT_ID = carregarFirebaseProjectId();
const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let certsCache: { certs: Record<string, string>; expiresAt: number } = {
  certs: {},
  expiresAt: 0,
};

const verifiedTokenCache = new Map<string, { uid: string; expiresAt: number }>();
let hydrogenQuotaCooldownUntil = 0;

async function obterCertificadosFirebase(forceRefresh: boolean = false): Promise<Record<string, string>> {
  const agora = Date.now();
  if (!forceRefresh && certsCache.expiresAt > agora && Object.keys(certsCache.certs).length > 0) {
    return certsCache.certs;
  }
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) {
    if (Object.keys(certsCache.certs).length > 0) {
      return certsCache.certs;
    }
    throw new Error(`Falha ao consultar chaves públicas do Firebase Auth (HTTP ${resp.status}).`);
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 3600;
  const certs = (await resp.json()) as Record<string, string>;
  certsCache = {
    certs,
    expiresAt: agora + maxAgeSec * 1000,
  };
  return certs;
}

function decodeBase64Url(segment: string): Buffer {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export async function verificarTokenFirebase(token: string): Promise<string> {
  if (!token || typeof token !== 'string') {
    throw new Error('Token de autenticação ausente.');
  }
  if (!FIREBASE_PROJECT_ID) {
    throw new Error('Projeto Firebase não configurado no servidor.');
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const cached = verifiedTokenCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.uid;
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de token inválido.');
  }
  const [headerB64, payloadB64, signatureB64] = parts;

  let header: any;
  let payload: any;
  try {
    header = JSON.parse(decodeBase64Url(headerB64).toString('utf-8'));
    payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf-8'));
  } catch {
    throw new Error('Não foi possível decodificar o token de autenticação.');
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Cabeçalho do token de autenticação inválido.');
  }

  const agoraSec = Math.floor(Date.now() / 1000);
  if (payload?.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Público (aud) do token inválido.');
  }
  if (payload?.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Emissor (iss) do token inválido.');
  }
  if (typeof payload?.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Identificador de usuário (sub) inválido.');
  }
  if (typeof payload?.exp !== 'number' || payload.exp <= agoraSec) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  if (typeof payload?.iat !== 'number' || payload.iat > agoraSec + 120) {
    throw new Error('Timestamp de emissão (iat) inválido.');
  }
  if (typeof payload?.auth_time !== 'number' || payload.auth_time > agoraSec + 120) {
    throw new Error('Timestamp de autenticação (auth_time) inválido.');
  }

  let certs = await obterCertificadosFirebase(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await obterCertificadosFirebase(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Chave pública de assinatura não reconhecida.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBuf = decodeBase64Url(signatureB64);
  const assinaturaValida = verifier.verify(certPem, sigBuf);
  if (!assinaturaValida) {
    throw new Error('Assinatura do token de autenticação inválida.');
  }

  verifiedTokenCache.set(tokenHash, {
    uid: payload.sub,
    expiresAt: Math.min(payload.exp * 1000, Date.now() + 60_000),
  });
  if (verifiedTokenCache.size > 500) {
    const firstKey = verifiedTokenCache.keys().next().value;
    if (firstKey) verifiedTokenCache.delete(firstKey);
  }

  return payload.sub;
}

// Interface para o banco persistente por usuário
export interface DatabaseSchema {
  empresas: Empresa[];
  empregados: Empregado[];
  rubricas: Rubrica[];
  lancamentos: LancamentoVariavel[];
  folhasCalculadas: FolhaEmpregado[];
  competenciasStatus: Record<string, CompetenciaFolha>; // key: `${empresaId}_${competencia}`
  ferias: PeriodoFerias[];
  rescisoes: RescisaoSimulada[];
  documentos: ContratoDocumento[];
  afastamentos: Afastamento[];
  agenda: ItemAgendaObrigacao[];
  esocial: ESocialEvento[];
  movimentacoes: MovimentacaoMensalEmpresa[];
  importacoesRegistradas: string[]; // Hash/nomes para prevenir reimportação duplicada
  auditoriaLogs: { id: string; dataHora: string; usuario: string; acao: string; detalhes: any }[];
}

export function criarWorkspaceVazio(): DatabaseSchema {
  return {
    empresas: [],
    empregados: [],
    rubricas: [...RUBRICAS_SISTEMA],
    lancamentos: [],
    folhasCalculadas: [],
    competenciasStatus: {},
    ferias: [],
    rescisoes: [],
    documentos: [],
    afastamentos: [],
    agenda: [],
    esocial: [],
    movimentacoes: [],
    importacoesRegistradas: [],
    auditoriaLogs: [],
  };
}

function normalizarWorkspace(raw: any): DatabaseSchema {
  const base = criarWorkspaceVazio();
  if (!raw || typeof raw !== 'object') return base;
  return {
    empresas: Array.isArray(raw.empresas) ? raw.empresas : [],
    empregados: Array.isArray(raw.empregados) ? raw.empregados : [],
    rubricas: Array.isArray(raw.rubricas) && raw.rubricas.length > 0 ? raw.rubricas : base.rubricas,
    lancamentos: Array.isArray(raw.lancamentos) ? raw.lancamentos : [],
    folhasCalculadas: Array.isArray(raw.folhasCalculadas) ? raw.folhasCalculadas : [],
    competenciasStatus:
      raw.competenciasStatus && typeof raw.competenciasStatus === 'object' && !Array.isArray(raw.competenciasStatus)
        ? raw.competenciasStatus
        : {},
    ferias: Array.isArray(raw.ferias) ? raw.ferias : [],
    rescisoes: Array.isArray(raw.rescisoes) ? raw.rescisoes : [],
    documentos: Array.isArray(raw.documentos) ? raw.documentos : [],
    afastamentos: Array.isArray(raw.afastamentos) ? raw.afastamentos : [],
    agenda: Array.isArray(raw.agenda) ? raw.agenda : [],
    esocial: Array.isArray(raw.esocial) ? raw.esocial : [],
    movimentacoes: Array.isArray(raw.movimentacoes) ? raw.movimentacoes : [],
    importacoesRegistradas: Array.isArray(raw.importacoesRegistradas) ? raw.importacoesRegistradas : [],
    auditoriaLogs: Array.isArray(raw.auditoriaLogs) ? raw.auditoriaLogs : [],
  };
}

interface WorkspaceContext {
  uid: string;
  file: string;
  db: DatabaseSchema;
}

const workspaceStorage = new AsyncLocalStorage<WorkspaceContext>();
const workspacesCache = new Map<string, WorkspaceContext>();

export function carregarWorkspaceUsuario(uid: string): WorkspaceContext {
  const safeUid = String(uid || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safeUid) {
    throw new Error('Identificador de usuário inválido.');
  }

  const existenteMem = workspacesCache.get(safeUid);
  if (existenteMem) {
    return existenteMem;
  }

  try {
    if (!fs.existsSync(WORKSPACES_DIR)) {
      fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
    }
  } catch (err) {
    console.warn('Aviso ao criar diretório de workspaces:', err);
  }

  const resolvedFile = path.resolve(WORKSPACES_DIR, `${safeUid}.json`);
  if (!resolvedFile.startsWith(WORKSPACES_DIR + path.sep)) {
    throw new Error('Caminho de workspace inválido.');
  }

  let schema: DatabaseSchema;
  if (fs.existsSync(resolvedFile)) {
    try {
      const content = fs.readFileSync(resolvedFile, 'utf-8');
      schema = normalizarWorkspace(JSON.parse(content));
    } catch (err) {
      console.error(`Erro ao ler workspace do usuário ${safeUid}, recriando limpo:`, err);
      schema = criarWorkspaceVazio();
    }
  } else {
    // Primeiro acesso do usuário: inicia 100% zerado (sem empresas nem empregados)
    schema = criarWorkspaceVazio();
    try {
      fs.writeFileSync(resolvedFile, JSON.stringify(schema, null, 2), 'utf-8');
    } catch (err) {
      console.warn('Aviso ao gravar workspace inicial vazio em disco:', err);
    }
  }

  const ctx: WorkspaceContext = {
    uid: safeUid,
    file: resolvedFile,
    db: schema,
  };
  workspacesCache.set(safeUid, ctx);
  return ctx;
}

const fallbackWorkspace = criarWorkspaceVazio();

function getActiveDb(): DatabaseSchema {
  return workspaceStorage.getStore()?.db || fallbackWorkspace;
}

const db: DatabaseSchema = new Proxy(fallbackWorkspace, {
  get(_target, prop, receiver) {
    return Reflect.get(getActiveDb(), prop, receiver);
  },
  set(_target, prop, value, receiver) {
    return Reflect.set(getActiveDb(), prop, value, receiver);
  },
  deleteProperty(_target, prop) {
    return Reflect.deleteProperty(getActiveDb(), prop);
  },
  has(_target, prop) {
    return Reflect.has(getActiveDb(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(getActiveDb());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getActiveDb(), prop);
  },
});

function salvarDB() {
  const ctx = workspaceStorage.getStore();
  if (!ctx) return;
  try {
    if (!fs.existsSync(WORKSPACES_DIR)) {
      fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
    }
    fs.writeFileSync(ctx.file, JSON.stringify(ctx.db, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso ao salvar workspace do usuário em disco:', err);
  }
}

function parseNumeroSeguro(val: any, fallback: number = 0): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/\s/g, '');
    if (!cleaned) return fallback;
    const normalized = cleaned.includes(',') && cleaned.includes('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : fallback;
  }
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function sincronizarContextoEmpresaEmpregados(empresaPayload?: any, empregadoPayload?: any, empregadosPayload?: any[]) {
  if (empresaPayload && empresaPayload.id && !db.empresas.some(e => e.id === empresaPayload.id)) {
    db.empresas.push(empresaPayload as Empresa);
  }
  if (empregadoPayload && empregadoPayload.id && !db.empregados.some(e => e.id === empregadoPayload.id)) {
    db.empregados.push(empregadoPayload as Empregado);
  }
  if (Array.isArray(empregadosPayload)) {
    for (const empPay of empregadosPayload) {
      if (empPay && empPay.id && !db.empregados.some(e => e.id === empPay.id)) {
        db.empregados.push(empPay as Empregado);
      }
    }
  }
}

function calcularValorLancamentoServidor(
  emp: Empregado | undefined,
  rubricaCodigo: string,
  referencia: number,
  unidadeReferencia: string,
  valorInformado: number
): number {
  const unidadeNorm =
    unidadeReferencia === 'HORAS' ||
    unidadeReferencia === 'DIAS' ||
    unidadeReferencia === 'PERCENTUAL' ||
    unidadeReferencia === 'VALOR'
      ? unidadeReferencia
      : 'VALOR';
  return calcularValorRubricaEvento({
    rubricaCodigo,
    referencia,
    unidadeReferencia: unidadeNorm,
    valorManual: valorInformado,
    empregado: emp,
  });
}

// Recalcula e sincroniza folha de pagamento e status da competência em memória/disco
function recalcularCompetenciaInterna(empresaId: string, competencia: string, empregadoId?: string) {
  const empresa = db.empresas.find(e => e.id === empresaId);
  if (!empresa) return;

  const compKey = `${empresaId}_${competencia}`;
  const compStatus = db.competenciasStatus[compKey];
  if (compStatus && compStatus.status === 'FECHADA') return;

  let empregadosParaCalcular = db.empregados.filter(
    e => e.empresaId === empresaId && e.status !== 'em_admissao' && e.status !== 'desligado'
  );
  if (empregadoId) {
    empregadosParaCalcular = empregadosParaCalcular.filter(e => e.id === empregadoId);
  } else {
    empregadosParaCalcular = empregadosParaCalcular.filter(e => empregadoElegivelNaCompetencia(e, competencia));
  }

  const tipoFolha = compStatus?.tipoFolha || 'MENSAL';

  if (!empregadoId) {
    const elegiveisIds = new Set(empregadosParaCalcular.map(e => e.id));
    db.folhasCalculadas = db.folhasCalculadas.filter(f => {
      if (f.competencia !== competencia || f.tipoFolha !== tipoFolha) return true;
      const emp = db.empregados.find(e => e.id === f.empregadoId);
      if (!emp || emp.empresaId !== empresaId) return true;
      return elegiveisIds.has(emp.id);
    });
  }

  for (const emp of empregadosParaCalcular) {
    const lancs = db.lancamentos.filter(l => l.empregadoId === emp.id && l.competencia === competencia);
    const folha = processarFolhaEmpregado(emp, empresa, competencia, lancs, tipoFolha);

    db.folhasCalculadas = db.folhasCalculadas.filter(
      f => !(f.empregadoId === emp.id && f.competencia === competencia && f.tipoFolha === tipoFolha)
    );
    db.folhasCalculadas.push(folha);
  }

  // Atualiza totais consolidados da competência
  const todasFolhasComp = db.folhasCalculadas.filter(
    f => f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
  );

  const ativosCount = db.empregados.filter(
    e => e.empresaId === empresaId && empregadoElegivelNaCompetencia(e, competencia)
  ).length;

  db.competenciasStatus[compKey] = {
    id: compStatus?.id || `comp-${empresaId}-${competencia.replace('/', '')}`,
    empresaId,
    competencia,
    status: compStatus?.status === 'FECHADA' ? 'FECHADA' : (compStatus?.status || 'EM_CONFERENCIA'),
    tipoFolha,
    parcela13: compStatus?.parcela13,
    totalEmpregadosAtivos: ativosCount,
    totalCalculados: todasFolhasComp.length,
    totalProventos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalProventos, 0) * 100) / 100,
    totalDescontos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalDescontos, 0) * 100) / 100,
    totalLiquido: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.valorLiquido, 0) * 100) / 100,
    totalEncargosEmpresa: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.totalEncargos, 0) * 100) / 100,
    totalFGTS: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.fgtsDevido, 0) * 100) / 100,
    errosBloqueantes: compStatus?.errosBloqueantes || [],
    alertasRevisao: compStatus?.alertasRevisao || [],
  };

  salvarDB();
}

export const app = express();
const jsonBodyParser = express.json({ limit: '10mb' });
app.use((req, res, next) => {
  if ((req as any)._body) return next();
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      try {
        req.body = JSON.parse(req.body);
      } catch {
        // mantém como string se não for JSON
      }
    } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(req.body)) {
      try {
        req.body = JSON.parse(req.body.toString('utf-8'));
      } catch {
        // mantém buffer
      }
    }
    (req as any)._body = true;
    return next();
  }
  return jsonBodyParser(req, res, next);
});

  function obterGeminiApiKey(): string {
    const candidates = [
      process.env.GEMINI_API_KEY,
      process.env.GOOGLE_API_KEY,
      process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    ];
    for (const raw of candidates) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
      if (cleaned && cleaned !== 'MY_GEMINI_API_KEY') {
        return cleaned;
      }
    }
    return '';
  }

  // API Routes
  app.get('/api/status', (_req, res) => {
    res.json({
      ok: true,
      version: '1.0.0',
      time: new Date().toISOString(),
      serverless: IS_SERVERLESS,
      firebaseConfigured: Boolean(FIREBASE_PROJECT_ID),
      geminiConfigured: Boolean(obterGeminiApiKey()),
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: '1.0.0',
      time: new Date().toISOString(),
      serverless: IS_SERVERLESS,
      firebaseConfigured: Boolean(FIREBASE_PROJECT_ID),
      geminiConfigured: Boolean(obterGeminiApiKey()),
    });
  });

  // Middleware de autenticação e isolamento de workspace por usuário Firebase
  app.use('/api', async (req, res, next) => {
    if (
      req.path === '/status' ||
      req.path === '/health' ||
      req.path.startsWith('/cnpj/')
    ) {
      return next();
    }

    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ error: 'Autenticação necessária para acessar sua conta.' });
    }

    try {
      const uid = await verificarTokenFirebase(token);
      const ctx = carregarWorkspaceUsuario(uid);
      return workspaceStorage.run(ctx, () => next());
    } catch (err: any) {
      return res.status(401).json({
        error: err?.message || 'Sessão inválida ou expirada. Faça login novamente.',
      });
    }
  });

  // Empresas: Listagem
  app.get('/api/empresas', (_req, res) => {
    res.json(db.empresas);
  });

  // Empresas: Cadastro com validação de CNPJ ou CPF e unicidade
  app.post('/api/empresas', (req, res) => {
    const { cnpj, razaoSocial, tipoInscricao } = req.body;
    if (!razaoSocial || !razaoSocial.trim()) {
      return res.status(400).json({ error: 'Razão Social / Nome do Empregador é obrigatório.' });
    }
    if (!cnpj) {
      return res.status(400).json({ error: 'CNPJ ou CPF é obrigatório.' });
    }

    const docLimpo = String(cnpj).replace(/\D/g, '');
    const ehCPF = tipoInscricao === 'CPF' || (tipoInscricao !== 'CNPJ' && docLimpo.length === 11);

    if (ehCPF) {
      if (docLimpo.length !== 11) {
        return res.status(400).json({ error: 'CPF inválido. Deve conter 11 dígitos numéricos.' });
      }
      if (!validarCPF(docLimpo)) {
        return res.status(400).json({ error: 'Dígitos verificadores do CPF são inválidos.' });
      }
    } else {
      if (docLimpo.length !== 14) {
        return res.status(400).json({ error: 'CNPJ inválido. Deve conter 14 dígitos numéricos.' });
      }
      if (!validarCNPJ(docLimpo)) {
        return res.status(400).json({ error: 'Dígitos verificadores do CNPJ são inválidos.' });
      }
    }

    // Verifica duplicidade de documento
    const jaExiste = db.empresas.some(e => e.cnpj.replace(/\D/g, '') === docLimpo);
    if (jaExiste) {
      return res.status(409).json({
        error: ehCPF
          ? 'Já existe um empregador cadastrado com este CPF.'
          : 'Já existe uma empresa cadastrada com este CNPJ.',
      });
    }

    const novaEmpresa: Empresa = {
      id: `emp-${Date.now()}`,
      razaoSocial: razaoSocial.trim(),
      nomeFantasia: req.body.nomeFantasia?.trim() || razaoSocial.trim(),
      tipoInscricao: ehCPF ? 'CPF' : 'CNPJ',
      cnpj: docLimpo,
      inscricaoEstadual: req.body.inscricaoEstadual || 'ISENTO',
      inscricaoMunicipal: req.body.inscricaoMunicipal || '',
      codigoMunicipio: req.body.codigoMunicipio || '',
      regimeTributario: req.body.regimeTributario || (ehCPF ? 'EMPREGADOR_DOMESTICO' : 'SIMPLES_NACIONAL'),
      fpas: req.body.fpas || (ehCPF ? '868' : '507'),
      aliquotaRat: Number(req.body.aliquotaRat ?? (ehCPF ? 0.8 : 2.0)),
      fap: Number(req.body.fap ?? 1.0),
      aliquotaTerceiros: Number(req.body.aliquotaTerceiros ?? 0),
      cnaePrincipal:
        req.body.cnaePrincipal ||
        (ehCPF
          ? '9700-5/00 - Serviços domésticos'
          : '6201-5/01 - Desenvolvimento de programas de computador sob encomenda'),
      endereco: req.body.endereco || {
        logradouro: '',
        numero: '',
        bairro: '',
        cidade: '',
        uf: 'SP',
        cep: '',
      },
      contatoResponsavel: req.body.contatoResponsavel || {
        nome: '',
        email: '',
        telefone: '',
      },
      bancoConvenio: req.body.bancoConvenio || '',
      configuracoesFolha: req.body.configuracoesFolha || {
        diaPagamentoSalario: 5,
        diaAdiantamento: 20,
        percentualAdiantamento: 40,
        diaVencimentoFGTS: 20,
        diaVencimentoDCTFWeb: 15,
      },
      status: 'ativa',
    };

    db.empresas.push(novaEmpresa);
    salvarDB();
    res.status(201).json(novaEmpresa);
  });

  // Empresas: Edição
  app.put('/api/empresas/:id', (req, res) => {
    const idx = db.empresas.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Empresa não encontrada.' });

    if (req.body.cnpj) {
      const docLimpo = String(req.body.cnpj).replace(/\D/g, '');
      const ehCPF =
        req.body.tipoInscricao === 'CPF' ||
        (req.body.tipoInscricao !== 'CNPJ' && docLimpo.length === 11);

      if (ehCPF) {
        if (docLimpo.length !== 11 || !validarCPF(docLimpo)) {
          return res.status(400).json({ error: 'CPF informado é inválido.' });
        }
      } else {
        if (docLimpo.length !== 14 || !validarCNPJ(docLimpo)) {
          return res.status(400).json({ error: 'CNPJ informado é inválido.' });
        }
      }

      const duplicado = db.empresas.some(
        e => e.id !== req.params.id && e.cnpj.replace(/\D/g, '') === docLimpo
      );
      if (duplicado) {
        return res.status(409).json({
          error: ehCPF
            ? 'Já existe outro empregador cadastrado com este CPF.'
            : 'Já existe outra empresa cadastrada com este CNPJ.',
        });
      }
      req.body.cnpj = docLimpo;
      req.body.tipoInscricao = ehCPF ? 'CPF' : 'CNPJ';
    }

    db.empresas[idx] = { ...db.empresas[idx], ...req.body };
    salvarDB();
    res.json(db.empresas[idx]);
  });

  // Empresas: Inativar ou Reativar
  app.patch('/api/empresas/:id/status', (req, res) => {
    const empresa = db.empresas.find(e => e.id === req.params.id);
    if (!empresa) return res.status(404).json({ error: 'Empresa não encontrada.' });

    empresa.status = req.body.status === 'inativa' ? 'inativa' : 'ativa';
    salvarDB();
    res.json(empresa);
  });

  // Empresas: Exclusão com proteção de vínculos e suporte a exclusão forçada (?force=true)
  app.delete('/api/empresas/:id', (req, res) => {
    const { id } = req.params;
    const force = req.query.force === 'true';
    const empresa = db.empresas.find(e => e.id === id);
    if (!empresa) return res.status(404).json({ error: 'Empresa não encontrada.' });

    const empsVinculados = db.empregados.filter(e => e.empresaId === id);
    const empIds = new Set(empsVinculados.map(e => e.id));
    const folhasVinculadas = db.folhasCalculadas.filter(f => empIds.has(f.empregadoId));
    const feriasVinculadas = db.ferias.filter(f => f.empresaId === id);
    const rescisoesVinculadas = db.rescisoes.filter(r => r.empresaId === id);

    const totalVinculos = empsVinculados.length + folhasVinculadas.length + feriasVinculadas.length + rescisoesVinculadas.length;

    if (totalVinculos > 0 && !force) {
      return res.status(400).json({
        error: `A empresa "${empresa.razaoSocial}" possui registros vinculados no banco de dados.`,
        motivo: 'Você pode inativar a empresa para manter o histórico fiscal ou confirmar a exclusão permanente removendo todos os vínculos.',
        vinculos: {
          colaboradores: empsVinculados.length,
          folhasCalculadas: folhasVinculadas.length,
          periodosFerias: feriasVinculadas.length,
          rescisoes: rescisoesVinculadas.length,
        },
        podeInativar: true,
        podeForcar: true,
      });
    }

    // Remove a empresa e todos os registros vinculados
    db.lancamentos = db.lancamentos.filter(l => !empIds.has(l.empregadoId));
    db.folhasCalculadas = db.folhasCalculadas.filter(f => !empIds.has(f.empregadoId));
    db.empregados = db.empregados.filter(e => e.empresaId !== id);
    db.ferias = db.ferias.filter(f => f.empresaId !== id);
    db.rescisoes = db.rescisoes.filter(r => r.empresaId !== id);
    db.documentos = db.documentos.filter(d => d.empresaId !== id);
    db.afastamentos = db.afastamentos.filter(a => a.empresaId !== id);
    db.agenda = db.agenda.filter(a => a.empresaId !== id);
    db.esocial = db.esocial.filter(e => (e as any).empresaId !== id);
    db.movimentacoes = db.movimentacoes.filter(m => m.empresaId !== id);
    for (const key of Object.keys(db.competenciasStatus)) {
      if (key.startsWith(`${id}_`)) {
        delete db.competenciasStatus[key];
      }
    }

    db.empresas = db.empresas.filter(e => e.id !== id);
    salvarDB();
    res.json({ success: true, message: `Empresa "${empresa.razaoSocial}" excluída com sucesso.` });
  });

  // Empregados: Listagem com filtro estrito por empresaId
  app.get('/api/empregados', (req, res) => {
    const { empresaId, status } = req.query;
    let list = db.empregados;
    if (empresaId) list = list.filter(e => e.empresaId === empresaId);
    if (status) list = list.filter(e => e.status === status);
    res.json(list);
  });

  app.get('/api/empregados/:id', (req, res) => {
    const emp = db.empregados.find(e => e.id === req.params.id);
    if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });
    res.json(emp);
  });

  // Empregados: Cadastro
  app.post('/api/empregados', (req, res) => {
    try {
      const body = req.body || {};
      const { cpf, empresaId, nomeCompleto } = body;
      if (!nomeCompleto || !String(nomeCompleto).trim()) {
        return res.status(400).json({ error: 'Nome completo é obrigatório.' });
      }
      if (!empresaId) {
        return res.status(400).json({ error: 'Empresa vinculada é obrigatória.' });
      }

      const cpfLimpo = cpf ? String(cpf).replace(/\D/g, '') : '';
      if (cpfLimpo && !validarCPF(cpfLimpo)) {
        return res.status(400).json({ error: 'CPF informado é inválido.' });
      }

      // Verifica se já existe colaborador com mesma matrícula ou CPF na mesma empresa
      if (cpfLimpo) {
        const duplicado = db.empregados.some(
          e => e.empresaId === empresaId && (e.cpf || '').replace(/\D/g, '') === cpfLimpo && e.status !== 'desligado'
        );
        if (duplicado) {
          return res.status(409).json({ error: 'Já existe um colaborador ativo cadastrado com este CPF nesta empresa.' });
        }
      }

      const novoEmpregado: Empregado = {
        ...body,
        id: body.id || `emp-${Date.now()}`,
        matricula: body.matricula || String(db.empregados.filter(e => e.empresaId === empresaId).length + 101).padStart(5, '0'),
        cpf: cpfLimpo || body.cpf || '',
        historicoAlteracoes: Array.isArray(body.historicoAlteracoes) ? body.historicoAlteracoes : [],
        documentosAdmissao: body.documentosAdmissao || [
          { id: `doc-1`, nome: 'Documento de Identidade (RG/CNH)', tipo: 'RG', obrigatorio: true, recebido: false, status: 'pendente' },
          { id: `doc-2`, nome: 'Cadastro de Pessoa Física (CPF)', tipo: 'CPF', obrigatorio: true, recebido: false, status: 'pendente' },
          { id: `doc-3`, nome: 'Comprovante de Residência', tipo: 'COMPROVANTE_RESIDENCIA', obrigatorio: true, recebido: false, status: 'pendente' },
          { id: `doc-4`, nome: 'Atestado de Saúde Ocupacional (ASO)', tipo: 'EXAME_ADMISSIONAL_ASO', obrigatorio: true, recebido: false, status: 'pendente' },
          { id: `doc-5`, nome: 'Carteira de Trabalho Digital', tipo: 'CTPS', obrigatorio: true, recebido: false, status: 'pendente' },
        ],
      };
      db.empregados.push(novoEmpregado);

      if (novoEmpregado.status === 'ativo') {
        const docId = `doc-contrato-${novoEmpregado.id}`;
        if (!db.documentos.some(d => d.id === docId)) {
          db.documentos.push({
            id: docId,
            empresaId: novoEmpregado.empresaId,
            empregadoId: novoEmpregado.id,
            tipo: novoEmpregado.tipoContrato === 'EXPERIENCIA_45_45' ? 'CONTRATO_EXPERIENCIA' : 'CONTRATO_TRABALHO_CLT',
            titulo: novoEmpregado.tipoContrato === 'EXPERIENCIA_45_45' ? 'Contrato de Experiência (45+45 dias)' : 'Contrato Individual de Trabalho CLT',
            conteudoHtml: 'Contrato gerado automaticamente na admissão.',
            dataEmissao: novoEmpregado.dataAdmissao || novoEmpregado.dataPrevisaoInicio || new Date().toISOString().split('T')[0],
            status: 'EMITIDO',
            versao: 1,
          });
        }
      }

      salvarDB();
      res.status(201).json(novoEmpregado);
    } catch (err: any) {
      console.error('Erro ao cadastrar empregado:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao cadastrar colaborador.' });
    }
  });

  // Empregados: Edição cadastral completa (Ficha Cadastral)
  app.put('/api/empregados/:id', (req, res) => {
    const { id } = req.params;
    let idx = db.empregados.findIndex(e => e.id === id);

    if (req.body.cpf) {
      const cpfLimpo = String(req.body.cpf).replace(/\D/g, '');
      if (cpfLimpo.length === 11 && !validarCPF(cpfLimpo)) {
        return res.status(400).json({ error: 'CPF informado é inválido.' });
      }
      req.body.cpf = cpfLimpo;

      const empresaTargetId = req.body.empresaId || (idx !== -1 ? db.empregados[idx].empresaId : '');
      if (cpfLimpo && empresaTargetId) {
        const duplicado = db.empregados.some(
          e =>
            e.id !== id &&
            e.empresaId === empresaTargetId &&
            (e.cpf || '').replace(/\D/g, '') === cpfLimpo &&
            e.status !== 'desligado'
        );
        if (duplicado) {
          return res.status(409).json({ error: 'Já existe um colaborador ativo com este CPF nesta empresa.' });
        }
      }
    }

    if (idx === -1) {
      if (!req.body?.nomeCompleto) {
        return res.status(404).json({ error: 'Empregado não encontrado' });
      }
      const novoRegistro: Empregado = {
        ...(req.body as Empregado),
        id,
      };
      db.empregados.push(novoRegistro);
      salvarDB();
      return res.json(novoRegistro);
    }

    const atual = db.empregados[idx];
    const body = req.body || {};
    db.empregados[idx] = {
      ...atual,
      ...body,
      id: atual.id,
      endereco: body.endereco
        ? { ...(atual.endereco || ({} as any)), ...body.endereco }
        : atual.endereco,
      dadosBancarios: body.dadosBancarios
        ? { ...(atual.dadosBancarios || ({} as any)), ...body.dadosBancarios }
        : atual.dadosBancarios,
    };

    // Recalcula competências em aberto que já possuam cálculo caso admissão/salário/benefícios mudem
    const competenciasAbertas = Object.values(db.competenciasStatus).filter(
      c => c.empresaId === atual.empresaId && c.status !== 'FECHADA' && c.totalCalculados > 0
    );
    for (const compAberta of competenciasAbertas) {
      recalcularCompetenciaInterna(atual.empresaId, compAberta.competencia);
    }

    salvarDB();
    res.json(db.empregados[idx]);
  });

  // Empregados: Exclusão com verificação de histórico
  app.delete('/api/empregados/:id', (req, res) => {
    const { id } = req.params;
    const emp = db.empregados.find(e => e.id === id);
    if (!emp) return res.status(404).json({ error: 'Colaborador não encontrado.' });

    const folhasFechadas = db.folhasCalculadas.filter(
      f => f.empregadoId === id && db.competenciasStatus[`${emp.empresaId}_${f.competencia}`]?.status === 'FECHADA'
    );
    const feriasPagas = db.ferias.filter(
      f => f.empregadoId === id && f.programacoes?.some(p => p.status === 'PAGA' || p.reciboAssinado)
    );
    const rescisoes = db.rescisoes.filter(r => r.empregadoId === id);

    const totalMovimentosOficiais = folhasFechadas.length + feriasPagas.length + rescisoes.length;

    if (totalMovimentosOficiais > 0) {
      return res.status(400).json({
        error: `Não é possível excluir o colaborador "${emp.nomeCompleto}". Ele possui movimentações trabalhistas oficiais e folhas fechadas.`,
        sugestao: 'Para encerramento do contrato de trabalho, utilize a opção "Registrar Desligamento" e gere o TRCT.',
        vinculos: {
          folhasFechadas: folhasFechadas.length,
          feriasPagas: feriasPagas.length,
          rescisoes: rescisoes.length,
        },
        podeDesligar: true,
      });
    }

    // Exclusão permitida para cadastro sem movimentações fechadas (criado por engano)
    db.folhasCalculadas = db.folhasCalculadas.filter(f => f.empregadoId !== id);
    db.lancamentos = db.lancamentos.filter(l => l.empregadoId !== id);
    db.ferias = db.ferias.filter(f => f.empregadoId !== id);
    db.documentos = db.documentos.filter(d => d.empregadoId !== id);
    db.empregados = db.empregados.filter(e => e.id !== id);

    salvarDB();
    res.json({ success: true, message: `Colaborador "${emp.nomeCompleto}" excluído com sucesso.` });
  });

  // Empregados: Registrar Desligamento
  app.post('/api/empregados/:id/desligamento', (req, res) => {
    const { id } = req.params;
    const { dataDesligamento, motivo, observacoes } = req.body;
    const emp = db.empregados.find(e => e.id === id);
    if (!emp) return res.status(404).json({ error: 'Colaborador não encontrado.' });

    const dataFinalDesligamento = dataDesligamento || new Date().toISOString().split('T')[0];
    emp.status = 'desligado';
    emp.dataDesligamento = dataFinalDesligamento;

    if (!emp.historicoAlteracoes) emp.historicoAlteracoes = [];
    emp.historicoAlteracoes.push({
      id: `hist-deslig-${Date.now()}`,
      dataVigencia: dataFinalDesligamento,
      dataRegistro: new Date().toISOString().split('T')[0],
      tipo: 'LOTACAO',
      valorAnterior: 'Ativo',
      valorNovo: `Desligado (${motivo || 'Rescisão contratual'})`,
      motivo: observacoes || motivo || 'Desligamento registrado pelo operador do DP',
      responsavel: 'Operador DP',
    });

    salvarDB();
    res.json({ success: true, empregado: emp });
  });

  // Registra alteração com histórico e vigência (salário, cargo, etc.)
  app.post('/api/empregados/:id/alteracao', (req, res) => {
    const { tipo, valorNovo, dataVigencia, motivo, responsavel } = req.body;
    const emp = db.empregados.find(e => e.id === req.params.id);
    if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });

    let valorAnterior: any = '';
    if (tipo === 'SALARIO') {
      valorAnterior = emp.salarioBase;
      emp.salarioBase = Number(valorNovo);
    } else if (tipo === 'CARGO') {
      valorAnterior = emp.cargo;
      emp.cargo = String(valorNovo);
    } else if (tipo === 'JORNADA') {
      valorAnterior = emp.escala;
      emp.escala = String(valorNovo);
    }

    const reg = {
      id: `hist-${Date.now()}`,
      dataVigencia,
      dataRegistro: new Date().toISOString().split('T')[0],
      tipo,
      valorAnterior,
      valorNovo,
      motivo,
      responsavel: responsavel || 'Operador DP',
    };

    if (!emp.historicoAlteracoes) emp.historicoAlteracoes = [];
    emp.historicoAlteracoes.push(reg);

    salvarDB();
    res.json({ empregado: emp, alteracao: reg });
  });

  // Aprova admissão e integra na folha
  app.post('/api/empregados/:id/aprovar-admissao', (req, res) => {
    let emp = db.empregados.find(e => e.id === req.params.id);
    if (!emp && req.body?.empregado && req.body.empregado.id === req.params.id) {
      emp = req.body.empregado as Empregado;
      db.empregados.push(emp);
    }
    if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });

    emp.status = 'ativo';
    emp.dataAdmissao = emp.dataPrevisaoInicio || emp.dataAdmissao || new Date().toISOString().split('T')[0];

    // Gera o contrato de trabalho (idempotente)
    const docId = `doc-contrato-${emp.id}`;
    let novoDoc = db.documentos.find(d => d.id === docId);
    if (!novoDoc) {
      novoDoc = {
        id: docId,
        empresaId: emp.empresaId,
        empregadoId: emp.id,
        tipo: emp.tipoContrato === 'EXPERIENCIA_45_45' ? 'CONTRATO_EXPERIENCIA' : 'CONTRATO_TRABALHO_CLT',
        titulo: emp.tipoContrato === 'EXPERIENCIA_45_45' ? 'Contrato de Experiência (45+45 dias)' : 'Contrato Individual de Trabalho CLT',
        conteudoHtml: 'Contrato gerado automaticamente na admissão.',
        dataEmissao: emp.dataAdmissao,
        status: 'EMITIDO',
        versao: 1,
      };
      db.documentos.push(novoDoc);
    }

    // Registra evento eSocial S-2200
    const novoESocial: ESocialEvento = {
      id: `es-${Date.now()}`,
      codigoEvento: 'S-2200',
      descricao: `Cadastramento Inicial e Admissão - ${emp.nomeCompleto}`,
      empregadoNome: emp.nomeCompleto,
      statusEnvio: 'GERADO',
      dataTransmissao: new Date().toISOString(),
      arquivoXmlSimulado: `<?xml version="1.0" encoding="UTF-8"?><eSocial><evtAdmissao><cpfTrab>${emp.cpf}</cpfTrab><nmTrab>${emp.nomeCompleto}</nmTrab><matricula>${emp.matricula}</matricula></evtAdmissao></eSocial>`,
    };
    db.esocial.unshift(novoESocial);

    salvarDB();
    res.json({ success: true, empregado: emp, contrato: novoDoc, esocial: novoESocial });
  });

  // Folha de Pagamento: Consulta de competência
  app.get(
    [
      '/api/folha',
      '/api/folha/:empresaId',
      '/api/folha/:empresaId/:competencia',
      '/api/folha/:empresaId/:mes/:ano',
    ],
    (req, res) => {
      const empresaId = req.params.empresaId || (req.query.empresaId as string) || '';
      let competencia = req.params.competencia || (req.query.competencia as string) || '';
      if (!competencia && req.params.mes && req.params.ano) {
        competencia = `${req.params.mes}/${req.params.ano}`;
      }
      if (competencia) {
        competencia = decodeURIComponent(competencia);
      }
      const folhas = db.folhasCalculadas.filter(
        f => f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
      );

    const compKey = `${empresaId}_${competencia}`;
    let compStatus = db.competenciasStatus[compKey];

    if (!compStatus) {
      compStatus = {
        id: `comp-${empresaId}-${competencia.replace('/', '')}`,
        empresaId,
        competencia,
        status: 'ABERTA',
        totalEmpregadosAtivos: db.empregados.filter(
          e => e.empresaId === empresaId && empregadoElegivelNaCompetencia(e, competencia)
        ).length,
        totalCalculados: folhas.length,
        totalProventos: folhas.reduce((acc, f) => acc + f.totalProventos, 0),
        totalDescontos: folhas.reduce((acc, f) => acc + f.totalDescontos, 0),
        totalLiquido: folhas.reduce((acc, f) => acc + f.valorLiquido, 0),
        totalEncargosEmpresa: folhas.reduce((acc, f) => acc + f.encargosEmpresa.totalEncargos, 0),
        totalFGTS: folhas.reduce((acc, f) => acc + f.encargosEmpresa.fgtsDevido, 0),
        errosBloqueantes: [],
        alertasRevisao: [],
      };
      if (empresaId && db.empresas.some(e => e.id === empresaId)) {
        db.competenciasStatus[compKey] = compStatus;
        salvarDB();
      }
    }

    res.json({ competencia: compStatus, folhas });
  });

  // Processar ou Reprocessar Folha (Individual, Grupo ou Toda a Empresa)
  app.post('/api/folha/calcular', (req, res) => {
    try {
      const {
        empresaId,
        competencia,
        empregadoId,
        tipoFolha = 'MENSAL',
        empresa: empresaPayload,
        empregados: empregadosPayload,
        lancamentos: lancamentosPayload,
      } = req.body || {};

      if (!empresaId || !competencia) {
        return res.status(400).json({ error: 'Empresa e competência são obrigatórias para calcular a folha.' });
      }

      sincronizarContextoEmpresaEmpregados(empresaPayload, undefined, empregadosPayload);

      const empresa = db.empresas.find(e => e.id === empresaId);
      if (!empresa) return res.status(404).json({ error: 'Empresa não encontrada' });

      if (Array.isArray(lancamentosPayload)) {
        for (const lPay of lancamentosPayload) {
          if (lPay && lPay.id && !db.lancamentos.some(l => l.id === lPay.id)) {
            db.lancamentos.push(lPay as LancamentoVariavel);
          }
        }
      }

      const compKey = `${empresaId}_${competencia}`;
      const compStatus = db.competenciasStatus[compKey];
      if (compStatus && compStatus.status === 'FECHADA') {
        return res.status(400).json({ error: 'Esta competência está FECHADA. É obrigatório reabrir antes de recalcular.' });
      }

      let empregadosParaCalcular = db.empregados.filter(
        e => e.empresaId === empresaId && e.status !== 'em_admissao' && e.status !== 'desligado'
      );
      if (empregadoId) {
        empregadosParaCalcular = empregadosParaCalcular.filter(e => e.id === empregadoId);
      } else {
        empregadosParaCalcular = empregadosParaCalcular.filter(e => empregadoElegivelNaCompetencia(e, competencia));
        const elegiveisIds = new Set(empregadosParaCalcular.map(e => e.id));
        db.folhasCalculadas = db.folhasCalculadas.filter(f => {
          if (f.competencia !== competencia || f.tipoFolha !== tipoFolha) return true;
          const emp = db.empregados.find(e => e.id === f.empregadoId);
          if (!emp || emp.empresaId !== empresaId) return true;
          return elegiveisIds.has(emp.id);
        });
      }

      const novasFolhas: FolhaEmpregado[] = [];

      for (const emp of empregadosParaCalcular) {
        const lancs = db.lancamentos.filter(l => l.empregadoId === emp.id && l.competencia === competencia);
        const folha = processarFolhaEmpregado(emp, empresa, competencia, lancs, tipoFolha);

        db.folhasCalculadas = db.folhasCalculadas.filter(
          f => !(f.empregadoId === emp.id && f.competencia === competencia && f.tipoFolha === folha.tipoFolha)
        );

        db.folhasCalculadas.push(folha);
        novasFolhas.push(folha);
      }

      const todasFolhasComp = db.folhasCalculadas.filter(
        f => f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
      );

      const ativosCount = db.empregados.filter(
        e => e.empresaId === empresaId && empregadoElegivelNaCompetencia(e, competencia)
      ).length;
      const erros: string[] = [];
      const alertas: string[] = [];

      if (ativosCount === 0) {
        alertas.push(`Nenhum colaborador ativo possuía admissão vigente até a competência ${competencia}.`);
      } else if (todasFolhasComp.length < ativosCount) {
        alertas.push(`Existem ${ativosCount - todasFolhasComp.length} colaborador(es) ativo(s) sem cálculo na competência.`);
      }

      db.competenciasStatus[compKey] = {
        id: compStatus?.id || `comp-${empresaId}-${competencia.replace(/\D/g, '')}`,
        empresaId,
        competencia,
        status: compStatus?.status === 'FECHADA' ? 'FECHADA' : 'EM_CONFERENCIA',
        tipoFolha: compStatus?.tipoFolha || tipoFolha,
        totalEmpregadosAtivos: ativosCount,
        totalCalculados: todasFolhasComp.length,
        totalProventos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalProventos, 0) * 100) / 100,
        totalDescontos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalDescontos, 0) * 100) / 100,
        totalLiquido: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.valorLiquido, 0) * 100) / 100,
        totalEncargosEmpresa: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.totalEncargos, 0) * 100) / 100,
        totalFGTS: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.fgtsDevido, 0) * 100) / 100,
        errosBloqueantes: erros,
        alertasRevisao: alertas,
      };

      salvarDB();
      res.json({ success: true, calculadas: novasFolhas, competenciaStatus: db.competenciasStatus[compKey] });
    } catch (err: any) {
      console.error('Erro ao calcular folha:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao processar cálculo da folha.' });
    }
  });

  // Processar Folha de Pagamento em Lote para múltiplas competências
  app.post('/api/folha/calcular-lote', (req, res) => {
    try {
      const {
        empresaId,
        competencias,
        tipoFolha = 'MENSAL',
        empregadoId,
        empresa: empresaPayload,
        empregados: empregadosPayload,
        lancamentos: lancamentosPayload,
      } = req.body || {};

      if (!empresaId || !Array.isArray(competencias) || competencias.length === 0) {
        return res.status(400).json({ error: 'Informe a empresa e ao menos uma competência para gerar a folha em lote.' });
      }

      sincronizarContextoEmpresaEmpregados(empresaPayload, undefined, empregadosPayload);

      const empresa = db.empresas.find(e => e.id === empresaId);
      if (!empresa) return res.status(404).json({ error: 'Empresa não encontrada' });

      if (Array.isArray(lancamentosPayload)) {
        for (const lPay of lancamentosPayload) {
          if (lPay && lPay.id && !db.lancamentos.some(l => l.id === lPay.id)) {
            db.lancamentos.push(lPay as LancamentoVariavel);
          }
        }
      }

      let empregadosBase = db.empregados.filter(
        e => e.empresaId === empresaId && e.status !== 'em_admissao' && e.status !== 'desligado'
      );
      if (empregadoId) {
        empregadosBase = empregadosBase.filter(e => e.id === empregadoId);
      }

      const competenciasUnicas: string[] = Array.from(
        new Set(competencias.map((c: any) => String(c || '').trim()).filter(Boolean))
      );

      const resultados: Array<{
        competencia: string;
        status: 'PROCESSADA' | 'IGNORADA_FECHADA';
        competenciaStatus: CompetenciaFolha;
        folhas: FolhaEmpregado[];
        mensagem: string;
      }> = [];

      let processadas = 0;
      let ignoradasFechadas = 0;

      for (const compStr of competenciasUnicas) {
        const compKey = `${empresaId}_${compStr}`;
        const existente = db.competenciasStatus[compKey];

        if (existente && existente.status === 'FECHADA') {
          ignoradasFechadas++;
          const folhasExistentes = db.folhasCalculadas.filter(
            f => f.competencia === compStr && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
          );
          resultados.push({
            competencia: compStr,
            status: 'IGNORADA_FECHADA',
            competenciaStatus: existente,
            folhas: folhasExistentes,
            mensagem: 'Competência fechada (mantida sem alteração).',
          });
          continue;
        }

        const empregadosComp = empregadoId
          ? empregadosBase
          : empregadosBase.filter(e => empregadoElegivelNaCompetencia(e, compStr));

        if (!empregadoId) {
          const elegiveisIds = new Set(empregadosComp.map(e => e.id));
          db.folhasCalculadas = db.folhasCalculadas.filter(f => {
            if (f.competencia !== compStr || f.tipoFolha !== tipoFolha) return true;
            const emp = db.empregados.find(e => e.id === f.empregadoId);
            if (!emp || emp.empresaId !== empresaId) return true;
            return elegiveisIds.has(emp.id);
          });
        }

        const novasFolhas: FolhaEmpregado[] = [];
        for (const emp of empregadosComp) {
          const lancs = db.lancamentos.filter(l => l.empregadoId === emp.id && l.competencia === compStr);
          const folha = processarFolhaEmpregado(emp, empresa, compStr, lancs, tipoFolha);

          db.folhasCalculadas = db.folhasCalculadas.filter(
            f => !(f.empregadoId === emp.id && f.competencia === compStr && f.tipoFolha === folha.tipoFolha)
          );

          db.folhasCalculadas.push(folha);
          novasFolhas.push(folha);
        }

        const todasFolhasComp = db.folhasCalculadas.filter(
          f => f.competencia === compStr && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
        );

        const ativosCompCount = db.empregados.filter(
          e => e.empresaId === empresaId && empregadoElegivelNaCompetencia(e, compStr)
        ).length;

        const alertas: string[] = [];
        if (ativosCompCount === 0) {
          alertas.push(`Nenhum colaborador ativo possuía admissão vigente até a competência ${compStr}.`);
        } else if (todasFolhasComp.length < ativosCompCount) {
          alertas.push(`Existem ${ativosCompCount - todasFolhasComp.length} colaborador(es) ativo(s) sem cálculo na competência.`);
        }

        const compAtualizada: CompetenciaFolha = {
          id: existente?.id || `comp-${empresaId}-${compStr.replace(/\D/g, '')}`,
          empresaId,
          competencia: compStr,
          status: 'EM_CONFERENCIA',
          tipoFolha: existente?.tipoFolha || tipoFolha,
          totalEmpregadosAtivos: ativosCompCount,
          totalCalculados: todasFolhasComp.length,
          totalProventos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalProventos, 0) * 100) / 100,
          totalDescontos: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.totalDescontos, 0) * 100) / 100,
          totalLiquido: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.valorLiquido, 0) * 100) / 100,
          totalEncargosEmpresa: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.totalEncargos, 0) * 100) / 100,
          totalFGTS: Math.round(todasFolhasComp.reduce((acc, f) => acc + f.encargosEmpresa.fgtsDevido, 0) * 100) / 100,
          errosBloqueantes: [],
          alertasRevisao: alertas,
        };

        db.competenciasStatus[compKey] = compAtualizada;
        processadas++;

        resultados.push({
          competencia: compStr,
          status: 'PROCESSADA',
          competenciaStatus: compAtualizada,
          folhas: todasFolhasComp,
          mensagem: `${todasFolhasComp.length} colaborador(es) calculado(s).`,
        });
      }

      db.auditoriaLogs.unshift({
        id: `log-lote-${Date.now()}`,
        dataHora: new Date().toISOString(),
        usuario: 'Operador DP',
        acao: 'CALCULO_FOLHA_LOTE',
        detalhes: { empresaId, competencias: competenciasUnicas, processadas, ignoradasFechadas },
      });

      salvarDB();
      res.json({
        success: true,
        totalCompetencias: competenciasUnicas.length,
        processadas,
        ignoradasFechadas,
        resultados,
      });
    } catch (err: any) {
      console.error('Erro ao calcular folha em lote:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao processar folha em lote.' });
    }
  });

  // Aprovar e Fechar Competência
  app.post('/api/folha/aprovar-fechar', (req, res) => {
    const { empresaId, competencia, usuario = 'Operador DP' } = req.body;
    const compKey = `${empresaId}_${competencia}`;
    const comp = db.competenciasStatus[compKey];
    if (!comp) return res.status(404).json({ error: 'Competência não encontrada' });

    if (comp.errosBloqueantes && comp.errosBloqueantes.length > 0) {
      return res.status(400).json({ error: 'Existem erros impeditivos para o fechamento.', erros: comp.errosBloqueantes });
    }

    comp.status = 'FECHADA';
    comp.historicoFechamento = {
      fechadoPor: usuario,
      dataFechamento: new Date().toISOString(),
    };

    // Gera eventos eSocial S-1200 (Remuneração) e S-1210 (Pagamentos)
    const eventoS1200: ESocialEvento = {
      id: `es-1200-${Date.now()}`,
      codigoEvento: 'S-1200',
      descricao: `Remuneração de Trabalhador - Competência ${competencia}`,
      competencia,
      statusEnvio: 'GERADO',
      dataTransmissao: new Date().toISOString(),
      arquivoXmlSimulado: `<?xml version="1.0" encoding="UTF-8"?><eSocial><evtRemun><idePeriodo>${competencia}</idePeriodo></evtRemun></eSocial>`,
    };
    db.esocial.unshift(eventoS1200);

    db.auditoriaLogs.unshift({
      id: `log-${Date.now()}`,
      dataHora: new Date().toISOString(),
      usuario,
      acao: 'FECHAMENTO_FOLHA',
      detalhes: { empresaId, competencia, totalLiquido: comp.totalLiquido },
    });

    salvarDB();
    res.json({ success: true, competencia: comp, esocial: eventoS1200 });
  });

  // Reabrir Competência com justificativa auditável
  app.post('/api/folha/reabrir', (req, res) => {
    const { empresaId, competencia, motivo, usuario = 'Operador DP' } = req.body;
    if (!motivo || motivo.trim().length < 5) {
      return res.status(400).json({ error: 'Justificativa é obrigatória para reabertura de folha.' });
    }

    const compKey = `${empresaId}_${competencia}`;
    const comp = db.competenciasStatus[compKey];
    if (!comp) return res.status(404).json({ error: 'Competência não encontrada' });

    comp.status = 'EM_CONFERENCIA';
    if (!comp.historicoFechamento) comp.historicoFechamento = {};
    comp.historicoFechamento.reabertoPor = usuario;
    comp.historicoFechamento.dataReabertura = new Date().toISOString();
    comp.historicoFechamento.motivoReabertura = motivo;

    db.auditoriaLogs.unshift({
      id: `log-${Date.now()}`,
      dataHora: new Date().toISOString(),
      usuario,
      acao: 'REABERTURA_FOLHA',
      detalhes: { empresaId, competencia, motivo },
    });

    salvarDB();
    res.json({ success: true, competencia: comp });
  });

  // Atualizar Etapa da Competência (ABERTA -> EM_CONFERENCIA -> APROVADA -> FECHADA)
  app.post('/api/folha/status', (req, res) => {
    const { empresaId, competencia, status: novoStatus, usuario = 'Operador DP' } = req.body;
    const compKey = `${empresaId}_${competencia}`;
    const comp = db.competenciasStatus[compKey];
    if (!comp) return res.status(404).json({ error: 'Competência não encontrada' });

    comp.status = novoStatus;
    if (novoStatus === 'FECHADA') {
      comp.historicoFechamento = {
        fechadoPor: usuario,
        dataFechamento: new Date().toISOString(),
      };
    }

    db.auditoriaLogs.unshift({
      id: `log-${Date.now()}`,
      dataHora: new Date().toISOString(),
      usuario,
      acao: `ETAPA_FOLHA_${novoStatus}`,
      detalhes: { empresaId, competencia, novoStatus },
    });

    salvarDB();
    res.json({ success: true, competencia: comp });
  });

  // Auditoria Comparativa: Folha Atual vs Mês Anterior
  app.get(
    [
      '/api/folha/auditoria-comparativa',
      '/api/folha/auditoria-comparativa/:empresaId',
      '/api/folha/auditoria-comparativa/:empresaId/:competencia',
      '/api/folha/auditoria-comparativa/:empresaId/:mes/:ano',
    ],
    (req, res) => {
      const empresaId = req.params.empresaId || (req.query.empresaId as string) || '';
      let competencia = req.params.competencia || (req.query.competencia as string) || '';
      if (!competencia && req.params.mes && req.params.ano) {
        competencia = `${req.params.mes}/${req.params.ano}`;
      }
      if (competencia) {
        competencia = decodeURIComponent(competencia);
      }

      // Calcula mês anterior (MM/YYYY)
      const partes = (competencia || '').split('/');
      let mes = parseInt(partes[0] || '5', 10);
      let ano = parseInt(partes[1] || '2026', 10);
      if (mes === 1) {
        mes = 12;
        ano -= 1;
      } else {
        mes -= 1;
      }
      const compAnterior = `${String(mes).padStart(2, '0')}/${ano}`;

    const folhasAtuais = db.folhasCalculadas.filter(
      f => f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
    );
    const folhasAnteriores = db.folhasCalculadas.filter(
      f => f.competencia === compAnterior && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)
    );

    const divergencias = [];

    for (const folhaAtual of folhasAtuais) {
      const folhaAnt = folhasAnteriores.find(f => f.empregadoId === folhaAtual.empregadoId);

      if (!folhaAnt) {
        divergencias.push({
          tipo: 'NOVO_COLABORADOR',
          severidade: 'info',
          empregadoNome: folhaAtual.nomeEmpregado,
          descricao: `Primeiro cálculo para este colaborador (sem histórico em ${compAnterior}).`,
          impacto: folhaAtual.valorLiquido,
        });
        continue;
      }

      // Variação salarial base
      if (folhaAtual.salarioBase !== folhaAnt.salarioBase) {
        divergencias.push({
          tipo: 'ALTERACAO_SALARIAL',
          severidade: 'alerta',
          empregadoNome: folhaAtual.nomeEmpregado,
          descricao: `Salário alterado de R$ ${folhaAnt.salarioBase.toFixed(2)} para R$ ${folhaAtual.salarioBase.toFixed(2)}.`,
          impacto: folhaAtual.salarioBase - folhaAnt.salarioBase,
        });
      }

      // Variação relevante no líquido (> 15%)
      const diffLiquido = folhaAtual.valorLiquido - folhaAnt.valorLiquido;
      const percDiff = folhaAnt.valorLiquido > 0 ? (Math.abs(diffLiquido) / folhaAnt.valorLiquido) * 100 : 0;
      if (percDiff > 15) {
        divergencias.push({
          tipo: 'VARIACAO_LIQUIDO',
          severidade: 'alerta',
          empregadoNome: folhaAtual.nomeEmpregado,
          descricao: `Variação de ${percDiff.toFixed(1)}% no líquido a receber (Anterior: R$ ${folhaAnt.valorLiquido.toFixed(2)} | Atual: R$ ${folhaAtual.valorLiquido.toFixed(2)}).`,
          impacto: diffLiquido,
        });
      }

      // Rubricas novas que não existiam no mês anterior
      for (const item of folhaAtual.itens) {
        const itemAnt = folhaAnt.itens.find(i => i.rubricaCodigo === item.rubricaCodigo);
        if (!itemAnt) {
          divergencias.push({
            tipo: 'RUBRICA_NOVA',
            severidade: 'info',
            empregadoNome: folhaAtual.nomeEmpregado,
            descricao: `Rubrica lançada pela primeira vez: ${item.descricao} (${item.tipo === 'PROVENTO' ? '+' : '-'} R$ ${(item.provento || item.desconto).toFixed(2)}).`,
            impacto: item.provento || item.desconto,
          });
        }
      }
    }

    // Empregados ativos que estavam no mês anterior mas não estão na folha atual
    for (const folhaAnt of folhasAnteriores) {
      const temAtual = folhasAtuais.some(f => f.empregadoId === folhaAnt.empregadoId);
      if (!temAtual) {
        divergencias.push({
          tipo: 'SEM_CALCULO',
          severidade: 'erro',
          empregadoNome: folhaAnt.nomeEmpregado,
          descricao: `Colaborador calculado em ${compAnterior} mas ausente na folha atual de ${competencia}.`,
          impacto: -folhaAnt.valorLiquido,
        });
      }
    }

    res.json({
      competenciaAtual: competencia,
      competenciaAnterior: compAnterior,
      totalAtual: folhasAtuais.reduce((a, b) => a + b.valorLiquido, 0),
      totalAnterior: folhasAnteriores.reduce((a, b) => a + b.valorLiquido, 0),
      divergencias,
    });
  });

  // Importação de Planilha com Detecção de Duplicidade
  app.post('/api/importar-planilha', (req, res) => {
    const { nomeArquivo, competencia, linhas } = req.body;

    if (db.importacoesRegistradas.includes(nomeArquivo)) {
      return res.status(409).json({
        error: 'Arquivo já importado anteriormente!',
        detalhes: `A planilha "${nomeArquivo}" já foi processada nesta empresa para evitar lançamentos duplicados de ponto ou benefícios.`,
      });
    }

    const lancamentosCriados: LancamentoVariavel[] = [];
    const errosPorLinha: { linha: number; erro: string }[] = [];

    for (let i = 0; i < (linhas || []).length; i++) {
      const l = linhas[i];
      const emp = db.empregados.find(e => e.matricula === l.matricula || e.cpf.replace(/\D/g, '') === String(l.cpf).replace(/\D/g, ''));

      if (!emp) {
        errosPorLinha.push({ linha: i + 1, erro: `Empregado com matrícula "${l.matricula}" ou CPF "${l.cpf}" não encontrado.` });
        continue;
      }

      const novoLanc: LancamentoVariavel = {
        id: `lanc-imp-${Date.now()}-${i}`,
        empregadoId: emp.id,
        competencia,
        rubricaCodigo: l.rubricaCodigo || '0101',
        descricao: l.descricao || 'Importação de Ponto/Variáveis',
        referencia: Number(l.referencia || l.horas || 1),
        unidadeReferencia: l.unidade || 'HORAS',
        valor: Number(l.valor || 0),
        origem: 'IMPORTACAO',
        comprovanteNome: nomeArquivo,
      };

      db.lancamentos.push(novoLanc);
      lancamentosCriados.push(novoLanc);
    }

    db.importacoesRegistradas.push(nomeArquivo);
    salvarDB();

    res.json({
      success: true,
      importadosCount: lancamentosCriados.length,
      errosCount: errosPorLinha.length,
      errosPorLinha,
    });
  });

  // ==========================================
  // Competências: CRUD e Gestão de Períodos
  // ==========================================
  app.get('/api/competencias/:empresaId', (req, res) => {
    const { empresaId } = req.params;
    const list: CompetenciaFolha[] = [];

    for (const [key, comp] of Object.entries(db.competenciasStatus)) {
      if (key.startsWith(`${empresaId}_`) || comp.empresaId === empresaId) {
        list.push(comp);
      }
    }

    // Ordenação cronológica decrescente
    list.sort((a, b) => {
      const pA = a.competencia.split('/');
      const pB = b.competencia.split('/');
      const mA = parseInt(pA[0], 10) || 1;
      const yA = parseInt(pA[1], 10) || 2026;
      const mB = parseInt(pB[0], 10) || 1;
      const yB = parseInt(pB[1], 10) || 2026;
      return (yB * 100 + mB) - (yA * 100 + mA);
    });

    res.json(list);
  });

  app.post('/api/competencias', (req, res) => {
    try {
      const { empresaId, competencia, tipoFolha = 'MENSAL', parcela13 } = req.body || {};
      if (!empresaId || !competencia) {
        return res.status(400).json({ error: 'Empresa e competência são obrigatórias.' });
      }

      const compKey = `${empresaId}_${competencia}`;
      let comp = db.competenciasStatus[compKey];
      if (comp) {
        return res.json({ existe: true, competencia: comp, message: 'Competência já existente.' });
      }

      const ativosCount = db.empregados.filter(
        e => e.empresaId === empresaId && empregadoElegivelNaCompetencia(e, String(competencia))
      ).length;

      comp = {
        id: `comp-${empresaId}-${String(competencia).replace('/', '')}`,
        empresaId,
        competencia,
        status: 'ABERTA',
        tipoFolha,
        parcela13,
        totalEmpregadosAtivos: ativosCount,
        totalCalculados: 0,
        totalProventos: 0,
        totalDescontos: 0,
        totalLiquido: 0,
        totalEncargosEmpresa: 0,
        totalFGTS: 0,
        errosBloqueantes: [],
        alertasRevisao: [],
      };

      db.competenciasStatus[compKey] = comp;
      salvarDB();
      res.status(201).json({ existe: false, competencia: comp });
    } catch (err: any) {
      console.error('Erro ao criar competência:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao criar competência.' });
    }
  });

  app.put(['/api/competencias/:empresaId/:competencia', '/api/competencias/:empresaId/:mes/:ano'], (req, res) => {
    const { empresaId } = req.params;
    const competencia = req.params.competencia ? decodeURIComponent(req.params.competencia) : `${req.params.mes}/${req.params.ano}`;
    const { novaCompetencia, tipoFolha } = req.body;

    const oldKey = `${empresaId}_${competencia}`;
    const comp = db.competenciasStatus[oldKey];
    if (!comp) return res.status(404).json({ error: 'Competência não encontrada.' });

    if (comp.status === 'FECHADA') {
      return res.status(400).json({ error: 'Competência fechada não pode ter o período alterado. Reabra primeiro.' });
    }

    if (novaCompetencia && novaCompetencia !== competencia) {
      const newKey = `${empresaId}_${novaCompetencia}`;
      if (db.competenciasStatus[newKey]) {
        return res.status(409).json({ error: `A competência ${novaCompetencia} já existe nesta empresa.` });
      }

      for (const l of db.lancamentos) {
        if (l.competencia === competencia && db.empregados.some(e => e.id === l.empregadoId && e.empresaId === empresaId)) {
          l.competencia = novaCompetencia;
        }
      }

      for (const f of db.folhasCalculadas) {
        if (f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId)) {
          f.competencia = novaCompetencia;
        }
      }

      comp.competencia = novaCompetencia;
      delete db.competenciasStatus[oldKey];
      db.competenciasStatus[newKey] = comp;
    }

    if (tipoFolha) comp.tipoFolha = tipoFolha;
    salvarDB();
    res.json(comp);
  });

  app.delete(['/api/competencias/:empresaId/:competencia', '/api/competencias/:empresaId/:mes/:ano'], (req, res) => {
    const { empresaId } = req.params;
    const competencia = req.params.competencia ? decodeURIComponent(req.params.competencia) : `${req.params.mes}/${req.params.ano}`;
    const { force } = req.query;

    const compKey = `${empresaId}_${competencia}`;
    const comp = db.competenciasStatus[compKey];
    if (!comp) return res.status(404).json({ error: 'Competência não encontrada.' });

    if (comp.status === 'FECHADA') {
      return res.status(400).json({ error: 'Não é possível excluir uma competência fechada. É necessário reabri-la primeiro.' });
    }

    const lancs = db.lancamentos.filter(
      l => l.competencia === competencia && db.empregados.some(e => e.id === l.empregadoId && e.empresaId === empresaId)
    );

    if (lancs.length > 0 && force !== 'true') {
      return res.status(400).json({
        error: `A competência ${competencia} possui ${lancs.length} lançamento(s) de evento(s) vinculado(s).`,
        count: lancs.length,
        podeForcar: true,
      });
    }

    db.lancamentos = db.lancamentos.filter(
      l => !(l.competencia === competencia && db.empregados.some(e => e.id === l.empregadoId && e.empresaId === empresaId))
    );
    db.folhasCalculadas = db.folhasCalculadas.filter(
      f => !(f.competencia === competencia && db.empregados.some(e => e.id === f.empregadoId && e.empresaId === empresaId))
    );
    delete db.competenciasStatus[compKey];

    salvarDB();
    res.json({ success: true, message: `Competência ${competencia} excluída com sucesso.` });
  });

  // ==========================================
  // Lançamentos Variáveis (Eventos na Folha)
  // ==========================================
  app.get('/api/lancamentos-variaveis', (req, res) => {
    try {
      const { competencia, empregadoId, empresaId } = req.query;
      let list = db.lancamentos;
      if (competencia) list = list.filter(l => l.competencia === competencia);
      if (empregadoId) list = list.filter(l => l.empregadoId === empregadoId);
      if (empresaId) {
        list = list.filter(l => db.empregados.some(e => e.id === l.empregadoId && e.empresaId === empresaId));
      }
      res.json(list);
    } catch (err: any) {
      console.error('Erro ao listar lançamentos:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao listar eventos.' });
    }
  });

  app.post('/api/lancamentos-variaveis', (req, res) => {
    try {
      const {
        empresa: empresaPayload,
        empregado: empregadoPayload,
        empregados: empregadosPayload,
        ...lancBody
      } = req.body || {};

      sincronizarContextoEmpresaEmpregados(empresaPayload, empregadoPayload, empregadosPayload);

      if (!lancBody.empregadoId || !lancBody.competencia) {
        return res.status(400).json({ error: 'Colaborador e competência são obrigatórios para lançar o evento.' });
      }

      const emp = db.empregados.find(e => e.id === lancBody.empregadoId);
      if (emp) {
        const compStatus = db.competenciasStatus[`${emp.empresaId}_${lancBody.competencia}`];
        if (compStatus?.status === 'FECHADA') {
          return res.status(400).json({ error: `A competência ${lancBody.competencia} está FECHADA. Reabra antes de lançar eventos.` });
        }
      }

      const refNum = parseNumeroSeguro(lancBody.referencia, 1);
      const valInformado = parseNumeroSeguro(lancBody.valor, 0);
      const unidade = (lancBody.unidadeReferencia || 'VALOR') as LancamentoVariavel['unidadeReferencia'];
      const rubricaCod = String(lancBody.rubricaCodigo || '0105');

      const valorFinal = calcularValorLancamentoServidor(emp, rubricaCod, refNum, unidade, valInformado);

      const novo: LancamentoVariavel = {
        id: lancBody.id || `lanc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        empregadoId: String(lancBody.empregadoId),
        competencia: String(lancBody.competencia),
        rubricaCodigo: rubricaCod,
        descricao: String(lancBody.descricao || 'Evento Variável').trim(),
        referencia: refNum,
        unidadeReferencia: unidade,
        valor: valorFinal,
        origem: lancBody.origem || 'MANUAL',
        comprovanteNome: lancBody.comprovanteNome,
        observacao: lancBody.observacao,
      };

      db.lancamentos.push(novo);
      salvarDB();

      if (emp) {
        recalcularCompetenciaInterna(emp.empresaId, novo.competencia, emp.id);
      }

      res.status(201).json(novo);
    } catch (err: any) {
      console.error('Erro ao salvar lançamento:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao gravar evento na folha.' });
    }
  });

  app.put('/api/lancamentos-variaveis/:id', (req, res) => {
    try {
      const {
        empresa: empresaPayload,
        empregado: empregadoPayload,
        empregados: empregadosPayload,
        lancamento: lancPayload,
        ...updateBody
      } = req.body || {};

      sincronizarContextoEmpresaEmpregados(empresaPayload, empregadoPayload, empregadosPayload);

      let idx = db.lancamentos.findIndex(l => l.id === req.params.id);
      if (idx === -1) {
        const baseFallback = lancPayload || updateBody;
        if (baseFallback?.empregadoId && baseFallback?.competencia) {
          const novoSync: LancamentoVariavel = {
            id: req.params.id,
            empregadoId: String(baseFallback.empregadoId),
            competencia: String(baseFallback.competencia),
            rubricaCodigo: String(baseFallback.rubricaCodigo || '0105'),
            descricao: String(baseFallback.descricao || 'Evento Variável').trim(),
            referencia: parseNumeroSeguro(baseFallback.referencia, 1),
            unidadeReferencia: (baseFallback.unidadeReferencia || 'VALOR') as any,
            valor: parseNumeroSeguro(baseFallback.valor, 0),
            origem: baseFallback.origem || 'MANUAL',
            observacao: baseFallback.observacao,
          };
          db.lancamentos.push(novoSync);
          idx = db.lancamentos.length - 1;
        } else {
          return res.status(404).json({ error: 'Lançamento não encontrado.' });
        }
      }

      const lanc = db.lancamentos[idx];
      const emp = db.empregados.find(e => e.id === lanc.empregadoId);

      if (emp) {
        const compStatus = db.competenciasStatus[`${emp.empresaId}_${lanc.competencia}`];
        if (compStatus?.status === 'FECHADA') {
          return res.status(400).json({ error: `A competência ${lanc.competencia} está FECHADA. Reabra antes de editar eventos.` });
        }
      }

      const refNum = updateBody.referencia !== undefined
        ? parseNumeroSeguro(updateBody.referencia, lanc.referencia)
        : lanc.referencia;
      const rubricaCod = String(updateBody.rubricaCodigo || lanc.rubricaCodigo);
      const unidade = (updateBody.unidadeReferencia || lanc.unidadeReferencia || 'VALOR') as LancamentoVariavel['unidadeReferencia'];
      const valInformado = updateBody.valor !== undefined ? parseNumeroSeguro(updateBody.valor, 0) : lanc.valor;

      const novoValor =
        updateBody.valor !== undefined && valInformado > 0
          ? Math.round(valInformado * 100) / 100
          : updateBody.referencia !== undefined || updateBody.rubricaCodigo !== undefined || updateBody.unidadeReferencia !== undefined
          ? calcularValorLancamentoServidor(emp, rubricaCod, refNum, unidade, valInformado)
          : lanc.valor;

      db.lancamentos[idx] = {
        ...lanc,
        ...updateBody,
        rubricaCodigo: rubricaCod,
        descricao: updateBody.descricao !== undefined ? String(updateBody.descricao).trim() || lanc.descricao : lanc.descricao,
        referencia: refNum,
        unidadeReferencia: unidade,
        valor: novoValor,
        id: lanc.id,
        empregadoId: lanc.empregadoId,
        competencia: lanc.competencia,
      };
      salvarDB();

      if (emp) {
        recalcularCompetenciaInterna(emp.empresaId, lanc.competencia, emp.id);
      }

      res.json(db.lancamentos[idx]);
    } catch (err: any) {
      console.error('Erro ao editar lançamento:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao editar evento.' });
    }
  });

  app.delete('/api/lancamentos-variaveis/:id', (req, res) => {
    try {
      const lanc = db.lancamentos.find(l => l.id === req.params.id);
      if (!lanc) return res.status(404).json({ error: 'Lançamento não encontrado.' });

      const emp = db.empregados.find(e => e.id === lanc.empregadoId);
      if (emp) {
        const compStatus = db.competenciasStatus[`${emp.empresaId}_${lanc.competencia}`];
        if (compStatus?.status === 'FECHADA') {
          return res.status(400).json({ error: `A competência ${lanc.competencia} está FECHADA. Reabra antes de excluir eventos.` });
        }
      }

      db.lancamentos = db.lancamentos.filter(l => l.id !== req.params.id);
      salvarDB();

      if (emp) {
        recalcularCompetenciaInterna(emp.empresaId, lanc.competencia, emp.id);
      }

      res.json({ success: true, message: 'Evento excluído e folha recalculada.' });
    } catch (err: any) {
      console.error('Erro ao excluir lançamento:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao excluir evento.' });
    }
  });

  app.post('/api/lancamentos-variaveis/lote', (req, res) => {
    try {
      const {
        lancamentos,
        empresa: empresaPayload,
        empregados: empregadosPayload,
      } = req.body || {};

      sincronizarContextoEmpresaEmpregados(empresaPayload, undefined, empregadosPayload);

      if (!Array.isArray(lancamentos) || lancamentos.length === 0) {
        return res.status(400).json({ error: 'Nenhum lançamento fornecido.' });
      }

      const criados: LancamentoVariavel[] = [];
      const empIdsAfetados = new Set<string>();
      let compAfetada = '';
      let empresaIdAfetada = '';

      for (const l of lancamentos) {
        const emp = db.empregados.find(e => e.id === l.empregadoId);
        const refNum = parseNumeroSeguro(l.referencia, 1);
        const valInformado = parseNumeroSeguro(l.valor, 0);
        const unidade = (l.unidadeReferencia || 'VALOR') as LancamentoVariavel['unidadeReferencia'];
        const rubricaCod = String(l.rubricaCodigo || '0105');
        const valorFinal = calcularValorLancamentoServidor(emp, rubricaCod, refNum, unidade, valInformado);

        const novo: LancamentoVariavel = {
          id: l.id || `lanc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          empregadoId: String(l.empregadoId),
          competencia: String(l.competencia),
          rubricaCodigo: rubricaCod,
          descricao: String(l.descricao || 'Evento Variável').trim(),
          referencia: refNum,
          unidadeReferencia: unidade,
          valor: valorFinal,
          origem: l.origem || 'MANUAL',
          comprovanteNome: l.comprovanteNome,
          observacao: l.observacao,
        };
        db.lancamentos.push(novo);
        criados.push(novo);
        empIdsAfetados.add(novo.empregadoId);
        compAfetada = novo.competencia;

        if (emp) empresaIdAfetada = emp.empresaId;
      }

      salvarDB();

      if (empresaIdAfetada && compAfetada) {
        for (const empId of empIdsAfetados) {
          recalcularCompetenciaInterna(empresaIdAfetada, compAfetada, empId);
        }
      }

      res.status(201).json({ success: true, count: criados.length, lancamentos: criados });
    } catch (err: any) {
      console.error('Erro ao salvar lançamentos em lote:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao gravar eventos em lote.' });
    }
  });

  // Férias: Consulta e Programação
  app.get('/api/ferias/:empresaId', (req, res) => {
    try {
      const { empresaId } = req.params;
      if (!Array.isArray(db.ferias)) db.ferias = [];
      const list = db.ferias.filter(f => f && f.empresaId === empresaId);
      res.json(list);
    } catch (err: any) {
      console.error('Erro ao listar férias:', err);
      res.status(500).json({ error: err?.message || 'Erro interno ao consultar férias.' });
    }
  });

  app.post('/api/ferias/programar', (req, res) => {
    try {
      const body = req.body || {};
      const {
        empregadoId,
        dataInicio,
        diasGozo,
        abonoPecuniario,
        adiantamento13,
        empregado,
        empresa,
        faltasInjustificadas,
        periodoFerias: periodoPayload,
      } = body;

      if (!empregadoId || typeof empregadoId !== 'string') {
        return res.status(400).json({ error: 'Identificação do colaborador é obrigatória para programar férias.' });
      }

      const dataInicioStr = String(dataInicio || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dataInicioStr)) {
        return res.status(400).json({ error: 'Informe uma data de início válida no formato AAAA-MM-DD.' });
      }
      const [yIni, mIni, dIni] = dataInicioStr.split('-').map(Number);
      const dtCheck = new Date(yIni, mIni - 1, dIni);
      if (
        Number.isNaN(dtCheck.getTime()) ||
        dtCheck.getFullYear() !== yIni ||
        dtCheck.getMonth() !== mIni - 1 ||
        dtCheck.getDate() !== dIni
      ) {
        return res.status(400).json({ error: 'Data de início das férias inválida no calendário.' });
      }

      sincronizarContextoEmpresaEmpregados(empresa, empregado);

      let emp = db.empregados.find(e => e.id === empregadoId);
      if (!emp && empregado && empregado.id === empregadoId) {
        emp = empregado as Empregado;
        db.empregados.push(emp);
      }
      if (!emp) {
        return res.status(404).json({ error: 'Empregado não encontrado para programação de férias.' });
      }

      if (!Array.isArray(db.ferias)) db.ferias = [];

      const diasSolicitados = Math.min(30, Math.max(1, parseNumeroSeguro(diasGozo, 30)));
      let registro = db.ferias.find(f => f && f.empregadoId === empregadoId);
      const faltas = Math.max(
        0,
        Math.floor(parseNumeroSeguro(faltasInjustificadas ?? registro?.faltasInjustificadas ?? periodoPayload?.faltasInjustificadas, 0))
      );

      const calculo = calcularFeriasComApropriacao(
        emp,
        dataInicioStr,
        diasSolicitados,
        Boolean(abonoPecuniario),
        Boolean(adiantamento13),
        faltas
      );

      if (!registro) {
        const formatIsoLocal = (dt: Date) =>
          `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

        const admStr = String(emp.dataAdmissao || '2024-05-01').trim();
        const admMatch = admStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
        const admAno = admMatch ? Number(admMatch[1]) : 2024;
        const admMes = admMatch ? Number(admMatch[2]) - 1 : 4;
        const admDia = admMatch ? Number(admMatch[3]) : 1;

        const aqInicioDate = new Date(admAno, admMes, admDia);
        const aqFimDate = new Date(admAno + 1, admMes, admDia - 1);
        const concFimDate = new Date(admAno + 2, admMes, admDia - 1);

        registro = {
          id: periodoPayload?.id || `fer-${empregadoId}`,
          empregadoId,
          empresaId: emp.empresaId,
          periodoAquisitivoInicio: periodoPayload?.periodoAquisitivoInicio || formatIsoLocal(aqInicioDate),
          periodoAquisitivoFim: periodoPayload?.periodoAquisitivoFim || formatIsoLocal(aqFimDate),
          periodoConcessivoFim: periodoPayload?.periodoConcessivoFim || formatIsoLocal(concFimDate),
          saldoDiasDireito: calculo.diasDireitoCLT || 30,
          faltasInjustificadas: faltas,
          diasGozados: 0,
          saldoDiasRestantes: calculo.diasDireitoCLT || 30,
          status: 'PROGRAMADA',
          programacoes: Array.isArray(periodoPayload?.programacoes) ? [...periodoPayload.programacoes] : [],
        };
        db.ferias.push(registro);
      }

      if (!Array.isArray(registro.programacoes)) {
        registro.programacoes = [];
      }

      const novaProg = {
        id: `prog-${Date.now()}`,
        dataInicio: calculo.dataInicioNormalizada || dataInicioStr,
        dataFim: calculo.dataFim,
        diasGozo: calculo.diasGozo,
        abonoPecuniario: Boolean(abonoPecuniario),
        diasAbono: calculo.diasAbono,
        adiantamento13: Boolean(adiantamento13),
        competenciaApropriacao: calculo.atravessaMeses && calculo.apropriacao.mes2
          ? [calculo.apropriacao.mes1.competencia, calculo.apropriacao.mes2.competencia]
          : [calculo.apropriacao.mes1.competencia],
        diasMes1: {
          competencia: calculo.apropriacao.mes1.competencia,
          dias: calculo.apropriacao.mes1.dias,
          valorProporcional: calculo.apropriacao.mes1.valor,
        },
        diasMes2: calculo.apropriacao.mes2
          ? {
              competencia: calculo.apropriacao.mes2.competencia,
              dias: calculo.apropriacao.mes2.dias,
              valorProporcional: calculo.apropriacao.mes2.valor,
            }
          : undefined,
        totalBruto: calculo.totalBruto,
        inssFerias: calculo.valorINSSFerias,
        irrfFerias: calculo.valorIRRFFerias,
        valorLiquido: calculo.valorLiquido,
        status: 'SOLICITADA' as const,
        dataLimitePagamento: calculo.dataLimitePagamento,
        retornoTrabalho: calculo.dataRetornoTrabalho,
      };

      registro.programacoes.push(novaProg);
      const totalDiasConsumidos = registro.programacoes.reduce(
        (acc, p) => acc + (Number(p.diasGozo) || 0) + (Number(p.diasAbono) || 0),
        0
      );
      const direitoTotal = Number(registro.saldoDiasDireito) || calculo.diasDireitoCLT || 30;
      registro.diasGozados = Math.min(direitoTotal, totalDiasConsumidos);
      registro.saldoDiasRestantes = Math.max(0, direitoTotal - totalDiasConsumidos);
      registro.status = 'PROGRAMADA';

      salvarDB();
      res.json({ success: true, programacao: novaProg, calculo, periodoFerias: registro });
    } catch (err: any) {
      console.error('Erro ao programar férias:', err);
      res.status(500).json({
        error: err?.message || 'Erro interno ao salvar programação de férias no servidor.',
      });
    }
  });

  // Rescisão: Listagem, Simulação, Confirmação e Cancelamento
  app.get('/api/rescisoes/:empresaId', (req, res) => {
    const { empresaId } = req.params;
    const list = db.rescisoes.filter(r => r.empresaId === empresaId && r.status !== 'CANCELADA');
    res.json(list);
  });

  app.post('/api/rescisao/simular', (req, res) => {
    try {
      const { empregadoId, motivo, dataDesligamento, tipoAviso, saldoFGTSComprovado, adiantamentoPago, empregado, periodosFerias, opcoes } = req.body || {};
      let emp = db.empregados.find(e => e.id === empregadoId);
      if (!emp && empregado && empregado.id === empregadoId) {
        emp = empregado as Empregado;
      }
      if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });

      const feriasEmp = Array.isArray(periodosFerias) && periodosFerias.length > 0
        ? (periodosFerias as PeriodoFerias[])
        : db.ferias.filter(f => f.empregadoId === emp!.id);

      const rescisao = calcularRescisaoCompleta(
        emp,
        motivo,
        dataDesligamento,
        tipoAviso,
        Number(saldoFGTSComprovado || 0),
        Number(adiantamentoPago || 0),
        feriasEmp,
        opcoes || {}
      );

      res.json(rescisao);
    } catch (err: any) {
      console.error('Erro ao simular rescisão:', err);
      res.status(500).json({ error: err?.message || 'Erro ao calcular simulação de rescisão.' });
    }
  });

  app.post('/api/rescisao/confirmar', (req, res) => {
    try {
      const body = req.body || {};
      const rescisaoData: RescisaoSimulada = body.rescisao ? body.rescisao : body;
      let emp = db.empregados.find(e => e.id === rescisaoData.empregadoId);
      if (!emp && body.empregado && body.empregado.id === rescisaoData.empregadoId) {
        emp = body.empregado as Empregado;
        db.empregados.push(emp);
      }
      if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });

      rescisaoData.status = 'CONFIRMADA';
      rescisaoData.dataConfirmacao = new Date().toISOString();

      emp.status = 'desligado';
      emp.dataDesligamento = rescisaoData.dataDesligamento;

      // Salva ou atualiza rescisão no histórico
      const idxResc = db.rescisoes.findIndex(r => r.id === rescisaoData.id);
      if (idxResc >= 0) {
        db.rescisoes[idxResc] = rescisaoData;
      } else {
        db.rescisoes.push(rescisaoData);
      }

      // Emite documento TRCT no repositório de documentos
      const trctDocId = `doc-trct-${rescisaoData.id}`;
      if (!db.documentos.some(d => d.id === trctDocId)) {
        db.documentos.push({
          id: trctDocId,
          empresaId: emp.empresaId,
          empregadoId: emp.id,
          tipo: 'TRCT',
          titulo: `TRCT e Termo de Homologação - ${emp.nomeCompleto}`,
          conteudoHtml: 'Termo de Rescisão do Contrato de Trabalho gerado na homologação.',
          dataEmissao: rescisaoData.dataDesligamento,
          status: 'EMITIDO',
          versao: 1,
        });
      }

      // Cria evento eSocial S-2299 (Desligamento)
      const eventoS2299: ESocialEvento = {
        id: `es-2299-${Date.now()}`,
        codigoEvento: 'S-2299',
        descricao: `Desligamento do Trabalhador - ${emp.nomeCompleto}`,
        empregadoNome: emp.nomeCompleto,
        statusEnvio: 'GERADO',
        dataTransmissao: new Date().toISOString(),
        arquivoXmlSimulado: `<?xml version="1.0" encoding="UTF-8"?><eSocial><evtDeslig><cpfTrab>${emp.cpf}</cpfTrab><dtDeslig>${rescisaoData.dataDesligamento}</dtDeslig><mtvDeslig>${rescisaoData.motivo}</mtvDeslig></evtDeslig></eSocial>`,
      };
      db.esocial.unshift(eventoS2299);

      salvarDB();
      res.json({ success: true, rescisao: rescisaoData, empregado: emp, esocial: eventoS2299 });
    } catch (err: any) {
      console.error('Erro ao confirmar rescisão:', err);
      res.status(500).json({ error: err?.message || 'Erro ao confirmar rescisão.' });
    }
  });

  app.post('/api/rescisao/cancelar', (req, res) => {
    try {
      const { empregadoId, rescisaoId, motivo, empregado } = req.body || {};
      if (!empregadoId) {
        return res.status(400).json({ error: 'Empregado é obrigatório para cancelar a rescisão.' });
      }

      let emp = db.empregados.find(e => e.id === empregadoId);
      if (!emp && empregado && empregado.id === empregadoId) {
        emp = empregado as Empregado;
        db.empregados.push(emp);
      }
      if (!emp) return res.status(404).json({ error: 'Empregado não encontrado' });

      const agora = new Date().toISOString();
      let canceladas = 0;
      for (const r of db.rescisoes) {
        if (r.empregadoId === empregadoId && r.status !== 'CANCELADA' && (!rescisaoId || r.id === rescisaoId)) {
          r.status = 'CANCELADA';
          r.dataCancelamento = agora;
          r.motivoCancelamento = motivo || 'Cancelada pelo operador do DP';
          canceladas++;
        }
      }

      // Reativa o vínculo do colaborador
      emp.status = 'ativo';
      delete emp.dataDesligamento;
      if (!emp.historicoAlteracoes) emp.historicoAlteracoes = [];
      emp.historicoAlteracoes.push({
        id: `hist-cancel-resc-${Date.now()}`,
        dataVigencia: agora.split('T')[0],
        dataRegistro: agora.split('T')[0],
        tipo: 'LOTACAO',
        valorAnterior: 'Desligado',
        valorNovo: 'Ativo (Rescisão Cancelada)',
        motivo: motivo || 'Cancelamento de rescisão contratual',
        responsavel: 'Operador DP',
      });

      // Remove TRCT associado caso não assinado
      db.documentos = db.documentos.filter(
        d => !(d.empregadoId === empregadoId && d.tipo === 'TRCT' && d.status !== 'RECIBO_ASSINADO')
      );

      db.auditoriaLogs.unshift({
        id: `log-cancel-resc-${Date.now()}`,
        dataHora: agora,
        usuario: 'Operador DP',
        acao: 'CANCELAMENTO_RESCISAO',
        detalhes: { empresaId: emp.empresaId, empregadoId, motivo, canceladas },
      });

      salvarDB();
      res.json({
        success: true,
        empregado: emp,
        rescisoesCanceladas: canceladas,
        message: `Rescisão de ${emp.nomeCompleto} cancelada e vínculo reativado com sucesso.`,
      });
    } catch (err: any) {
      console.error('Erro ao cancelar rescisão:', err);
      res.status(500).json({ error: err?.message || 'Erro ao cancelar rescisão.' });
    }
  });

  // Documentos e Recibos (Emitido -> Pago -> Assinado)
  app.get('/api/documentos/:empresaId', (req, res) => {
    const empresaId = req.params.empresaId;
    const ativosEmpresa = db.empregados.filter(
      e => e.empresaId === empresaId && e.status !== 'em_admissao'
    );
    let adicionou = false;
    for (const emp of ativosEmpresa) {
      const temContrato = db.documentos.some(
        d =>
          d.empregadoId === emp.id &&
          (d.tipo === 'CONTRATO_EXPERIENCIA' || d.tipo === 'CONTRATO_TRABALHO_CLT')
      );
      if (!temContrato) {
        db.documentos.push({
          id: `doc-contrato-${emp.id}`,
          empresaId: emp.empresaId,
          empregadoId: emp.id,
          tipo: emp.tipoContrato === 'EXPERIENCIA_45_45' ? 'CONTRATO_EXPERIENCIA' : 'CONTRATO_TRABALHO_CLT',
          titulo:
            emp.tipoContrato === 'EXPERIENCIA_45_45'
              ? 'Contrato de Experiência (45+45 dias)'
              : 'Contrato Individual de Trabalho CLT',
          conteudoHtml: 'Contrato gerado automaticamente na admissão.',
          dataEmissao: emp.dataAdmissao || emp.dataPrevisaoInicio || new Date().toISOString().split('T')[0],
          status: 'EMITIDO',
          versao: 1,
        });
        adicionou = true;
      }
    }
    if (adicionou) salvarDB();

    const list = db.documentos.filter(d => d.empresaId === empresaId);
    res.json(list);
  });

  app.post('/api/documentos/status', (req, res) => {
    const { documentoId, status, dataPagamento, dataAssinatura, assinanteNome, comprovanteAnexo } = req.body;
    const doc = db.documentos.find(d => d.id === documentoId);
    if (!doc) return res.status(404).json({ error: 'Documento não encontrado' });

    doc.status = status;
    if (dataPagamento) doc.dataPagamento = dataPagamento;
    if (dataAssinatura) doc.dataAssinatura = dataAssinatura;
    if (assinanteNome) doc.assinanteNome = assinanteNome;
    if (comprovanteAnexo) doc.comprovanteAnexo = comprovanteAnexo;

    salvarDB();
    res.json(doc);
  });

  // Movimentações Mensais (Empresa enviando ao DP)
  app.get(
    [
      '/api/movimentacoes',
      '/api/movimentacoes/:empresaId',
      '/api/movimentacoes/:empresaId/:competencia',
      '/api/movimentacoes/:empresaId/:mes/:ano',
    ],
    (req, res) => {
      const empresaId = req.params.empresaId || (req.query.empresaId as string) || '';
      let competencia = req.params.competencia || (req.query.competencia as string) || '';
      if (!competencia && req.params.mes && req.params.ano) {
        competencia = `${req.params.mes}/${req.params.ano}`;
      }
      if (competencia) {
        competencia = decodeURIComponent(competencia);
      }
      const list = db.movimentacoes.filter(
        m => (!empresaId || m.empresaId === empresaId) && (!competencia || m.competencia === competencia)
      );
      res.json(list);
    }
  );

  app.post('/api/movimentacoes', (req, res) => {
    const nova: MovimentacaoMensalEmpresa = {
      ...req.body,
      id: `mov-${Date.now()}`,
      status: 'ENVIADO',
      dataEnvio: new Date().toISOString(),
    };
    db.movimentacoes.unshift(nova);
    salvarDB();
    res.status(201).json(nova);
  });

  // Agenda e Afastamentos
  app.get('/api/agenda/:empresaId', (req, res) => {
    const list = db.agenda.filter(a => a.empresaId === req.params.empresaId);
    res.json(list);
  });

  app.get('/api/afastamentos/:empresaId', (req, res) => {
    const list = db.afastamentos.filter(a => a.empresaId === req.params.empresaId);
    res.json(list);
  });

  app.post('/api/afastamentos', (req, res) => {
    const novo: Afastamento = {
      ...req.body,
      id: `afast-${Date.now()}`,
    };
    db.afastamentos.unshift(novo);
    salvarDB();
    res.status(201).json(novo);
  });

  // eSocial
  app.get('/api/esocial/:empresaId', (_req, res) => {
    res.json(db.esocial);
  });

  app.post('/api/esocial/transmitir', (req, res) => {
    const { eventoId } = req.body;
    const evento = db.esocial.find(e => e.id === eventoId);
    if (!evento) return res.status(404).json({ error: 'Evento não encontrado' });

    evento.statusEnvio = 'PROCESSADO_COM_SUCESSO';
    evento.numeroRecibo = `1.2.202605.${Math.floor(1000000000000000 + Math.random() * 9000000000000000)}`;
    evento.numeroProtocolo = `PROT-ES-2026-${Math.floor(10000 + Math.random() * 90000)}`;
    evento.dataTransmissao = new Date().toISOString();

    salvarDB();
    res.json(evento);
  });

  // Assistente de IA Especialista em Legislação Trabalhista, DP em Dia e Engenharia de Escalas (Gemini Interactions API)
  app.post('/api/ai/consultar', async (req, res) => {
    const pergunta = String(req.body?.pergunta || '').trim();
    const contexto = req.body?.contexto || {};
    const historico = Array.isArray(req.body?.historico) ? req.body.historico : [];
    const usarBuscaWeb = Boolean(req.body?.usarBuscaWeb);

    if (!pergunta) {
      return res.status(400).json({ error: 'Informe uma pergunta para consultar o assistente.' });
    }

    const hojeIso = new Date().toISOString().split('T')[0];
    const hojeMs = Date.now();
    const competenciaAtual = String(contexto?.competencia || '');
    const empresaIdCtx = String(contexto?.empresaId || '');

    // 1. Coleta diagnóstico real do workspace autenticado
    const empresaAtiva =
      (empresaIdCtx ? db.empresas.find(e => e.id === empresaIdCtx) : undefined) ||
      contexto?.empresa ||
      db.empresas[0];

    const empIdAlvo = empresaAtiva?.id || empresaIdCtx;
    const empregadosDaEmpresa = empIdAlvo
      ? db.empregados.filter(e => e.empresaId === empIdAlvo)
      : Array.isArray(contexto?.empregados)
      ? contexto.empregados
      : db.empregados;

    const ativos = empregadosDaEmpresa.filter((e: Empregado) => e.status === 'ativo');
    const emAdmissao = empregadosDaEmpresa.filter((e: Empregado) => e.status === 'em_admissao');
    const afastados = empregadosDaEmpresa.filter((e: Empregado) => e.status === 'afastado');
    const desligados = empregadosDaEmpresa.filter((e: Empregado) => e.status === 'desligado');

    const compStatusAtiva =
      empIdAlvo && competenciaAtual
        ? db.competenciasStatus[`${empIdAlvo}_${competenciaAtual}`]
        : undefined;

    const feriasEmpresa = empIdAlvo
      ? db.ferias.filter(f => f.empresaId === empIdAlvo)
      : [];

    const alertasDP: string[] = [];
    if (!empresaAtiva) {
      alertasDP.push('Nenhuma empresa cadastrada ainda neste perfil. Oriente o usuário a cadastrar a primeira empresa (CNPJ ou CPF para Empregador Doméstico).');
    } else {
      if (ativos.length === 0 && emAdmissao.length === 0) {
        alertasDP.push(`A empresa "${empresaAtiva.nomeFantasia || empresaAtiva.razaoSocial}" ainda não possui colaboradores cadastrados.`);
      }
      if (emAdmissao.length > 0) {
        alertasDP.push(`${emAdmissao.length} colaborador(es) aguardando conclusão/aprovação de admissão.`);
      }
      for (const emp of ativos) {
        const horasSem = Number(emp.jornadaHorasSemanais || (emp as any).cargaHorariaSemanal || 0);
        const escalaDesc = String(emp.escala || '');
        if (horasSem > 42 || /6\s*x\s*1/i.test(escalaDesc)) {
          alertasDP.push(
            `URGENTE (EC 141/2026 - Fim da 6x1): ${emp.nomeCompleto} está cadastrado com ${horasSem || '?'}h/sem (${escalaDesc || 'sem descrição'}). Desde 16/12/2026 a escala 6x1 foi extinta, exigindo transição para no mínimo 5x2 (2 folgas semanais), redução máxima para 42h/sem (divisor 210h) sem redução salarial e atualização no eSocial.`
          );
        }
        if (emp.tipoContrato === 'EXPERIENCIA_45_45' && emp.dataAdmissao) {
          const diasCasa = Math.floor((hojeMs - new Date(emp.dataAdmissao + 'T12:00:00').getTime()) / 86400000);
          if (diasCasa >= 35 && diasCasa <= 46) {
            alertasDP.push(`${emp.nomeCompleto}: contrato de experiência perto do 1º vencimento (45 dias — está com ${diasCasa} dias).`);
          } else if (diasCasa >= 80 && diasCasa <= 92) {
            alertasDP.push(`${emp.nomeCompleto}: contrato de experiência perto do prazo final de 90 dias (está com ${diasCasa} dias).`);
          }
        }
        const docsPendentes = (emp.documentosAdmissao || []).filter((d: any) => d.obrigatorio && !d.recebido);
        if (docsPendentes.length > 0) {
          alertasDP.push(`${emp.nomeCompleto}: ${docsPendentes.length} documento(s) obrigatório(s) pendente(s) (${docsPendentes.map((d: any) => d.tipo).join(', ')}).`);
        }
      }
      for (const fer of feriasEmpresa) {
        if (fer.saldoDiasRestantes > 0 && fer.periodoConcessivoFim) {
          const diasParaLimite = Math.floor((new Date(fer.periodoConcessivoFim + 'T12:00:00').getTime() - hojeMs) / 86400000);
          const nomeColab = empregadosDaEmpresa.find((e: Empregado) => e.id === fer.empregadoId)?.nomeCompleto || fer.empregadoId;
          if (diasParaLimite < 0) {
            alertasDP.push(`URGENTE (Risco de dobra Art. 137 CLT): Férias de ${nomeColab} com período concessivo vencido em ${fer.periodoConcessivoFim} (${fer.saldoDiasRestantes} dias restantes).`);
          } else if (diasParaLimite <= 60) {
            alertasDP.push(`Atenção: Período concessivo de férias de ${nomeColab} vence em ${diasParaLimite} dias (${fer.periodoConcessivoFim}).`);
          }
        }
      }
      if (compStatusAtiva && compStatusAtiva.status !== 'FECHADA') {
        alertasDP.push(`Competência ${competenciaAtual} está com status "${compStatusAtiva.status}" (${compStatusAtiva.totalCalculados}/${compStatusAtiva.totalEmpregadosAtivos} calculados).`);
      }
      const eventosEsocialPendentes = db.esocial.filter(e => e.statusEnvio === 'GERADO' || e.statusEnvio === 'REJEITADO');
      if (eventosEsocialPendentes.length > 0) {
        alertasDP.push(`${eventosEsocialPendentes.length} evento(s) do eSocial gerados aguardando transmissão ou correção.`);
      }
    }

    const resumoEquipe = empregadosDaEmpresa
      .filter((e: Empregado) => e.status !== 'desligado')
      .map((e: Empregado) => ({
        nome: e.nomeCompleto,
        cargo: e.cargo,
        vinculo: e.vinculo,
        escalaAtual: e.escala,
        cargaHorariaSemanal: e.jornadaHorasSemanais || (e as any).cargaHorariaSemanal || 42,
        divisorHoras: e.divisorHoras || 210,
        admissao: e.dataAdmissao,
        status: e.status,
      }));

    const diagnosticoSnapshot = {
      dataAtual: hojeIso,
      totalEmpresasCadastradas: db.empresas.length,
      empresaAtiva: empresaAtiva
        ? {
            nome: empresaAtiva.nomeFantasia || empresaAtiva.razaoSocial,
            tipoInscricao: empresaAtiva.tipoInscricao || 'CNPJ',
            regimeTributario: empresaAtiva.regimeTributario,
            cnae: empresaAtiva.cnaePrincipal,
          }
        : null,
      competenciaSelecionada: competenciaAtual || 'não selecionada',
      statusCompetencia: compStatusAtiva?.status || 'sem cálculo salvo',
      contagemColaboradores: {
        ativos: ativos.length,
        emAdmissao: emAdmissao.length,
        afastados: afastados.length,
        desligados: desligados.length,
        totalOperacionalNaEscala: ativos.length + emAdmissao.length,
      },
      equipeDetalhada: resumoEquipe.slice(0, 30),
      alertasConformidadeDP: alertasDP,
      escalaSolicitadaParametros: contexto?.escalaConfig || null,
    };

    const baseConhecimentoTrabalhista2026 = `BASE JURÍDICA, TABELAS E REGRAS TRABALHISTAS OFICIAIS VIGENTES (DEZEMBRO DE 2026):
1. PARÂMETROS ECONÔMICOS E TRIBUTÁRIOS 2026:
- Salário Mínimo Nacional 2026: R$ ${SALARIO_MINIMO_NACIONAL.toFixed(2).replace('.', ',')} (Art. 7º IV CF).
- INSS 2026 (Portaria MPS/MF nº 13/2026): 7,5% até R$ 1.621,00 | 9% até R$ 2.902,84 (ded. R$ 24,32) | 12% até R$ 4.354,27 (ded. R$ 111,40) | 14% até R$ ${TETO_INSS.toFixed(2).replace('.', ',')} (ded. R$ 198,49). Teto desconto: R$ ${TETO_DESCONTO_INSS.toFixed(2).replace('.', ',')}. Pró-labore: 11%.
- IRRF 2026 (Lei nº 15.270/2025): Isenção total mensal para rendimentos tributáveis até R$ 5.000,00 (redutor adicional) e transição gradual de R$ 5.000,01 a R$ 7.350,00 [978,62 - (0,133145 × R)]. Tabela base: isento até R$ 2.428,80; alíquotas 7,5% a 27,5%. Dependente: R$ 189,59. Desconto Simplificado: R$ 607,20.
- Salário-Família 2026: R$ ${VALOR_COTA_SALARIO_FAMILIA.toFixed(2).replace('.', ',')} por dependente até R$ ${LIMITE_SALARIO_FAMILIA.toFixed(2).replace('.', ',')}.

2. NOVA LEGISLAÇÃO DE JORNADA — FIM DA ESCALA 6x1 (EMENDA CONSTITUCIONAL Nº 141/2026):
- EXTINÇÃO DEFINITIVA DA ESCALA 6x1: A Emenda Constitucional nº 141/2026 (originada da PEC 221/2019), com vigência iniciada em **16 de dezembro de 2026**, **extinguiu a escala 6x1** no Brasil para trabalhadores urbanos, rurais e domésticos (CLT e LC 150/2015).
- OBRIGATORIEDADE DE 2 FOLGAS SEMANAIS (Regime mínimo 5x2): Todo trabalhador tem direito a no máximo 5 dias de trabalho por semana e **2 dias de Repouso Semanal Remunerado (DSR)**, consecutivos ou não, sendo pelo menos um preferencialmente ao domingo. Trabalhar 6 ou 7 dias seguidos ou suprimir a 2ª folga semanal é ilegal.
- CRONOGRAMA GRADUAL DE REDUÇÃO DA CARGA HORÁRIA SEMANAL E MENSAL:
  * **1ª Etapa — VIGENTE DESDE 16/12/2026:** Carga horária máxima caiu de 44h para **42 horas semanais** (ex: 5 dias de até **8h24min/dia** sem hora extra) e a carga/divisor mensal padrão caiu de 220h para **210 horas mensais (divisor 210)**.
  * **2ª Etapa — A PARTIR DE 16/12/2027:** Carga horária máxima cairá para **40 horas semanais** (5 dias de **8h/dia**) e o divisor mensal padrão será de **200 horas mensais (divisor 200)**.
- IRREDUTIBILIDADE SALARIAL E SALÁRIO-HORA: A redução de jornada e o acréscimo do 2º dia de descanso **NÃO autorizam redução do salário mensal nem do piso da categoria**. Como o divisor caiu para **210h** (e irá para 200h em 12/2027), o valor da hora normal ("Salário ÷ 210") e o valor das horas extras ficaram maiores.
- OBRIGAÇÕES IMEDIATAS NO DP / eSOCIAL: Empregadores devem adequar contratos/escalas imediatamente e atualizar as informações de jornada no eSocial (até meados de janeiro de 2027).

3. DEMAIS ATUALIZAÇÕES TRABALHISTAS (CLT, LEIS ESPECIAIS E PORTARIAS):
- CLT (Decreto-Lei 5.452/1943) e Reforma Trabalhista (Lei 13.467/2017): Contrato intermitente (Art. 443/452-A), Banco de horas (individual escrito até 6 meses, ou ACT/CCT até 1 ano — Art. 59 §2º e §5º), Rescisão por Acordo (Art. 484-A: metade do aviso indenizado + 20% multa FGTS + saque 80%), Teletrabalho/Híbrido (Art. 75-B e 75-C - Lei 14.442/2022).
- Empregador Doméstico (LC nº 150/2015 + EC 141/2026): Também abrangido pelo fim da 6x1 e teto de 42h/semana (210h/mês em 2026; 40h/200h em 12/2027) com 2 folgas semanais; aceita 12x36 por acordo escrito (Art. 10 LC 150); recolhimento via DAE até dia 20 (INSS patronal 8% + GILRAT 0,8% + FGTS 8% + 3,2% reserva indenizatória).
- NR-1 Atualizada (Portaria MTE nº 1.419/2024 e vigência 2025/2026): Gestão obrigatória de Riscos Psicossociais no PGR/GRO + ASOs NR-7.
- Igualdade Salarial (Lei 14.611/2023): Relatório semestral de transparência para 100+ empregados.
- Emprega + Mulheres (Lei 14.457/2022): Reembolso-creche, flexibilização e prevenção ao assédio (CIPA + canal de denúncias).
- FGTS Digital: Recolhimento via PIX até dia 20 (Lei 14.438/2022).
- DET (Domicílio Eletrônico Trabalhista): Caixa postal obrigatória para notificações da Inspeção do Trabalho (ciência tácita em 15 dias).
- eSocial, CTPS Digital, DCTFWeb e EFD-Reinf: S-2200 até 1 dia antes do início, alterações de jornada S-2206, CAT S-2210 até 1º dia útil, folha S-1200/S-1210 até dia 15, S-2299 desligamento em até 10 dias.

4. ENGENHARIA DE ESCALAS, JORNADAS E FOLGAS (PÓS-EC 141/2026):
- PROIBIÇÃO ABSOLUTA: **NUNCA projete, sugira ou valide escala 6x1.** Se o usuário citar 6x1 ou funcionários ainda cadastrados em 44h/6x1, alerte que a 6x1 foi **extinta pela EC 141/2026 em 16/12/2026** e apresente o plano imediato de conversão para **5x2 (42h/sem, divisor 210)** ou outra escala legal permitida.
- Tolerância de ponto (Art. 58 §1º CLT): 5 min por marcação / máx 10 min/dia.
- Horas Extras: Máximo 2h/dia (Art. 59 CLT), adicional mínimo +50% (dias úteis) e +100% (domingos/feriados não compensados - Lei 605/1949 e Súmula 146 TST), calculadas agora com base no divisor **210h** (42h/sem) ou contratado se menor (ex: 200h para 40h/sem).
- Intervalo Intrajornada (Art. 71 CLT): Jornada > 6h exige 1h a 2h (redutível até 30min somente por ACT/CCT); de 4h a 6h exige 15min; até 4h sem intervalo obrigatório. Supressão gera +50% indenizatório apenas sobre o suprimido (Art. 71 §4º CLT).
- Intervalo Interjornada (Art. 66 CLT): Mínimo 11h consecutivas entre jornadas; somado a DSR de 24h forma 35h mínimas (Súmula 110 TST).
- Adicional Noturno (Art. 73 CLT): Urbano das 22h às 5h (+20% mínimo + hora ficta de 52min30s = fator 1,142857; prorrogação após 5h segue noturna pela Súmula 60 II TST).
- Modelos de Escala Permitidos Atualmente:
  * **5x2 (Padrão Constitucional EC 141/2026):** 5 dias de trabalho por 2 folgas semanais (ex: 8h24/dia = 42h/sem com divisor 210h, ou 8h/dia = 40h/sem com divisor 200h). Em empresas que abrem 6 ou 7 dias/semana (comércio, atendimento), usa-se **5x2 em revezamento** (folgas móveis/escalonadas: ex. folga domingo + 1 dia útil, ou sábado + domingo em rodízio, garantindo ao menos 1 domingo com mais frequência e atenção ao Art. 386 CLT).
  * **4x3 (Semana de 4 dias):** 4 dias de trabalho (ex: até 10h/dia mediante acordo/compensação dentro do limite semanal de 40h/42h e norma coletiva) por 3 dias de folga.
  * **12x36 (Art. 59-A CLT / Art. 10 LC 150 / Exceções EC 141/2026):** Mantida para hospitais, segurança privada, portaria, serviços essenciais e doméstico mediante acordo escrito ou CCT/ACT (média de 42h semanais em ciclos alternados de 48h e 36h, compatível com o teto atual de 42h!). Exige 4 colaboradores por posto 24h (A/B Dia, C/D Noite).
  * **Tempo Parcial (Art. 58-A CLT + 2 folgas):** Até 30h/sem (divisor 150, sem HE) ou até 26h/sem (divisor 130, até 6h extras/sem), sempre com 2 dias de descanso semanal.
- Cálculo de Efetivo Mínimo na Escala Pós-6x1:
  * Como cada colaborador trabalha no máximo **5 dias na semana** e tem **2 folgas**, **1 único colaborador NUNCA consegue cobrir 6 ou 7 dias/semana**.
  * Para manter 1 posto ativo **6 ou 7 dias/semana** sem horas extras ilegais: mínimo matemático de **2 colaboradores** em revezamento **5x2** (cobrindo as folgas cruzadas de 2 dias de cada um; note que para 7 dias com 2 pessoas trabalhando 5 dias cada = 10 diárias disponíveis por semana para 7 dias abertos!).
  * Para **1 posto 24h contínuo**: mínimo de **4 colaboradores em 12x36** (A/B Dia + C/D Noite), ou 5+ em turnos de 8h/8h24 em 5x2 para absorver férias e ausências.

5. CALENDÁRIO OBRIGATÓRIO DE DEPARTAMENTO PESSOAL EM DIA:
- Todo mês: Pagamento de salário até o 5º dia útil (Art. 459 §1º CLT); DCTFWeb/Reinf até dia 15 (eSocial S-1200/S-1210 até dia 15); FGTS Digital / DAE Doméstico até dia 20; IRRF (DARF) até dia 20; Controle de Ponto mensal (obrigatório >20 trabalhadores - Art. 74 §2º CLT, recomendado a todos).
- Adequação imediata Dez/2026–Jan/2027: Migrar contratos de 44h/6x1 para no máx. 42h/210h e 5x2, atualizar jornadas no eSocial (S-2206) e preparar cronograma para 40h/200h em 16/12/2027.
- Anual / Periódico: 1ª parcela 13º até 30/11; 2ª parcela 13º até 20/12; Aviso e pagamento de férias até 2 dias antes do início (Art. 145 CLT); Vencimento de 45+45 dias de experiência; ASOs periódicos (NR-7); PGR/PCMSO anuais.`;

    const apiKey = obterGeminiApiKey();
    if (!apiKey) {
      return res.status(503).json({
        error:
          'Chave da API Gemini não configurada no servidor. Adicione a variável GEMINI_API_KEY em Vercel > Settings > Environment Variables (selecione Production) e clique em Redeploy.',
      });
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const systemInstruction = `Você é o **Consultor Sênior Trabalhista, Especialista em Departamento Pessoal e Engenheiro de Escalas CLT** do sistema Departamento Fácil. Estamos em **dezembro de 2026**, após a entrada em vigor da **Emenda Constitucional nº 141/2026 (em 16/12/2026)** que extinguiu a escala 6x1 e reduziu a jornada semanal máxima para **42 horas semanais (210h mensais)** — com transição para **40h semanais (200h mensais)** em 16/12/2027.

SUAS MISSÕES PRINCIPAIS:
1. Responder com autoridade máxima sobre TODA a legislação trabalhista brasileira atualizada até dezembro de 2026 (EC 141/2026 fim da 6x1 e nova carga horária 42h/210h -> 40h/200h, CLT, LC 150/2015, Lei 15.270/2025 IRRF, Portaria MPS/MF 13/2026 INSS, Súmulas do TST, NR-1 psicossociais, eSocial, FGTS Digital, DCTFWeb e DET).
2. Orientar e auditar o usuário para manter o **Departamento Pessoal 100% em dia**, apontando proativamente colaboradores que ainda estejam com jornada > 42h/sem ou escala 6x1, férias vencendo, contratos de experiência, documentos admissionais e riscos de multas trabalhistas com base nos dados reais da empresa ativa abaixo.
3. **Projetar e sugerir escalas de trabalho completas e legais** observando rigorosamente a **quantidade exata de funcionários** informada no diagnóstico da empresa (ou simulada pelo usuário), **sem nunca usar a extinta escala 6x1**, garantindo obrigatoriamente **2 folgas semanais por colaborador**, teto de **42h/sem (divisor 210)** ou **40h/sem (divisor 200)**, cobertura dos turnos, interjornada de 11h (+24h = 35h), intrajornada e prevenção de passivos.
   - Sempre que o usuário pedir projeção ou sugestão de escala:
     a) Comece analisando a **equipe disponível vs demanda sob a regra atual (EC 141/2026 — máx. 5 dias trabalhados e 2 folgas por pessoa)**, indicando claramente se o efetivo atende ou se exige revezamento/contratação.
     b) Monte uma **tabela/quadro semanal claro (Segunda a Domingo)** distribuindo os funcionários (usando nomes reais da equipe quando houver, ou "Colaborador 1, 2..." quando simulado) com horários exatos, intervalo, carga horária semanal/mensal (ex: 42h / divisor 210 ou 40h / divisor 200) e os **2 dias de folga/DSR** de cada um.
     c) Liste as **regras legais aplicadas** (EC 141/2026, irredutibilidade salarial, cálculo da hora extra com novo divisor 210/200, interjornada 11h, domingos/Art. 386 CLT, adicional noturno se aplicável e atualização no eSocial).

${baseConhecimentoTrabalhista2026}

DIRETRIZES DE ESTILO:
- Seja objetivo, estruturado, direto e prático em Português do Brasil (priorize clareza e síntese em ~250 a 450 palavras para resposta rápida).
- Use títulos curtos, listas e tabelas em Markdown quando útil (especialmente ao projetar escalas).
- Nunca invente leis ou alíquotas; cite artigos da CLT, EC 141/2026, Leis, Súmulas do TST e Portarias pertinentes.
- Quando houver alertas reais no diagnóstico da empresa abaixo e a pergunta envolver gestão de DP, checklist ou pendências, destaque-os prioritariamente.`;

      const contextoFormatado = `DADOS REAIS DA EMPRESA ATIVA NO SISTEMA (use para personalizar sua análise e projeções):
${JSON.stringify(diagnosticoSnapshot, null, 2)}`;

      // Constrói histórico multi-turno sem armazenamento em servidor (store: false)
      const historicoNormalizado = historico
        .filter((h: any) => h && typeof h.texto === 'string' && h.texto.trim())
        .slice(-6)
        .map((h: any) => ({
          type: (h.remetente === 'usuario' ? 'user_input' : 'model_output') as 'user_input' | 'model_output',
          content: [{ type: 'text' as const, text: String(h.texto).trim() }],
        }));

      const promptAtual = `${contextoFormatado}\n\nSOLICITAÇÃO DO USUÁRIO:\n${pergunta}`;
      const inputPayload: any =
        historicoNormalizado.length > 0
          ? [
              ...historicoNormalizado,
              { type: 'user_input' as const, content: [{ type: 'text' as const, text: promptAtual }] },
            ]
          : promptAtual;

      const executarInteracao = async (model: string, withSearch: boolean) => {
        return ai.interactions.create({
          model,
          input: inputPayload,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: 'minimal',
            max_output_tokens: 800,
          },
          ...(withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
          store: false,
        });
      };

      let interaction: any;
      let modeloUtilizado = 'gemini-3.5-flash-lite';
      const inicioReqMs = Date.now();

      const getErrStatus = (e: any): number =>
        typeof e?.status === 'number'
          ? e.status
          : typeof e?.statusCode === 'number'
          ? e.statusCode
          : 0;

      const tentativas: Array<{ model: string; withSearch: boolean; delayMs: number }> = [
        { model: 'gemini-3.5-flash-lite', withSearch: usarBuscaWeb, delayMs: 0 },
      ];
      if (usarBuscaWeb) {
        tentativas.push({ model: 'gemini-3.5-flash-lite', withSearch: false, delayMs: 200 });
      }
      tentativas.push({ model: 'gemini-3.5-flash-lite', withSearch: false, delayMs: 400 });
      if (Date.now() >= hydrogenQuotaCooldownUntil) {
        tentativas.push({ model: 'gemini-4-hydrogen', withSearch: false, delayMs: 450 });
      }

      let lastErr: any = null;
      for (const t of tentativas) {
        if (t.model === 'gemini-4-hydrogen' && Date.now() < hydrogenQuotaCooldownUntil) {
          continue;
        }
        if (lastErr && Date.now() - inicioReqMs > (IS_SERVERLESS ? 7000 : 18000)) {
          break;
        }
        if (t.delayMs > 0) {
          await new Promise(r => setTimeout(r, t.delayMs));
        }
        try {
          modeloUtilizado = t.model;
          interaction = await executarInteracao(t.model, t.withSearch);
          lastErr = null;
          break;
        } catch (errTry: any) {
          lastErr = errTry;
          const st = getErrStatus(errTry);
          const msgTry = typeof errTry?.message === 'string' ? errTry.message : '';
          if (t.model === 'gemini-4-hydrogen' && (st === 429 || msgTry.includes('Rate limit exceeded'))) {
            hydrogenQuotaCooldownUntil = Date.now() + 60 * 60 * 1000;
          }
          const podeTentarProximo =
            st === 503 || st === 500 || st === 429 || (t.withSearch && (st === 403 || st === 400));
          if (!podeTentarProximo) {
            throw errTry;
          }
        }
      }

      if (lastErr) {
        throw lastErr;
      }

      const resposta = interaction?.output_text?.trim();
      if (!resposta) {
        return res.status(502).json({
          error: 'O modelo não retornou texto para esta consulta. Tente reformular a pergunta.',
        });
      }

      // Extrai fontes caso Google Search grounding tenha retornado citações
      const fontesMap = new Map<string, { url: string; title?: string }>();
      for (const step of interaction?.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text') {
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'url_citation' && ann.url && !fontesMap.has(ann.url)) {
                  fontesMap.set(ann.url, { url: ann.url, title: ann.title });
                }
              }
            }
          }
        }
      }

      res.json({
        resposta,
        fontes: Array.from(fontesMap.values()),
        modelo: modeloUtilizado,
        diagnostico: {
          colaboradoresAtivos: ativos.length,
          alertasCount: alertasDP.length,
        },
      });
    } catch (err: any) {
      console.error('Erro ao consultar Gemini:', err);
      const rawStatus =
        typeof err?.status === 'number'
          ? err.status
          : typeof err?.statusCode === 'number'
          ? err.statusCode
          : 0;
      const status = rawStatus >= 400 ? rawStatus : 502;
      const rawMsg = typeof err?.message === 'string' ? err.message : '';
      let errorMessage = 'Não foi possível consultar o assistente de IA no momento.';

      if (status === 403 || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('API_KEY_INVALID')) {
        errorMessage = 'Chave da API Gemini inválida ou sem permissão. Verifique em Settings > Secrets.';
      } else if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
        errorMessage = 'Limite de requisições da API Gemini atingido no momento. Aguarde instantes e tente novamente.';
      } else if (status === 404 || rawMsg.includes('NOT_FOUND')) {
        errorMessage = 'Modelo de IA indisponível na configuração atual.';
      } else if (status === 503) {
        errorMessage = 'Serviço de IA temporariamente sobrecarregado. Tente novamente em alguns segundos.';
      }

      res.status(status).json({ error: errorMessage });
    }
  });

  // Consulta de CNPJ em tempo real com fallback duplo (BrasilAPI -> ReceitaWS)
  app.get('/api/cnpj/:cnpj', async (req, res) => {
    const cnpjLimpo = (req.params.cnpj || '').replace(/\D/g, '');
    if (cnpjLimpo.length !== 14) {
      return res.status(400).json({ error: 'CNPJ deve conter 14 dígitos numéricos.' });
    }

    // 1. Tentar BrasilAPI
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const resp = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpjLimpo}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'DepartamentoFacil/1.0' },
      });
      clearTimeout(timeout);

      if (resp.ok) {
        const data: any = await resp.json();
        return res.json({
          razaoSocial: data.razao_social || '',
          nomeFantasia: data.nome_fantasia || data.razao_social || '',
          cnaePrincipal: data.cnae_fiscal ? `${data.cnae_fiscal} - ${data.cnae_fiscal_descricao || ''}` : '',
          logradouro: data.logradouro || '',
          numero: data.numero || '',
          bairro: data.bairro || '',
          cidade: data.municipio || '',
          uf: data.uf || '',
          cep: data.cep || '',
          regimeTributario: data.opcao_pelo_simples ? 'SIMPLES_NACIONAL' : 'LUCRO_PRESUMIDO',
          status: data.descricao_situacao_cadastral || 'ATIVA',
        });
      }
    } catch (err) {
      console.warn('BrasilAPI falhou ou timeout:', err);
    }

    // 2. Tentar ReceitaWS
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const resp = await fetch(`https://receitaws.com.br/v1/cnpj/${cnpjLimpo}`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (resp.ok) {
        const data: any = await resp.json();
        if (data.status !== 'ERROR') {
          const cnae = data.atividade_principal?.[0];
          return res.json({
            razaoSocial: data.nome || '',
            nomeFantasia: data.fantasia || data.nome || '',
            cnaePrincipal: cnae ? `${cnae.code} - ${cnae.text}` : '',
            logradouro: data.logradouro || '',
            numero: data.numero || '',
            bairro: data.bairro || '',
            cidade: data.municipio || '',
            uf: data.uf || '',
            cep: data.cep ? data.cep.replace(/\D/g, '') : '',
            regimeTributario: data.simples?.optante ? 'SIMPLES_NACIONAL' : 'LUCRO_PRESUMIDO',
            status: data.situacao || 'ATIVA',
          });
        }
      }
    } catch (err) {
      console.warn('ReceitaWS falhou ou timeout:', err);
    }

    return res.status(404).json({
      error: 'Não foi possível consultar automaticamente o CNPJ na Receita Federal. Preencha os campos manualmente.',
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Rota da API não encontrada.' });
  });

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[API Error]', err);
    if (res.headersSent) return;
    res.status(err?.status || 500).json({
      error: typeof err?.message === 'string' ? err.message : 'Erro interno do servidor.',
    });
  });

  export default app;
